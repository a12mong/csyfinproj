import crypto from "crypto";
import type { Payment, Prisma, Sale } from "@prisma/client";
import { BIKE_FIELDS, bikeNumberHas } from "../../lib/bike.js";
import { bangkokDayRange, todayInBangkok } from "../../lib/dates.js";
import { httpError, parsePaging } from "../../lib/http-error.js";
import {
  FRESH_READS,
  lockBill,
  lockContract,
  lockCustomer,
  lockDeposits,
  lockPromotionFee,
  lockSales,
  retryOnDeadlock,
  type Tx,
} from "../../lib/locks.js";
import { OTHER_OWNERS } from "../../lib/payment-owner.js";
import { prisma } from "../../lib/prisma.js";
import {
  LIVE_CONTRACT_STATUSES,
  OPEN_INSTALLMENT_STATUSES,
  downPaymentSettled,
  effectivePurpose,
  settledBy,
  ofContract,
  saleReceivables,
  type PaymentPurpose,
} from "../../lib/sale-receivables.js";
import type { CreatePaymentInput, VerifyPaymentInput, ListPaymentsQuery } from "./payments.schemas.js";
import {
  billFigures,
  DEPOSIT_PURPOSE,
  depositApproved,
  settleBill,
  settleDeposit,
} from "../balances/index.js";
import { sendPaymentConfirmation } from "../notifications/index.js";
import { assessContract, completeContractIfSettled, reopenContract } from "../late-fees/index.js";
import { voidReceiptsOf } from "../receipts/index.js";
import { createTaxInvoice, INVOICE_NUMBERS, type InvoiceType } from "../tax-invoices/index.js";
import { afterFinanceRejection, isExpected } from "./finance-money.js";
import { invoiceOnceReceived } from "./promotion-money.js";

// ─── List ─────────────────────────────────────────────────────────────────────

export const person = { select: { id: true, name: true } } as const;
export const bike = { select: BIKE_FIELDS } as const;

/** Enough to see who paid, for which motorcycle and which item */
export const saleSummary = {
  select: {
    id: true,
    status: true,
    paymentMethod: true,
    downPayment: true,
    commissionAmount: true,
    financeCompanyName: true,
    customer: person,
    buyerCustomer: person,
    motorcycle: bike,
  },
} as const;

/** Payments of a customer, a document number or a motorcycle's frame or engine number. */
function matching(q: string): Prisma.PaymentWhereInput {
  const customer: Prisma.CustomerWhereInput = { OR: [{ name: { contains: q } }, { phone: { contains: q } }] };
  const motorcycle: Prisma.MotorcycleWhereInput = bikeNumberHas(q);
  const sale: Prisma.SaleWhereInput = { OR: [{ customer }, { buyerCustomer: customer }, { motorcycle }] };
  const contract: Prisma.ContractWhereInput = {
    OR: [{ contractNumber: { contains: q } }, { customer }, { contractSales: { some: { sale: { motorcycle } } } }],
  };
  const wholesaleBill: Prisma.WholesaleBillWhereInput = {
    OR: [{ billNumber: { contains: q } }, { customer }, { sales: { some: { motorcycle } } }],
  };
  const deposit: Prisma.CustomerDepositWhereInput = {
    OR: [{ depositNumber: { contains: q } }, { customer }, { motorcycle }],
  };
  const promotionFee: Prisma.PromotionFeeWhereInput = {
    OR: [{ feeNumber: { contains: q } }, { description: { contains: q } }, { customer }],
  };
  return {
    OR: [
      { sale },
      { contract },
      { installment: { OR: [{ sale }, { contract }] } },
      { wholesaleBill },
      { deposit },
      { promotionFee },
    ],
  };
}

/** The payments a list request asks for. */
export function paymentsWhere(query: ListPaymentsQuery): Prisma.PaymentWhereInput {
  const where: Prisma.PaymentWhereInput = {
    ...(query.installment_id && { installmentId: query.installment_id }),
    ...(query.contract_id && { contractId: query.contract_id }),
    // MySQL collations are already case-insensitive; Prisma rejects `mode` on MySQL
    ...(query.contract_number && { contract: { contractNumber: { contains: query.contract_number.trim() } } }),
    ...(query.sale_id && {
      OR: [
        { contract: { contractSales: { some: { saleId: query.sale_id } } } },
        { installment: { saleId: query.sale_id } },
        { saleId: query.sale_id },
      ],
    }),
    ...(query.payment_channel && { paymentChannel: query.payment_channel }),
    ...(query.verified !== undefined && { verified: query.verified }),
    // "Pending" means not yet approved AND not rejected
    ...(query.verified === false && { rejectedAt: null }),
    ...(query.rejected !== undefined && { rejectedAt: query.rejected ? { not: null } : null }),
  };
  const and: Prisma.PaymentWhereInput[] = query.q ? [matching(query.q)] : [];
  if (query.date) {
    const { start, end } = bangkokDayRange(new Date(query.date));
    where.paymentDate = { gte: start, lt: end };
  }
  if (query.decided_on) {
    const start = new Date(`${query.decided_on}T00:00:00+07:00`);
    const decided = { gte: start, lt: new Date(start.getTime() + 86_400_000) };
    if (query.rejected) {
      where.rejectedAt = decided;
    } else {
      // The invoice is made by the approval, so it tells the day. Payments without
      // one (late fees, paper imports) are found by the day they were paid
      const paid = bangkokDayRange(new Date(query.decided_on));
      and.push({
        OR: [
          { paymentDate: { gte: paid.start, lt: paid.end } },
          { taxInvoices: { some: { issuedAt: decided } } },
        ],
      });
    }
  }
  return { ...where, AND: and };
}

/** Newest first; rejected ones by the time of the rejection. */
export const paymentsOrder = (query: ListPaymentsQuery): Prisma.PaymentOrderByWithRelationInput[] => [
  ...(query.rejected ? [{ rejectedAt: "desc" as const }] : []),
  { paymentDate: "desc" },
  { createdAt: "desc" },
  { id: "asc" },
];

/** What the rows made from one slip add up to, also those that are not in `rows`. */
export async function slipTotals(rows: Array<{ batchId: string | null }>) {
  const batchIds = [...new Set(rows.flatMap((r) => r.batchId ?? []))];
  const batches = batchIds.length
    ? await prisma.payment.groupBy({
        by: ["batchId"],
        where: { batchId: { in: batchIds } },
        _sum: { amount: true },
        _count: true,
      })
    : [];
  const batchOf = new Map(batches.map((b) => [b.batchId, b]));
  return (batchId: string | null) => {
    const batch = batchOf.get(batchId);
    return { batchTotal: batch ? Number(batch._sum.amount) : null, batchCount: batch?._count ?? 1 };
  };
}

export async function listPayments(query: ListPaymentsQuery) {
  const { page, limit, skip } = parsePaging(query);
  const where = paymentsWhere(query);

  const [rows, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      skip,
      take: limit,
      include: {
        installment: { include: { sale: saleSummary } },
        contract: {
          select: {
            id: true,
            contractNumber: true,
            status: true,
            customer: person,
            contractSales: { select: { sale: { select: { motorcycle: bike } } } },
          },
        },
        sale: saleSummary,
        addon: person,
        recordedBy: person,
        verifiedBy: person,
        rejectedBy: person,
        taxInvoices: INVOICE_NUMBERS,
        ...OTHER_OWNERS,
      },
      orderBy: paymentsOrder(query),
    }),
    prisma.payment.count({ where }),
  ]);

  const slipOf = await slipTotals(rows);
  const data = rows.map((row) => ({ ...row, purpose: effectivePurpose(row, row.sale), ...slipOf(row.batchId) }));
  return { data, total, page };
}

// ─── Record ───────────────────────────────────────────────────────────────────

const round2 = (n: number) => Math.round(n * 100) / 100;

function installmentStatusFor(paid: number, due: number) {
  return paid >= due ? "paid" : paid > 0 ? "partially_paid" : "pending";
}

/** Columns every row of one "receive payment" shares. */
type SharedColumns = Pick<
  Prisma.PaymentUncheckedCreateInput,
  "paymentDate" | "paymentChannel" | "slipImageUrl" | "notes" | "recordedByUserId" | "batchId"
>;

interface Recorded {
  data: Payment;
  warnings?: string[];
}

const TRANSACTION = {
  // Lump-sum payoff (โปะปิดสัญญา) allocates across every open installment —
  // dozens of sequential writes to a remote DB exceed the 5s default
  maxWait: 10000,
  timeout: 60000,
};

/** Not refused: a customer may well pay the same amount twice in a day. */
const duplicateWarning = (amount: number) =>
  `มีรายการรับชำระยอด ${amount.toFixed(2)} บาท วันที่เดียวกันของรายการนี้อยู่แล้ว โปรดตรวจว่าไม่ได้บันทึกซ้ำ`;

/**
 * Whether the same money was already taken on this contract that day. One
 * payment is saved as a row per installment, so rows of a slip count together.
 */
async function recordedOnContract(tx: Tx, contractId: string, input: CreatePaymentInput): Promise<boolean> {
  // With money for installments that amount decides: the fee is no longer owed the second time
  const isLateFee = input.amount <= 0;
  const amount = isLateFee ? input.late_fee_amount ?? 0 : input.amount;
  const rows = await tx.payment.findMany({
    where: { ...(await ofContract(tx, contractId)), isLateFee, paymentDate: new Date(input.payment_date), rejectedAt: null },
    select: { id: true, batchId: true, amount: true },
  });
  const slips = new Map<string, number>();
  for (const row of rows) {
    const slip = row.batchId ?? row.id;
    slips.set(slip, round2((slips.get(slip) ?? 0) + Number(row.amount)));
  }
  return [...slips.values()].includes(round2(amount));
}

export async function recordPayment(
  input: CreatePaymentInput,
  userId: string
): Promise<Recorded> {
  if (input.payment_channel === "bank_transfer" && !input.slip_image) {
    throw httpError(400, "รับชำระแบบโอนธนาคารต้องแนบรูปสลิป");
  }

  const shared: SharedColumns = {
    paymentDate: new Date(input.payment_date),
    paymentChannel: input.payment_channel ?? "cash",
    slipImageUrl: input.slip_image,
    notes: input.notes,
    recordedByUserId: userId,
    batchId: crypto.randomUUID(),
  };

  if (input.wholesale_bill_id) return recordBillPayment(input.wholesale_bill_id, input, shared);
  if (input.deposit_id) return recordDepositPayment(input.deposit_id, input, shared);
  if (input.sale_id && !input.contract_id && !input.installment_id) {
    return recordSalePayment(input.sale_id, input, shared);
  }

  let contractId = input.contract_id;
  if (input.installment_id) {
    const inst = await prisma.installment.findUnique({ where: { id: input.installment_id } });
    if (!inst) throw httpError(404, "ไม่พบงวดที่ต้องการชำระ");
    if (contractId && inst.contractId !== contractId) throw httpError(400, "งวดที่เลือกไม่ใช่งวดของสัญญานี้");
    contractId = inst.contractId ?? undefined;
    if (!contractId) return recordLooseInstallmentPayment(inst.id, inst.saleId, input, shared);
  }
  if (!contractId) throw httpError(400, "กรุณาเลือกงวด สัญญา หรือรายการขายที่รับชำระ");
  return recordContractPayment(contractId, input, shared);
}

/** Down payment, finance payout, commission, add-on or cash price: one item of the sale. */
async function recordSalePayment(saleId: string, input: CreatePaymentInput, shared: SharedColumns): Promise<Recorded> {
  const { purpose } = input;
  if (!purpose) throw httpError(400, "กรุณาเลือกรายการที่รับชำระ");
  if (purpose === "addon" && !input.addon_id) throw httpError(400, "กรุณาเลือกสินค้า/บริการเสริมที่รับชำระ");
  const addonId = purpose === "addon" ? input.addon_id! : null;

  const record = async (tx: Tx) => {
    const [sale] = await lockSales(tx, [saleId]);
    if (sale!.status === "cancelled") throw httpError(409, "รายการขายนี้ถูกยกเลิกแล้ว");

    const row = (await saleReceivables(tx, saleId)).find((r) => r.purpose === purpose && r.addon_id === addonId);
    if (!row) throw httpError(400, "รายการขายนี้ไม่มีรายการที่เลือกให้รับชำระ");
    if (input.amount > row.outstanding) {
      throw httpError(400, `ยอดเกินกว่าที่ค้างของรายการนี้ (ค้าง ${row.outstanding.toFixed(2)} บาท)`);
    }
    const sameDay = await tx.payment.findMany({
      where: { saleId, addonId, amount: input.amount, paymentDate: shared.paymentDate, rejectedAt: null },
    });
    const isDuplicate = sameDay.some((p) => effectivePurpose(p, sale) === purpose);
    const data = await tx.payment.create({ data: { ...shared, saleId, addonId, purpose, amount: input.amount } });
    return { data, ...(isDuplicate && { warnings: [duplicateWarning(input.amount)] }) };
  };
  return retryOnDeadlock(() => prisma.$transaction(record, TRANSACTION));
}

/** All or part of what a shop owes on its wholesale bill. */
async function recordBillPayment(billId: string, input: CreatePaymentInput, shared: SharedColumns): Promise<Recorded> {
  const record = async (tx: Tx) => {
    const bill = await lockBill(tx, billId);
    if (bill.status !== "open") {
      throw httpError(409, `บิลนี้${bill.status === "paid" ? "ชำระครบ" : "ถูกยกเลิก"}แล้ว รับชำระไม่ได้`);
    }
    const { outstanding } = await billFigures(tx, billId);
    if (outstanding <= 0) throw httpError(422, "บิลนี้มีรายการรับชำระครบแล้ว (รวมที่รออนุมัติ)");
    if (input.amount > outstanding) {
      throw httpError(400, `ยอดเกินกว่าที่ค้างของบิลนี้ (ค้าง ${outstanding.toFixed(2)} บาท)`);
    }
    const duplicates = await tx.payment.count({
      where: { wholesaleBillId: billId, amount: input.amount, paymentDate: shared.paymentDate, rejectedAt: null },
    });
    const data = await tx.payment.create({
      data: { ...shared, wholesaleBillId: billId, purpose: "wholesale", amount: input.amount },
    });
    return { data, ...(duplicates > 0 && { warnings: [duplicateWarning(input.amount)] }) };
  };
  return retryOnDeadlock(() => prisma.$transaction(record, TRANSACTION));
}

/** More money for a deposit the shop still holds. */
async function recordDepositPayment(depositId: string, input: CreatePaymentInput, shared: SharedColumns): Promise<Recorded> {
  const record = async (tx: Tx) => {
    const [deposit] = await lockDeposits(tx, [depositId]);
    if (deposit!.closedAt) throw httpError(409, "เงินฝากนี้ปิดไปแล้ว ให้บันทึกเป็นรายการใหม่");
    // After a cancelled sale the money left for the book is the customer's alone
    const ofSale = deposit!.saleId ? await tx.sale.findUnique({ where: { id: deposit!.saleId }, select: { status: true } }) : null;
    const saleId = ofSale && ofSale.status !== "cancelled" ? deposit!.saleId : null;
    const data = await tx.payment.create({
      data: { ...shared, depositId, saleId, purpose: DEPOSIT_PURPOSE[deposit!.kind], amount: input.amount },
    });
    return { data };
  };
  return retryOnDeadlock(() => prisma.$transaction(record, TRANSACTION));
}

/** An installment of an old sale that has no contract. */
async function recordLooseInstallmentPayment(
  installmentId: string,
  saleId: string | null,
  input: CreatePaymentInput,
  shared: SharedColumns
): Promise<Recorded> {
  if (input.late_fee_amount) throw httpError(400, "ค่าปรับรับได้เฉพาะรายการของสัญญา");
  const record = async (tx: Tx) => {
    if (saleId) {
      const [sale] = await lockSales(tx, [saleId]);
      if (sale!.status === "cancelled") throw httpError(409, "รายการขายนี้ถูกยกเลิกแล้ว");
    }
    const inst = await tx.installment.findUniqueOrThrow({ where: { id: installmentId } });
    const outstanding = round2(Number(inst.amountDue) - Number(inst.amountPaid));
    if (input.amount > outstanding) {
      throw httpError(400, `รับเงินเกินยอดค้างของงวดนี้ (ค้าง ${Math.max(0, outstanding).toFixed(2)} บาท)`);
    }
    const duplicates = await tx.payment.count({
      where: { installmentId, amount: input.amount, paymentDate: shared.paymentDate, isLateFee: false, rejectedAt: null },
    });
    const data = await tx.payment.create({
      data: { ...shared, installmentId, purpose: "installment", amount: input.amount },
    });
    await addToInstallment(tx, inst, input.amount);
    if (saleId) await completeLooseSaleIfSettled(tx, saleId);
    return { data, ...(duplicates > 0 && { warnings: [duplicateWarning(input.amount)] }) };
  };
  return retryOnDeadlock(() => prisma.$transaction(record, TRANSACTION));
}

/** Installments first, oldest due date first; then the late fees, also oldest first. */
async function recordContractPayment(
  contractId: string,
  input: CreatePaymentInput,
  shared: SharedColumns
): Promise<Recorded> {
  const lateFeeAmount = input.late_fee_amount ?? 0;

  const record = async (tx: Tx) => {
    // Wait for a schedule edit (or another payment) on this contract to finish,
    // so the amounts read below are the ones that count
    const contract = await lockContract(tx, contractId);
    if (!LIVE_CONTRACT_STATUSES.includes(contract.status)) {
      throw httpError(409, `สัญญานี้${contract.status === "cancelled" ? "ถูกยกเลิก" : "ปิด"}แล้ว รับชำระไม่ได้`);
    }
    const isDuplicate = await recordedOnContract(tx, contractId, input);
    const created: Payment[] = [];

    if (input.amount > 0) {
      const open = await tx.installment.findMany({
        where: { contractId, status: { in: OPEN_INSTALLMENT_STATUSES } },
        orderBy: [{ dueDate: "asc" }, { installmentNumber: "asc" }],
      });
      const owed = open
        .map((inst) => ({ inst, outstanding: round2(Number(inst.amountDue) - Number(inst.amountPaid)) }))
        .filter((o) => o.outstanding > 0);
      if (owed.length === 0) {
        throw httpError(422, "ทุกงวดมีรายการรับชำระครบแล้ว (รวมที่รออนุมัติ)");
      }
      const total = round2(owed.reduce((sum, o) => sum + o.outstanding, 0));
      if (input.amount > total) {
        throw httpError(400, `รับเงินเกินยอดค้างทั้งสัญญา (ค้าง ${total.toFixed(2)} บาท)`);
      }

      // Money math must stay on satang precision — raw float accumulation
      // leaves the last installment a hair short of "paid"
      let left = round2(input.amount);
      for (const { inst, outstanding } of owed) {
        if (left <= 0) break;
        const amount = Math.min(left, outstanding);
        left = round2(left - amount);
        created.push(
          await tx.payment.create({
            data: { ...shared, installmentId: inst.id, contractId, purpose: "installment", amount },
          })
        );
        await addToInstallment(tx, inst, amount);
      }
    }

    if (lateFeeAmount > 0) {
      const { lines, outstanding } = await assessContract(tx, contractId, new Date(input.payment_date));
      if (lateFeeAmount > outstanding) {
        throw httpError(400, `ค่าปรับที่ค้าง ณ วันที่ชำระมี ${outstanding.toFixed(2)} บาท รับเกินจากนี้ไม่ได้`);
      }
      let left = lateFeeAmount;
      for (const line of lines) {
        if (left <= 0) break;
        const amount = Math.min(left, line.outstanding);
        if (amount <= 0) continue;
        left = round2(left - amount);
        created.push(
          await tx.payment.create({
            data: {
              ...shared,
              installmentId: line.installment_id,
              contractId,
              purpose: "late_fee",
              isLateFee: true,
              amount,
            },
          })
        );
      }
    }

    // Recording never closes the contract by itself: the rows above wait for approval
    await completeContractIfSettled(tx, contractId);

    // An installment recorded with an earlier date can shrink a fee that was already paid
    return { payment: created[0]!, isDuplicate, overpaid: (await assessContract(tx, contractId, todayInBangkok())).overpaid };
  };
  const { payment, isDuplicate, overpaid } = await retryOnDeadlock(() => prisma.$transaction(record, TRANSACTION));

  const warnings = [
    ...(isDuplicate ? [duplicateWarning(input.amount > 0 ? input.amount : lateFeeAmount)] : []),
    ...(overpaid > 0
      ? [
          `รับค่าปรับไว้เกินค่าปรับจริง ${overpaid.toFixed(2)} บาท (ระบบนำไปหักค่าปรับงวดอื่นแล้ว ส่วนที่เหลือต้องคืนลูกค้านอกระบบ)`,
        ]
      : []),
  ];
  return { data: payment, ...(warnings.length > 0 && { warnings }) };
}

async function addToInstallment(
  tx: Tx,
  inst: { id: string; amountPaid: unknown; amountDue: unknown },
  amount: number
) {
  const amountPaid = round2(Number(inst.amountPaid) + amount);
  const status = installmentStatusFor(amountPaid, Number(inst.amountDue));
  await tx.installment.update({
    where: { id: inst.id },
    data: { amountPaid, status, ...(status === "paid" && { paidAt: new Date() }) },
  });
}

/** The same rule as completeContractIfSettled, for a sale whose installments have no contract. */
async function completeLooseSaleIfSettled(tx: Tx, saleId: string) {
  const installments = { saleId, contractId: null };
  const openLeft = await tx.installment.count({
    where: { ...installments, status: { in: OPEN_INSTALLMENT_STATUSES } },
  });
  if (openLeft > 0) return;
  const unapproved = await tx.payment.count({
    where: { installment: installments, verified: false, rejectedAt: null },
  });
  if (unapproved > 0) return;
  await tx.sale.updateMany({
    where: { id: saleId, status: { in: ["active", "defaulted"] } },
    data: { status: "completed" },
  });
}

/**
 * Close an installment sale once its down payment is approved in full, when
 * nothing else is owed: its contract is closed, or it never needed one. The
 * caller holds the lock on the sale.
 */
async function completeSaleIfSettled(tx: Tx, sale: Sale) {
  if (sale.paymentMethod !== "installment" || !["active", "defaulted"].includes(sale.status)) return;
  if (!(await downPaymentSettled(tx, sale.id))) return;

  const contracts = await tx.contract.findMany({
    where: { contractSales: { some: { saleId: sale.id } }, status: { not: "cancelled" } },
    select: { status: true },
  });
  const settled =
    contracts.length > 0
      ? contracts.some((c) => c.status === "completed")
      : Number(sale.financeAmount) === 0 &&
        (await tx.installment.count({ where: { saleId: sale.id, contractId: null } })) === 0;
  if (settled) await tx.sale.update({ where: { id: sale.id }, data: { status: "completed" } });
}

// ─── Approve / reject ─────────────────────────────────────────────────────────

/**
 * Take a rejected payment's amount back off its installment, and reopen the
 * contract / sale that the payment had closed.
 */
async function reverseInstallmentPayment(tx: Tx, installmentId: string, amount: number) {
  const inst = await tx.installment.findUnique({ where: { id: installmentId } });
  if (!inst) return;

  const newPaid = Math.max(0, round2(Number(inst.amountPaid) - amount));
  const status = installmentStatusFor(newPaid, Number(inst.amountDue));
  await tx.installment.update({
    where: { id: installmentId },
    data: { amountPaid: newPaid, status, ...(status !== "paid" && { paidAt: null }) },
  });

  if (status === "paid") return;

  if (inst.contractId) {
    await reopenContract(tx, inst.contractId);
  } else if (inst.saleId) {
    await tx.sale.updateMany({
      where: { id: inst.saleId, status: "completed" },
      data: { status: "active" },
    });
  }
}

const ALREADY_DECIDED = "รายการนี้ถูกอนุมัติหรือปฏิเสธไปแล้ว กรุณารีเฟรช";

const INVOICE_TYPES = {
  installment: "installment",
  down_payment: "down_payment",
  motorcycle: "motorcycle",
  finance_payout: "motorcycle",
  commission: "commission",
  addon: "addon",
} as const satisfies Partial<Record<PaymentPurpose, InvoiceType>>;

/**
 * Purposes whose approval makes no tax invoice of its own: a late fee is a penalty, not
 * part of the price; a wholesale bill has one invoice for all of it, made on request, and
 * so has a promotion fee (see invoiceOnceReceived); money the shop only holds is not a
 * sale yet.
 */
const hasInvoice = (purpose: PaymentPurpose): purpose is keyof typeof INVOICE_TYPES =>
  Object.hasOwn(INVOICE_TYPES, purpose);

/** Who decides on a payment, and whether they may approve what they recorded themselves. */
export interface Approver {
  id: string;
  approvesOwn: boolean;
}

export async function verifyPayment(id: string, input: VerifyPaymentInput, { id: userId, approvesOwn }: Approver) {
  const withSales = { include: { contractSales: { include: { sale: true } } } } as const;
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: {
      installment: { include: { sale: true, contract: withSales } },
      contract: withSales,
      sale: true,
      taxInvoices: { select: { id: true } },
    },
  });

  if (!payment) throw httpError(404, "ไม่พบรายการรับชำระ");
  if (payment.rejectedAt) throw httpError(409, "รายการนี้ถูกปฏิเสธไปแล้ว");

  const contractId = payment.contractId ?? payment.installment?.contractId ?? null;
  const saleId = contractId ? null : (payment.saleId ?? payment.installment?.saleId ?? null);
  const { wholesaleBillId: billId, depositId, promotionFeeId: feeId } = payment;
  /** Must be the transaction's first statements: every balance read after it is current. */
  const lockOwner = async (tx: Tx) => ({
    contract: contractId ? await lockContract(tx, contractId) : null,
    sale: saleId ? (await lockSales(tx, [saleId]))[0]! : null,
    bill: billId ? await lockBill(tx, billId) : null,
    fee: feeId ? await lockPromotionFee(tx, feeId) : null,
    deposit: depositId ? (await lockDeposits(tx, [depositId]))[0]! : null,
  });
  type Owners = Awaited<ReturnType<typeof lockOwner>>;
  /** Close what this decision settled. */
  const completeIfSettled = async (tx: Tx, { sale, deposit }: Owners) => {
    if (contractId) await completeContractIfSettled(tx, contractId);
    else if (billId) await settleBill(tx, billId);
    else if (saleId && payment.installmentId) await completeLooseSaleIfSettled(tx, saleId);
    else if (sale) await completeSaleIfSettled(tx, sale);
    if (deposit) await settleDeposit(tx, deposit);
  };

  const sale =
    payment.sale ??
    payment.installment?.sale ??
    (payment.contract ?? payment.installment?.contract)?.contractSales[0]?.sale ??
    null;
  const purpose = effectivePurpose(payment, sale);

  // ── Reject ────────────────────────────────────────────────────────────────
  if (!input.verified) {
    if (payment.verified) {
      throw httpError(
        409,
        `รายการนี้อนุมัติแล้ว ปฏิเสธไม่ได้${payment.taxInvoices.length > 0 ? " (ออกใบกำกับภาษีแล้ว)" : ""}`
      );
    }

    const reject = async (tx: Tx) => {
      const locked = await lockOwner(tx);
      if (purpose === "finance_payout" && isExpected(purpose, payment) && locked.sale && locked.sale.status !== "cancelled") {
        throw httpError(409, "ไฟแนนซ์ยังไม่ได้โอนยอดนี้ จึงยังไม่มีเงินให้ปฏิเสธ ถ้าลูกค้าไม่ซื้อแล้วให้ยกเลิกที่รายการขาย");
      }
      // Claim the payment so a double click cannot reverse the amount twice
      const claimed = await tx.payment.updateMany({
        where: { id, verified: false, rejectedAt: null },
        data: {
          rejectedAt: new Date(),
          rejectedByUserId: userId,
          ...(input.notes && {
            notes: payment.notes ? `${payment.notes}\n[Rejected] ${input.notes}` : `[Rejected] ${input.notes}`,
          }),
        },
      });
      if (claimed.count !== 1) throw httpError(409, ALREADY_DECIDED);

      const amount = Number(payment.amount);
      if (payment.isLateFee) {
        // The installment never counted this money; only a contract it closed changes
        if (contractId) await reopenContract(tx, contractId);
      } else if (payment.installmentId && amount > 0) {
        await reverseInstallmentPayment(tx, payment.installmentId, amount);
      }
      if (locked.sale) await afterFinanceRejection(tx, locked.sale, payment, userId);
      // A slip without an amount can be all that kept a paid-up contract open
      await completeIfSettled(tx, locked);
      // The receipt said that the shop got this money
      await voidReceiptsOf(tx, [id], input.notes || "รายการรับชำระถูกปฏิเสธ", userId);

      return tx.payment.findUniqueOrThrow({ where: { id } });
    };

    return { data: await retryOnDeadlock(() => prisma.$transaction(reject, FRESH_READS)) };
  }

  // ── Approve ───────────────────────────────────────────────────────────────
  if (payment.verified) {
    // Already approved: don't issue a second tax invoice or receipt
    const { taxInvoices: _, ...row } = payment;
    return { data: row };
  }

  // Rejecting one's own entry stays possible: that is how a typing mistake is taken back
  if (payment.recordedByUserId === userId && !approvesOwn) {
    throw httpError(403, "คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นที่มีสิทธิ์เป็นผู้อนุมัติ");
  }

  // Slips that arrive through LINE are saved with amount 0 — staff enter the
  // real amount when they approve, and only then is it applied to the installment
  const needsAmount = Number(payment.amount) === 0;
  if (needsAmount && !input.amount) throw httpError(400, "กรุณากรอกยอดเงินตามสลิปก่อนอนุมัติ");
  if (needsAmount && !payment.installmentId) throw httpError(422, "รายการนี้ไม่ได้ผูกกับงวดชำระ อนุมัติไม่ได้");

  const approve = async (tx: Tx) => {
    const locked = await lockOwner(tx);
    if (locked.contract?.status === "cancelled") {
      throw httpError(409, "สัญญานี้ถูกยกเลิกแล้ว อนุมัติไม่ได้ กรุณากดปฏิเสธรายการนี้");
    }
    if (locked.sale?.status === "cancelled") {
      throw httpError(409, "รายการขายนี้ถูกยกเลิกแล้ว อนุมัติไม่ได้");
    }
    if (locked.bill?.status === "cancelled") throw httpError(409, "บิลขายส่งนี้ถูกยกเลิกแล้ว อนุมัติไม่ได้");
    if (locked.fee?.cancelledAt) throw httpError(409, "ค่าส่งเสริมการขายนี้ถูกยกเลิกแล้ว อนุมัติไม่ได้");
    if (payment.paymentChannel === "deposit" && !(await depositApproved(tx, depositId!))) {
      throw httpError(409, `ต้องอนุมัติเงินมัดจำที่รับไว้ก่อน (${locked.deposit!.depositNumber}) จึงจะอนุมัติการหักมัดจำได้`);
    }

    // The finance company's money may have been recorded since: another amount, or already dated
    const now = await tx.payment.findUniqueOrThrow({ where: { id } });
    if (settledBy(now) !== settledBy(payment) || now.batchId !== payment.batchId) {
      throw httpError(409, "รายการนี้เพิ่งถูกแก้ไข กรุณารีเฟรชแล้วตรวจยอดอีกครั้ง");
    }

    const finalAmount = needsAmount ? input.amount! : Number(payment.amount);
    const claimed = await tx.payment.updateMany({
      where: { id, verified: false, rejectedAt: null },
      data: {
        verified: true,
        verifiedByUserId: userId,
        ...(needsAmount && { amount: finalAmount }),
        // It arrives on the day it is seen in the bank, not on the day of the sale
        ...(isExpected(purpose, payment) && {
          paymentDate: input.payment_date ? new Date(input.payment_date) : todayInBangkok(),
          batchId: payment.id,
        }),
      },
    });
    if (claimed.count !== 1) throw httpError(409, ALREADY_DECIDED);

    if (needsAmount) {
      const inst = await tx.installment.findUniqueOrThrow({ where: { id: payment.installmentId! } });
      const outstanding = round2(Number(inst.amountDue) - Number(inst.amountPaid));
      if (outstanding <= 0) {
        throw httpError(400, "งวดนี้ไม่มียอดค้างแล้ว กรุณาปฏิเสธสลิปนี้ แล้วบันทึกเป็นรายการใหม่");
      }
      if (finalAmount > outstanding) {
        const max = outstanding.toFixed(2);
        throw httpError(
          400,
          `ยอดสลิปมากกว่ายอดค้างของงวดนี้ (${max} บาท) ให้อนุมัติ ${max} แล้วบันทึกส่วนที่เหลือเป็นรายการใหม่`
        );
      }
      await addToInstallment(tx, inst, finalAmount);
    }
    await completeIfSettled(tx, locked);

    const updated = await tx.payment.findUniqueOrThrow({ where: { id } });
    if (locked.fee) await invoiceOnceReceived(tx, locked.fee);
    if (!hasInvoice(purpose)) return updated;

    // The finance company pays the payout and the commission; everything else the buyer
    const customerId = !sale
      ? payment.contract?.customerId ?? payment.installment?.contract?.customerId
      : sale.paymentMethod === "finance_company" && (purpose === "finance_payout" || purpose === "commission")
        ? sale.invoiceCustomerId || sale.customerId
        : sale.buyerCustomerId || sale.customerId;
    if (!customerId) throw httpError(422, "ไม่พบลูกค้าสำหรับออกใบกำกับภาษี");

    // The invoice row refers to the sale, which takes a lock on it. Take it now:
    // nothing may be waited for while holding the invoice-number lock
    if (sale) await tx.$queryRaw`SELECT id FROM sales WHERE id = ${sale.id} FOR SHARE`;
    await createTaxInvoice(tx, {
      saleId: sale?.id ?? null,
      paymentId: payment.id,
      customerId,
      type: INVOICE_TYPES[purpose],
      // The invoice is for the whole commission, also what was withheld from it
      totalAmount: settledBy({ amount: finalAmount, withheldTax: payment.withheldTax }) / 100,
    });

    return updated;
  };
  const result = await retryOnDeadlock(() => prisma.$transaction(approve, FRESH_READS));

  // The confirmation is worded as a tax invoice, so it only fits what has one
  if (!hasInvoice(purpose)) return { data: result };

  try {
    await sendPaymentConfirmation(id);
  } catch (err) {
    console.error("[verifyPayment] Notification trigger failed:", err);
  }

  return { data: result };
}

export async function getPaymentDetail(id: string) {
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: {
      installment: {
        include: { sale: { include: { customer: true } } },
      },
      contract: { select: { id: true, contractNumber: true, customer: person } },
      sale: saleSummary,
      addon: person,
      recordedBy: person,
      verifiedBy: person,
      rejectedBy: person,
    },
  });

  if (!payment) throw httpError(404, "ไม่พบรายการรับชำระ");

  return { data: payment };
}

// ─── LINE slips ───────────────────────────────────────────────────────────────

/**
 * Auto-create a payment record from a LINE image message.
 * Finds the customer by lineId, then associates with their oldest open installment.
 */
export async function createLinePayment(options: {
  lineUserId: string;
  lineMessageId: string;
  slipImageUrl?: string;
}) {
  const { lineUserId, lineMessageId, slipImageUrl } = options;

  const sender = await prisma.customer.findFirst({
    where: { lineId: lineUserId, isLineLinked: true },
    select: { id: true },
  });
  if (!sender) return { result: "unknown_sender" as const };

  const save = async (tx: Tx) => {
    const customer = await lockCustomer(tx, sender.id);

    // LINE may redeliver the same event, also while the first is still being
    // handled — don't create a second payment for it
    const existing = await tx.payment.findFirst({ where: { lineMessageId }, select: { id: true } });
    if (existing) return { result: "duplicate" as const };

    const installment = await tx.installment.findFirst({
      where: {
        status: { in: OPEN_INSTALLMENT_STATUSES },
        OR: [
          { contract: { customerId: customer.id, status: { in: LIVE_CONTRACT_STATUSES } } },
          { contractId: null, sale: { customerId: customer.id, status: { in: ["active", "defaulted"] } } },
        ],
      },
      orderBy: [{ dueDate: "asc" }, { installmentNumber: "asc" }],
    });
    if (!installment) return { result: "no_installment" as const, customer };

    const payment = await tx.payment.create({
      data: {
        installmentId: installment.id,
        contractId: installment.contractId,
        purpose: "installment",
        amount: 0,
        paymentDate: todayInBangkok(),
        paymentChannel: "line",
        slipImageUrl: slipImageUrl ?? null,
        lineMessageId,
        verified: false,
        notes: "สลิปส่งมาทาง LINE รอกรอกยอดเงินตามสลิป",
      },
    });
    return { result: "created" as const, payment, customer, installment };
  };
  return retryOnDeadlock(() => prisma.$transaction(save, TRANSACTION));
}
