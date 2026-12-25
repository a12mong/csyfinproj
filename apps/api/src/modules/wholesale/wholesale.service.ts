import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../../lib/dates.js";
import { nextBillNumber } from "../../lib/doc-number.js";
import { NEEDS_SLIP } from "../../lib/form.js";
import { httpError, type Paging } from "../../lib/http-error.js";
import { FRESH_READS, lockBill, lockDeposits, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { claimBike, restockBike } from "../deposits/bikes.js";
import { planUse, settleDeposits, takeFromDeposits } from "../deposits/ledger.js";
import { satang } from "../finance/money.js";
import { createTaxInvoice } from "../payments/invoices.service.js";
import { rejectUndecided } from "../payments/undecided.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/receipt-of.js";
import { receiptAfterwards } from "../receipts/receipts.service.js";
import { getSetting } from "../settings/settings.service.js";
import { billFigures, billLedger, figuresOf, settleBill } from "./figures.js";
import type { CancelBillInput, CreateBillInput, ListBillsInput, UpdateBillInput } from "./wholesale.schemas.js";

const DAY_MS = 86_400_000;
const DEFAULT_CREDIT_DAYS = 30;

export const defaultCreditDays = async (): Promise<number> => {
  const days = Number((await getSetting("wholesale_credit_days")) ?? DEFAULT_CREDIT_DAYS);
  return Number.isInteger(days) && days >= 0 ? days : DEFAULT_CREDIT_DAYS;
};

const iso = (d: Date) => d.toISOString().slice(0, 10);
const dueAfter = (day: Date, days: number) => new Date(day.getTime() + days * DAY_MS);

const person = { select: { id: true, name: true } } as const;
const bikeFields = {
  select: { id: true, brand: true, model: true, color: true, chassisNumber: true, engineNumber: true },
} as const;

const billInclude = {
  customer: { select: { id: true, name: true, phone: true, address: true } },
  soldBy: person,
  sales: { orderBy: [{ createdAt: "asc" }, { id: "asc" }], include: { motorcycle: bikeFields } },
  payments: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      recordedBy: person,
      verifiedBy: person,
      rejectedBy: person,
      deposit: { select: { id: true, depositNumber: true } },
      ...RECEIPT_OF_PAYMENT,
    },
  },
  taxInvoices: { select: { id: true, invoiceNumber: true, issuedAt: true, totalAmount: true } },
} satisfies Prisma.WholesaleBillInclude;
export type FullBill = Prisma.WholesaleBillGetPayload<{ include: typeof billInclude }>;

const live = (bill: FullBill) => ({
  sales: bill.sales.filter((s) => s.status !== "cancelled"),
  payments: bill.payments.filter((p) => !p.rejectedAt),
});

function describe(bill: FullBill, today: Date) {
  const figures = figuresOf(live(bill));
  const late = bill.status === "open" ? Math.round((today.getTime() - bill.dueDate.getTime()) / DAY_MS) : 0;
  return {
    id: bill.id,
    bill_number: bill.billNumber,
    customer: bill.customer,
    bill_date: iso(bill.billDate),
    credit_days: bill.creditDays,
    due_date: iso(bill.dueDate),
    status: bill.status,
    /** Above 0 once the credit has run out */
    days_overdue: Math.max(0, late),
    /** Below 0 when overdue; null when nothing is owed any more */
    days_left: bill.status === "open" ? -late : null,
    notes: bill.notes,
    sold_by: bill.soldBy,
    created_at: bill.createdAt,
    ...figures,
    bikes: bill.sales.map((s) => ({
      sale_id: s.id,
      status: s.status,
      price: (satang(s.totalPrice) - satang(s.discountAmount)) / 100,
      motorcycle: {
        id: s.motorcycle.id,
        name: `${s.motorcycle.brand} ${s.motorcycle.model}`,
        color: s.motorcycle.color,
        chassis_number: s.motorcycle.chassisNumber,
        engine_number: s.motorcycle.engineNumber,
      },
    })),
    payments: bill.payments.map((p) => ({
      id: p.id,
      amount: Number(p.amount),
      payment_date: iso(p.paymentDate),
      channel: p.paymentChannel,
      state: p.rejectedAt ? ("rejected" as const) : p.verified ? ("approved" as const) : ("pending" as const),
      notes: p.notes,
      slip_image_url: p.slipImageUrl,
      deposit: p.deposit && { id: p.deposit.id, deposit_number: p.deposit.depositNumber },
      recorded_by: p.recordedBy,
      decided_by: p.verifiedBy ?? p.rejectedBy,
      receipt: receiptOf(p),
    })),
    tax_invoices: bill.taxInvoices.map((t) => ({
      id: t.id,
      invoice_number: t.invoiceNumber,
      issued_at: t.issuedAt,
      total_amount: Number(t.totalAmount),
    })),
  };
}

export async function loadBill(id: string): Promise<FullBill> {
  const bill = await prisma.wholesaleBill.findUnique({ where: { id }, include: billInclude });
  if (!bill) throw httpError(404, "ไม่พบบิลขายส่ง");
  return bill;
}

export const getBill = async (id: string) => ({ data: describe(await loadBill(id), todayInBangkok()) });

const SOON_DAYS = 7;

export async function listBills(filter: ListBillsInput, { page, limit, skip }: Paging) {
  const today = todayInBangkok();
  const { state } = filter;
  const where: Prisma.WholesaleBillWhereInput = {
    customerId: filter.customer_id,
    ...(state === "overdue" ? { status: "open", dueDate: { lt: today } } : state !== "all" && { status: state }),
    ...(filter.q && {
      OR: [
        { billNumber: { contains: filter.q } },
        { customer: { name: { contains: filter.q } } },
        { customer: { phone: { contains: filter.q } } },
        {
          sales: {
            some: {
              motorcycle: {
                OR: [{ chassisNumber: { contains: filter.q } }, { engineNumber: { contains: filter.q } }],
              },
            },
          },
        },
      ],
    }),
  };
  const owing = state === "open" || state === "overdue";
  const [rows, total, open, credit] = await Promise.all([
    prisma.wholesaleBill.findMany({
      where,
      skip,
      take: limit,
      include: billInclude,
      // Money to collect: the most urgent first
      orderBy: owing ? [{ dueDate: "asc" }, { billNumber: "asc" }] : [{ createdAt: "desc" }, { id: "asc" }],
    }),
    prisma.wholesaleBill.count({ where }),
    prisma.wholesaleBill.findMany({ where: { status: "open" }, select: { dueDate: true, ...billLedger } }),
    defaultCreditDays(),
  ]);

  // As on each bill: money that waits for approval is not asked for again, but it is shown
  const owed = open.map((b) => ({ dueDate: b.dueDate, ...figuresOf(b) }));
  const add = (bills: typeof owed, what: "outstanding" | "pending") =>
    bills.reduce((n, b) => n + satang(b[what]), 0) / 100;
  const sum = (bills: typeof owed) => ({
    count: bills.length,
    amount: add(bills, "outstanding"),
    pending: add(bills, "pending"),
  });
  return {
    data: rows.map((b) => describe(b, today)),
    total,
    page,
    summary: {
      open: sum(owed),
      overdue: sum(owed.filter((b) => b.dueDate < today)),
      due_soon: sum(owed.filter((b) => b.dueDate >= today && b.dueDate <= dueAfter(today, SOON_DAYS))),
    },
    default_credit_days: credit,
  };
}

// ─── Create ───────────────────────────────────────────────────────────────────

export async function createBill(input: CreateBillInput, userId: string) {
  const customer = await prisma.customer.findUnique({ where: { id: input.customer_id }, select: { type: true } });
  if (!customer) throw httpError(404, "ไม่พบร้านที่ซื้อ");
  if (customer.type === "finance") throw httpError(400, "ขายส่งต้องขายให้ร้านค้าหรือลูกค้า ไม่ใช่บริษัทไฟแนนซ์");
  if (input.paid_now > 0 && input.payment_channel === "bank_transfer" && !input.slip_image) {
    throw httpError(400, NEEDS_SLIP);
  }
  const days = input.credit_days ?? (await defaultCreditDays());
  const today = todayInBangkok();
  // Always in the same order, so two bills with the same motorcycles never wait for each other in a circle
  const bikes = [...input.motorcycles].sort((a, b) => a.id.localeCompare(b.id));

  const create = async (tx: Tx) => {
    const deposits = await lockDeposits(tx, input.deposits.map((d) => d.id));
    for (const bike of bikes) await claimBike(tx, bike.id, [input.customer_id]);
    const total = bikes.reduce((sum, b) => sum + satang(b.price), 0) / 100;
    const uses = await planUse(tx, deposits, input.deposits, input.customer_id, total);
    const left = satang(total) - uses.reduce((sum, u) => sum + satang(u.amount), 0);
    if (satang(input.paid_now) > left) throw httpError(400, "ยอดที่จ่ายวันนี้มากกว่ายอดของบิล");

    const bill = await tx.wholesaleBill.create({
      data: {
        billNumber: await nextBillNumber(tx, today),
        customerId: input.customer_id,
        billDate: today,
        creditDays: days,
        dueDate: dueAfter(today, days),
        notes: input.notes ?? null,
        soldByUserId: userId,
      },
    });
    // One at a time: the bill lists them in the order they were made, as they were chosen
    for (const { id, price } of input.motorcycles) {
      await tx.sale.create({
        data: {
          wholesaleBillId: bill.id,
          customerId: input.customer_id,
          invoiceCustomerId: input.customer_id,
          buyerCustomerId: input.customer_id,
          motorcycleId: id,
          saleDate: today,
          totalPrice: price,
          downPayment: 0,
          financeAmount: price,
          numInstallments: 0,
          interestRate: 0,
          paymentMethod: "wholesale",
          soldByUserId: userId,
          status: "active",
        },
      });
    }
    const batchId = randomUUID();
    const paid = await takeFromDeposits(tx, uses, { wholesaleBillId: bill.id, purpose: "wholesale", batchId }, userId);
    if (input.paid_now > 0) {
      paid.push(
        await tx.payment.create({
          data: {
            wholesaleBillId: bill.id,
            purpose: "wholesale",
            amount: input.paid_now,
            paymentDate: today,
            paymentChannel: input.payment_channel,
            slipImageUrl: input.slip_image ?? null,
            recordedByUserId: userId,
            batchId,
          },
        })
      );
    }
    return { id: bill.id, paymentIds: paid.map((p) => p.id) };
  };
  const { id, paymentIds } = await retryOnDeadlock(() => prisma.$transaction(create, FRESH_READS));
  const receipt = input.issue_receipt && input.paid_now > 0 ? await receiptAfterwards(paymentIds, userId) : undefined;
  return { ...(await getBill(id)), ...receipt };
}

// ─── Change / cancel ──────────────────────────────────────────────────────────

export async function updateBill(id: string, input: UpdateBillInput) {
  await prisma.$transaction(async (tx) => {
    const bill = await lockBill(tx, id);
    const days = input.credit_days;
    if (days !== undefined && days !== bill.creditDays && bill.status !== "open") {
      throw httpError(409, "เปลี่ยนวันเครดิตได้เฉพาะบิลที่ยังค้างชำระ");
    }
    await tx.wholesaleBill.update({
      where: { id },
      data: {
        ...(input.notes !== undefined && { notes: input.notes || null }),
        ...(days !== undefined && { creditDays: days, dueDate: dueAfter(bill.billDate, days) }),
      },
    });
  });
  return getBill(id);
}

/** Take motorcycles off the bill, or cancel all of it. They go back into stock. */
export async function cancelBikes(id: string, input: CancelBillInput, user: { id: string; isAdmin: boolean }) {
  const reason = input.reason!;
  const cancel = async (tx: Tx) => {
    const bill = await lockBill(tx, id);
    if (bill.status === "cancelled") throw httpError(409, "บิลนี้ถูกยกเลิกไปแล้ว");
    const onBill = await tx.sale.findMany({
      where: { wholesaleBillId: id, status: { not: "cancelled" } },
      orderBy: { motorcycleId: "asc" },
    });
    const wanted = new Set(input.sale_ids ?? onBill.map((s) => s.id));
    const taken = onBill.filter((s) => wanted.has(s.id));
    if (taken.length !== wanted.size) throw httpError(409, "มีรถที่ไม่ได้อยู่ในบิลนี้แล้ว กรุณารีเฟรช");
    const whole = taken.length === onBill.length;

    const { total, approved, pending } = await billFigures(tx, id);
    const invoiced = (await tx.taxInvoice.count({ where: { wholesaleBillId: id } })) > 0;
    if ((approved > 0 || invoiced) && !user.isAdmin) {
      throw httpError(403, "บิลนี้รับเงินหรือออกใบกำกับภาษีแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ");
    }
    if (!whole) {
      if (invoiced) {
        throw httpError(409, "บิลนี้ออกใบกำกับภาษีแล้ว ยกเลิกบางคันไม่ได้ ให้ยกเลิกทั้งบิลแล้วออกบิลใหม่");
      }
      const left = satang(total) - taken.reduce((sum, s) => sum + satang(s.totalPrice) - satang(s.discountAmount), 0);
      if (satang(approved) + satang(pending) > left) {
        throw httpError(409, "ยกเลิกบางคันไม่ได้ เพราะรับเงินไว้มากกว่าราคารถที่เหลือในบิล ให้ปฏิเสธรายการรับเงินที่ยังไม่อนุมัติก่อน");
      }
    }

    const cancelledAt = new Date();
    for (const sale of taken) {
      await tx.sale.update({
        where: { id: sale.id },
        data: {
          status: "cancelled",
          cancelledAt,
          notes: [sale.notes, `[ยกเลิก] ${reason}`].filter(Boolean).join("\n"),
        },
      });
    }
    if (whole) {
      const freed = await rejectUndecided(tx, { wholesaleBillId: id }, user.id, `ยกเลิกบิลขายส่ง: ${reason}`);
      await settleDeposits(tx, freed);
      await tx.wholesaleBill.update({
        where: { id },
        data: { status: "cancelled", notes: [bill.notes, `[ยกเลิก] ${reason}`].filter(Boolean).join("\n") },
      });
    }
    for (const sale of taken) await restockBike(tx, sale.motorcycleId);
    if (!whole) await settleBill(tx, id);
    return whole ? approved : 0;
  };
  const approved = await retryOnDeadlock(() => prisma.$transaction(cancel, FRESH_READS));
  return {
    ...(await getBill(id)),
    /** Approved money that stays on record; giving it back is up to the shop */
    approved_amount: approved,
  };
}

/** One tax invoice for everything on the bill, made when the shop asks for it. */
export async function issueBillInvoice(id: string) {
  const issue = async (tx: Tx) => {
    const bill = await lockBill(tx, id);
    if (bill.status === "cancelled") throw httpError(409, "บิลนี้ถูกยกเลิกแล้ว ออกใบกำกับภาษีไม่ได้");
    const existing = await tx.taxInvoice.findFirst({ where: { wholesaleBillId: id }, select: { invoiceNumber: true } });
    if (existing) throw httpError(409, `บิลนี้ออกใบกำกับภาษีแล้ว (${existing.invoiceNumber})`);
    const { total } = await billFigures(tx, id);
    await createTaxInvoice(tx, {
      wholesaleBillId: id,
      customerId: bill.customerId,
      type: "wholesale",
      totalAmount: total,
    });
  };
  await retryOnDeadlock(() => prisma.$transaction(issue));
  return getBill(id);
}
