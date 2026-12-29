import { randomInt, randomUUID } from "node:crypto";
import type { Addon, Payment, Prisma } from "@prisma/client";
import { bikeNumberHas } from "../../lib/bike.js";
import { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../../lib/dates.js";
import { NEEDS_SLIP } from "../../lib/form.js";
import { httpError, type Paging } from "../../lib/http-error.js";
import { FRESH_READS, lockDeposits, lockSales, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import {
  LIVE_CONTRACT_STATUSES,
  NOT_HELD,
  OPEN_INSTALLMENT_STATUSES,
  approvedOnContract,
  downPaymentSettled,
  effectivePurpose,
  saleReceivables,
  type PaymentPurpose,
} from "../../lib/sale-receivables.js";
import { claimBike, restockBike } from "../inventory/index.js";
import { openDeposit } from "../deposits/index.js";
import { depositApproved, planUse, settleDeposits, takeFromDeposits } from "../balances/index.js";
import { isExpected, rejectUndecided } from "../payments/index.js";
import { RECEIPT_OF_PAYMENT, receiptAfterwards, receiptOf } from "../receipts/index.js";
import { ADJUSTMENTS, createTaxInvoice, INVOICE_NUMBERS, withCurrentAmounts } from "../tax-invoices/index.js";
import { cancelBikes } from "../wholesale/index.js";
import type { CreateSaleInput, ListSalesInput, UpdateSaleInput } from "./sales.schemas.js";

const round2 = (n: number) => Math.round(n * 100) / 100;

const PARTY_SELECT = { id: true, name: true, phone: true, type: true } as const;
const SALE_PARTIES = {
  customer: { select: PARTY_SELECT },
  invoiceCustomer: { select: PARTY_SELECT },
  buyerCustomer: { select: PARTY_SELECT },
} as const;

const BILL_SELECT = { id: true, billNumber: true, dueDate: true, status: true } as const;

type BillingOption = "pay_separately" | "included_in_finance" | "free_gift";

/** Only these are counted in stock; services are not */
const isStocked = (addon: { type: Addon["type"] }) => addon.type === "part" || addon.type === "accessory";

// ─── Finance companies typed by hand ──────────────────────────────────────────

const ID_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

/** id_card_number is required and unique; a company made here has none yet. */
const placeholderCompanyId = () =>
  "FI-" + Array.from({ length: 10 }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join("");

async function findOrCreateFinanceCompany(tx: Tx, name: string) {
  const existing = await tx.customer.findFirst({ where: { name, type: "finance" } });
  if (existing) return existing;

  for (let attempt = 1; ; attempt++) {
    try {
      return await tx.customer.create({
        data: { name, type: "finance", phone: "—", address: "—", idCardNumber: placeholderCompanyId() },
      });
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002" || attempt >= 3) throw err;
    }
  }
}

// ─── Create ───────────────────────────────────────────────────────────────────

export async function createSale(
  input: CreateSaleInput,
  /** approvesOwn: may approve payments they recorded themselves */
  { id: userId, approvesOwn }: { id: string; approvesOwn: boolean }
) {
  const effectiveInvoiceCustomerId = input.invoice_customer_id ?? input.customer_id!;

  // Load invoice customer to determine type for conditional validation
  const invoiceCustomer = await prisma.customer.findUnique({
    where: { id: effectiveInvoiceCustomerId },
  });
  if (!invoiceCustomer) {
    throw httpError(404, "ไม่พบผู้รับใบกำกับ");
  }

  // When payment is cash and invoice customer is a finance company, a personal/individual buyer is required
  if (input.payment_method === "cash" && invoiceCustomer.type === "finance") {
    if (!input.buyer_customer_id) {
      throw httpError(400, "ผู้รับใบกำกับเป็นบริษัทไฟแนนซ์ กรุณาเลือกผู้ซื้อจริง");
    }
    const buyerCustomer = await prisma.customer.findUnique({
      where: { id: input.buyer_customer_id },
    });
    if (!buyerCustomer) {
      throw httpError(404, "ไม่พบผู้ซื้อ");
    }
    if (buyerCustomer.type !== "personal" && buyerCustomer.type !== "individual") {
      throw httpError(400, "ผู้ซื้อจริงต้องเป็นบุคคลทั่วไป");
    }
  }

  const isCash = input.payment_method === "cash";

  // Net price after discount — discount is applied before down payment / financing
  const discount = input.discount_amount ?? 0;
  if (discount >= input.total_price) {
    throw httpError(400, "ส่วนลดต้องน้อยกว่าราคาสินค้า");
  }
  const netPrice = round2(input.total_price - discount);
  const downPayment = isCash ? netPrice : input.down_payment ?? 0;
  if (downPayment > netPrice) {
    throw httpError(400, "เงินดาวน์ต้องไม่เกินราคาหลังหักส่วนลด");
  }

  const billingOptions = new Map<string, BillingOption>(
    input.addons?.length
      ? input.addons.map((a) => [a.id, a.billing_option])
      : (input.addon_ids ?? []).map((id) => [id, "pay_separately"])
  );
  if (isCash && [...billingOptions.values()].includes("included_in_finance")) {
    throw httpError(400, "ขายเงินสดเลือก 'รวมในยอดจัด' ไม่ได้ กรุณาเลือกจ่ายแยกหรือของแถม");
  }

  const buyerCustomerId = input.buyer_customer_id ?? effectiveInvoiceCustomerId;
  const today = todayInBangkok();
  const channel = input.payment_channel;
  if (channel === "bank_transfer" && !input.slip_image) throw httpError(400, NEEDS_SLIP);

  const create = async (tx: Tx) => {
    const deposits = await lockDeposits(tx, input.deposits.map((d) => d.id));
    await claimBike(tx, input.motorcycle_id, [buyerCustomerId]);
    const uses = await planUse(tx, deposits, input.deposits, buyerCustomerId, downPayment);

    const invoiceCustomerId =
      input.payment_method === "finance_company" && invoiceCustomer.type !== "finance"
        ? (await findOrCreateFinanceCompany(tx, input.finance_company_name!)).id
        : effectiveInvoiceCustomerId;

    // Add-ons in id order, so sales with the same ones never wait for each other in a circle
    const addons = await tx.addon.findMany({
      where: { id: { in: [...billingOptions.keys()] } },
      orderBy: { id: "asc" },
    });
    if (addons.length !== billingOptions.size) {
      throw httpError(404, "ไม่พบสินค้า/บริการเสริมบางรายการ กรุณาเลือกใหม่");
    }
    const switchedOff = addons.find((addon) => !addon.active);
    if (switchedOff) throw httpError(409, `${switchedOff.name} ปิดการขายแล้ว กรุณาเลือกใหม่`);
    const saleAddons = addons.map((addon) => ({ addon, billingOption: billingOptions.get(addon.id)! }));
    for (const addon of addons.filter(isStocked)) {
      // Conditional decrement so concurrent sales can't push stock below zero
      const taken = await tx.addon.updateMany({
        where: { id: addon.id, stockQty: { gte: 1 } },
        data: { stockQty: { decrement: 1 } },
      });
      if (taken.count !== 1) throw httpError(400, `"${addon.name}" หมดสต็อก`);
    }

    // Financed: what is left of the net price, plus add-ons billed with it
    const financeAmount = round2(
      netPrice -
        downPayment +
        saleAddons
          .filter((sa) => sa.billingOption === "included_in_finance")
          .reduce((sum, sa) => sum + Number(sa.addon.price), 0)
    );

    const sale = await tx.sale.create({
      data: {
        customerId: buyerCustomerId,
        invoiceCustomerId,
        buyerCustomerId,
        motorcycleId: input.motorcycle_id,
        saleDate: today,
        totalPrice: input.total_price,
        discountAmount: discount,
        downPayment,
        financeAmount,
        numInstallments: 0,
        interestRate: 0,
        paymentMethod: input.payment_method,
        financeCompanyName: input.finance_company_name ?? null,
        financeReferenceNumber: input.finance_reference_number ?? null,
        commissionAmount: input.commission_amount ?? null,
        commissionAwaited: input.payment_method === "finance_company" && input.commission_awaited,
        financialInstitutionId: input.financial_institution_id ?? null,
        soldByUserId: userId,
        notes: input.notes,
        // Only in-house installment sales stay active (กำลังผ่อน);
        // cash and finance_company sales are paid in full to the shop up front
        status: input.payment_method === "installment" ? "active" : "completed",
      },
    });

    const addPayment = (
      purpose: PaymentPurpose,
      data: Pick<Prisma.PaymentUncheckedCreateInput, "amount" | "paymentChannel" | "notes"> &
        Partial<Prisma.PaymentUncheckedCreateInput>
    ) =>
      tx.payment.create({
        data: { verified: false, ...data, saleId: sale.id, purpose, paymentDate: today, recordedByUserId: userId },
      });
    // Today's money from the customer. A transfer has a slip, so it has really arrived
    const todaysMoney = {
      paymentChannel: channel,
      slipImageUrl: input.slip_image ?? null,
      batchId: input.slip_image ? randomUUID() : null,
    };
    /** What goes on the customer's receipt */
    const fromCustomer: Payment[] = [];
    const restAfterDeposits = round2(downPayment - uses.reduce((sum, u) => sum + u.amount, 0));
    const taken = await takeFromDeposits(
      tx,
      uses,
      { saleId: sale.id, purpose: isCash ? "motorcycle" : "down_payment" },
      userId
    );
    fromCustomer.push(...taken);

    // What is expected to come in; each waits for approval
    if (!isCash && restAfterDeposits > 0) {
      const down = await addPayment("down_payment", {
        ...todaysMoney,
        amount: restAfterDeposits,
        notes:
          input.payment_method === "installment"
            ? "Pending down payment for installment sale"
            : "Pending down payment from customer",
      });
      fromCustomer.push(down);
    }
    if (input.payment_method === "finance_company") {
      if (financeAmount > 0) {
        await addPayment("finance_payout", {
          amount: financeAmount,
          paymentChannel: "bank_transfer",
          notes: `Pending payout from finance company (includes addons): ${input.finance_company_name ?? ""}`,
        });
      }
      if (input.commission_amount && input.commission_amount > 0) {
        await addPayment("commission", {
          amount: input.commission_amount,
          paymentChannel: "bank_transfer",
          notes: "Pending commission payout from finance company",
        });
      }
    }
    for (const { addon, billingOption } of saleAddons) {
      if (billingOption !== "pay_separately") continue;
      const paid = await addPayment("addon", {
        ...todaysMoney,
        addonId: addon.id,
        amount: addon.price,
        notes: `Pending payment for add-on: ${addon.name}`,
      });
      // Priced at 0: nothing to pay, nothing to put on a receipt
      if (Number(addon.price) > 0) fromCustomer.push(paid);
    }

    for (const { addon, billingOption } of saleAddons) {
      await tx.saleAddon.create({
        data: {
          saleId: sale.id,
          addonId: addon.id,
          priceAtSale: billingOption === "free_gift" ? 0 : addon.price,
          billingOption,
        },
      });
    }

    if (input.transfer_fee) {
      const { payment } = await openDeposit(
        tx,
        {
          kind: "transfer_fee",
          customerId: buyerCustomerId,
          saleId: sale.id,
          amount: input.transfer_fee,
          channel,
          slip: input.slip_image,
          date: today,
          batchId: todaysMoney.batchId ?? undefined,
        },
        userId
      );
      fromCustomer.push(payment);
    }

    // A cash sale is paid on the spot. A seller who may approve their own entries
    // has it approved at once, with its tax invoice; anyone else's waits for an
    // approver, and so does a deposit whose own money still waits for one. The
    // invoice number is locked until the end, so nothing may come after it.
    let cashApproved = isCash;
    if (isCash) {
      const approved: Payment[] = [];
      for (const [i, payment] of taken.entries()) {
        if (approvesOwn && (await depositApproved(tx, uses[i]!.deposit.id))) approved.push(payment);
      }
      if (approved.length > 0) {
        await tx.payment.updateMany({
          where: { id: { in: approved.map((p) => p.id) } },
          data: { verified: true, verifiedByUserId: userId },
        });
      }
      if (restAfterDeposits > 0) {
        const payment = await addPayment("motorcycle", {
          ...todaysMoney,
          amount: restAfterDeposits,
          notes: "Cash payment for motorcycle sale",
          ...(approvesOwn && { verified: true, verifiedByUserId: userId }),
        });
        fromCustomer.push(payment);
        if (approvesOwn) approved.push(payment);
      }
      for (const payment of approved) {
        await createTaxInvoice(tx, {
          saleId: sale.id,
          paymentId: payment.id,
          customerId: buyerCustomerId,
          type: "motorcycle",
          totalAmount: Number(payment.amount),
        });
      }
      cashApproved = approved.length === taken.length + (restAfterDeposits > 0 ? 1 : 0);
    }

    return { sale, addons, fromCustomer, cashApproved };
  };
  const result = await retryOnDeadlock(() => prisma.$transaction(create, FRESH_READS));

  const newMoney = result.fromCustomer.some((p) => p.paymentChannel !== "deposit");
  const { receipt, warnings } =
    input.issue_receipt && newMoney
      ? await receiptAfterwards(result.fromCustomer.map((p) => p.id), userId)
      : { receipt: null, warnings: undefined };

  return {
    data: {
      ...result.sale,
      /** Cash sales only: false = the money waits for someone else to approve it */
      cashApproved: isCash ? result.cashApproved : null,
      installments: [],
      addons: result.addons,
      receipt,
    },
    ...(warnings && { warnings }),
  };
}

// ─── Read ─────────────────────────────────────────────────────────────────────

/** Money a finance company sends. Rows without a batch are expected and not here yet: see finance-money.ts */
const FINANCE_MONEY = { purpose: { in: ["finance_payout", "commission"] } } satisfies Prisma.PaymentWhereInput;

export async function listSales(filter: ListSalesInput, { page, limit, skip }: Paging) {
  const where: Prisma.SaleWhereInput = {
    status: filter.status,
    customerId: filter.customer_id,
    paymentMethod: filter.payment_method,
    ...(filter.waiting_finance && {
      paymentMethod: "finance_company",
      status: { not: "cancelled" },
      payments: { some: { ...FINANCE_MONEY, verified: false, rejectedAt: null, batchId: null } },
    }),
    ...(filter.q && {
      OR: [
        { customer: { name: { contains: filter.q } } },
        { customer: { phone: { contains: filter.q } } },
        { motorcycle: bikeNumberHas(filter.q) },
        { wholesaleBill: { billNumber: { contains: filter.q } } },
      ],
    }),
  };

  const [data, total] = await Promise.all([
    prisma.sale.findMany({
      where,
      skip,
      take: limit,
      include: {
        ...SALE_PARTIES,
        motorcycle: true,
        wholesaleBill: { select: BILL_SELECT },
        payments: {
          where: { ...FINANCE_MONEY, rejectedAt: null },
          select: { purpose: true, amount: true, verified: true, batchId: true },
        },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.sale.count({ where }),
  ]);

  return {
    data: data.map(({ payments, ...sale }) => ({
      ...sale,
      /** Sales through a finance company: what it still has to send */
      financeWaiting:
        sale.paymentMethod === "finance_company" && sale.status !== "cancelled"
          ? round2(payments.filter((p) => !p.verified && !p.batchId).reduce((sum, p) => sum + Number(p.amount), 0))
          : 0,
    })),
    total,
    page,
  };
}

const WITH_PAYMENTS = { payments: { include: { taxInvoices: INVOICE_NUMBERS } } } as const;

/**
 * The contracts made for a sale and the installments of the sale and of those.
 * Looked up by themselves: a payment or invoice is then found by its own columns,
 * where one question across all these tables reads every payment of the shop.
 */
async function scheduleOf(db: typeof prisma | Tx, saleId: string) {
  const contracts = await db.contractSale.findMany({ where: { saleId }, select: { contractId: true } });
  const contractIds = contracts.map((c) => c.contractId);
  const installments = await db.installment.findMany({
    where: { OR: [{ saleId }, { contractId: { in: contractIds } }] },
    select: { id: true },
  });
  return { contractIds, installmentIds: installments.map((i) => i.id) };
}
type SaleSchedule = Awaited<ReturnType<typeof scheduleOf>>;

/** Money approved for a sale: taken on the sale itself or on a contract made for it. */
async function approvedAmount(db: typeof prisma | Tx, saleId: string, schedule?: SaleSchedule): Promise<number> {
  const { contractIds, installmentIds } = schedule ?? (await scheduleOf(db, saleId));
  const { _sum } = await db.payment.aggregate({
    where: {
      verified: true,
      // Money left for the registration book is not the sale's: it stays in its deposit
      AND: NOT_HELD,
      OR: [{ saleId }, { contractId: { in: contractIds } }, { installmentId: { in: installmentIds } }],
    },
    _sum: { amount: true },
  });
  return Number(_sum.amount ?? 0);
}

/** The sale's own invoices and those of its installments, whatever became of the contract. */
async function invoicesOf(saleId: string, { installmentIds }: SaleSchedule) {
  const payments = await prisma.payment.findMany({
    where: { installmentId: { in: installmentIds } },
    select: { id: true },
  });
  const invoices = await prisma.taxInvoice.findMany({
    where: { OR: [{ saleId }, { paymentId: { in: payments.map((p) => p.id) } }] },
    include: ADJUSTMENTS,
    orderBy: [{ issuedAt: "asc" }, { id: "asc" }],
  });
  return invoices.map(withCurrentAmounts);
}

export async function getSaleDetail(id: string) {
  const sale = await prisma.sale.findUnique({
    where: { id },
    include: {
      ...SALE_PARTIES,
      motorcycle: true,
      soldBy: { select: { id: true, name: true } },
      wholesaleBill: { select: BILL_SELECT },
      // Its commission is in this sum for a month
      promotionFee: { select: { id: true, feeNumber: true, month: true, taxInvoice: { select: { invoiceNumber: true } } } },
      // Without a contract: made before contracts carried the schedule
      installments: { where: { contractId: null }, orderBy: { installmentNumber: "asc" }, include: WITH_PAYMENTS },
      saleAddons: { include: { addon: true } },
      contractSales: {
        orderBy: { contract: { createdAt: "desc" } },
        include: {
          contract: {
            select: {
              id: true,
              contractNumber: true,
              status: true,
              interestMethod: true,
              interestRate: true,
              numInstallments: true,
              totalAmount: true,
            },
          },
        },
      },
      payments: {
        where: { installmentId: null, contractId: null },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        include: {
          recordedBy: { select: { id: true, name: true } },
          verifiedBy: { select: { id: true, name: true } },
          rejectedBy: { select: { id: true, name: true } },
          taxInvoices: INVOICE_NUMBERS,
          deposit: { select: { id: true, depositNumber: true } },
          ...RECEIPT_OF_PAYMENT,
        },
      },
    },
  });

  if (!sale) throw httpError(404, "ไม่พบรายการขาย");

  // A cancelled contract is history: its schedule is no longer owed
  const contracts = sale.contractSales.map((cs) => cs.contract);
  const linkedContract = contracts.find((c) => c.status !== "cancelled") ?? null;
  const schedule = await scheduleOf(prisma, id);

  const [contractInstallments, taxInvoices, receivables, approved, cancelledContracts] = await Promise.all([
    linkedContract
      ? prisma.installment.findMany({
          where: { contractId: linkedContract.id },
          orderBy: { installmentNumber: "asc" },
          include: WITH_PAYMENTS,
        })
      : [],
    invoicesOf(id, schedule),
    saleReceivables(prisma, id),
    approvedAmount(prisma, id, schedule),
    Promise.all(
      contracts
        .filter((c) => c.status === "cancelled")
        .map(async (c) => ({
          id: c.id,
          contractNumber: c.contractNumber,
          approvedAmount: await approvedOnContract(prisma, c.id),
        }))
    ),
  ]);

  const { contractSales: _contractSales, saleAddons, payments, ...fields } = sale;
  return {
    data: {
      ...fields,
      installments: [...sale.installments, ...contractInstallments],
      linkedContract,
      cancelledContracts,
      addons: saleAddons.map((sa) => ({
        ...sa.addon,
        priceAtSale: Number(sa.priceAtSale),
        billingOption: sa.billingOption,
      })),
      receivables,
      approvedAmount: approved,
      payments: payments.map((p) => ({
        id: p.id,
        amount: p.amount,
        withheldTax: p.withheldTax,
        paymentDate: p.paymentDate,
        paymentChannel: p.paymentChannel,
        purpose: effectivePurpose(p, sale),
        addonId: p.addonId,
        verified: p.verified,
        rejectedAt: p.rejectedAt,
        notes: p.notes,
        recordedBy: p.recordedBy,
        verifiedBy: p.verifiedBy,
        rejectedBy: p.rejectedBy,
        taxInvoices: p.taxInvoices,
        slipImageUrl: p.slipImageUrl,
        /** Money of a finance company that is only expected so far */
        expected: isExpected(effectivePurpose(p, sale), p),
        deposit: p.deposit,
        receipt: receiptOf(p),
      })),
      taxInvoices,
    },
  };
}

// ─── Change / cancel ──────────────────────────────────────────────────────────

export async function updateSale(id: string, input: UpdateSaleInput, user: { id: string; isAdmin: boolean }) {
  const cancelling = input.status === "cancelled";
  const reason = (input.cancel_reason ?? "").trim();
  if (cancelling && (reason.length < 3 || reason.length > 500)) {
    throw httpError(400, "กรุณาระบุเหตุผลการยกเลิก 3-500 ตัวอักษร");
  }

  // A motorcycle of a wholesale bill is taken off the bill: what is owed changes with it
  const onBill = await prisma.sale.findUnique({
    where: { id },
    select: { wholesaleBillId: true, status: true, wholesaleBill: { select: { billNumber: true } } },
  });
  if (onBill?.wholesaleBillId && input.status && input.status !== onBill.status) {
    if (!cancelling) {
      throw httpError(409, `สถานะของรถคันนี้เปลี่ยนตามบิลขายส่ง ${onBill.wholesaleBill!.billNumber}`);
    }
    const { approved_amount } = await cancelBikes(onBill.wholesaleBillId, { sale_ids: [id], reason }, user);
    const { data } = await getSaleDetail(id);
    return { data, approved_amount };
  }

  const change = async (tx: Tx) => {
    // Everything below is decided on what others committed while we waited for the lock
    const [sale] = await lockSales(tx, [id]);
    if (cancelling && sale!.status === "cancelled") {
      throw httpError(409, "รายการขายนี้ถูกยกเลิกไปแล้ว");
    }

    let notes = input.notes === undefined ? sale!.notes : input.notes?.trim() || null;
    let approved = 0;
    const nextStatus = input.status && input.status !== sale!.status ? input.status : undefined;

    if (nextStatus) {
      if (sale!.status === "cancelled") {
        throw httpError(409, "รายการขายที่ยกเลิกแล้วเปิดใหม่ไม่ได้ กรุณาสร้างรายการขายใหม่");
      }
      const contracts = await tx.contract.findMany({
        where: { contractSales: { some: { saleId: id } }, status: { not: "cancelled" } },
        select: { id: true, contractNumber: true, status: true },
      });

      if (nextStatus === "cancelled") {
        if (contracts[0]) {
          throw httpError(409, `ต้องยกเลิกสัญญา ${contracts[0].contractNumber} ก่อนจึงจะยกเลิกการขายได้`);
        }
        approved = await approvedAmount(tx, id);
        if (approved > 0 && !user.isAdmin) {
          throw httpError(403, "รายการขายนี้รับเงินแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ");
        }
        await releaseCancelledSale(tx, id, sale!.motorcycleId, user.id, reason);
        notes = [notes, `[ยกเลิก] ${reason}`].filter(Boolean).join("\n");
      }

      if (nextStatus === "completed") {
        const live = contracts.filter((c) => LIVE_CONTRACT_STATUSES.includes(c.status)).map((c) => c.id);
        const openInstallments = await tx.installment.count({
          where: {
            status: { in: OPEN_INSTALLMENT_STATUSES },
            OR: [{ saleId: id, contractId: null }, { contractId: { in: live } }],
          },
        });
        if (openInstallments > 0) throw httpError(409, "รายการขายนี้ยังมีงวดที่ค้างชำระ");
        if (sale!.paymentMethod === "installment" && !(await downPaymentSettled(tx, id))) {
          throw httpError(409, "ยังไม่ได้รับเงินดาวน์ครบ (รวมที่รออนุมัติ) ปิดรายการขายไม่ได้");
        }
      }
    }

    const updated = await tx.sale.update({
      where: { id },
      data: {
        notes,
        ...(nextStatus && { status: nextStatus }),
        // Nothing more comes for a sale that is off
        ...(nextStatus === "cancelled" && { cancelledAt: new Date(), commissionAwaited: false }),
      },
      include: {
        ...SALE_PARTIES,
        motorcycle: true,
        installments: { orderBy: { installmentNumber: "asc" } },
        saleAddons: { include: { addon: true } },
      },
    });
    return { updated, approved };
  };
  // Approving one of the sale's payments holds that payment and then needs the
  // sale for the tax invoice: the reverse of a cancel. Run again, the cancel
  // waits for the approval and sees its money.
  const result = await retryOnDeadlock(() => prisma.$transaction(change, FRESH_READS));

  return {
    data: {
      ...result.updated,
      addons: result.updated.saleAddons.map((sa) => sa.addon),
    },
    ...(cancelling && { approved_amount: result.approved }),
  };
}

/**
 * Undo what creating the sale reserved: reject the sale's payments that were
 * never approved, return part/accessory add-ons to stock and put the motorcycle
 * back in stock. Approved payments (with tax invoices) are left as they are —
 * refunds / credit notes are handled outside the system.
 */
async function releaseCancelledSale(tx: Tx, saleId: string, motorcycleId: string, userId: string, reason: string) {
  // Deposits that were used get their money back before the motorcycle looks for whoever booked it
  await settleDeposits(tx, await rejectUndecided(tx, { saleId }, userId, `ยกเลิกรายการขาย: ${reason}`));

  const saleAddons = await tx.saleAddon.findMany({
    where: { saleId },
    include: { addon: { select: { type: true } } },
    orderBy: { addonId: "asc" },
  });
  for (const sa of saleAddons) {
    if (isStocked(sa.addon)) {
      await tx.addon.update({ where: { id: sa.addonId }, data: { stockQty: { increment: 1 } } });
    }
  }

  // The sale itself is still live until this transaction's last update
  await tx.sale.update({ where: { id: saleId }, data: { status: "cancelled" } });
  await restockBike(tx, motorcycleId);
}
