import type { Prisma } from "@prisma/client";
import { dayOf, todayInBangkok } from "../../lib/dates.js";
import { nextPromotionFeeNumber } from "../../lib/doc-number.js";
import { httpError, type Paging } from "../../lib/http-error.js";
import { FRESH_READS, lockPromotionFee, lockSales, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { satang, sumOf } from "../../lib/money.js";
import { prisma } from "../../lib/prisma.js";
import {
  assignSales,
  commissionsWaiting,
  feeFigures,
  feeFiguresOf,
  feeLedger,
  freeSales,
  issueFeeInvoice,
  rejectUndecided,
  salesOfFee,
} from "../payments/index.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/index.js";
import { getSetting } from "../settings/index.js";
import type { CreateFeeInput, FeeInput, ListFeesInput } from "./promotion-fees.schemas.js";

const iso = (d: Date) => d.toISOString().slice(0, 10);
const person = { select: { id: true, name: true } } as const;
const companyFields = { id: true, name: true, idCardNumber: true, taxBranch: true, address: true } as const;
type Company = Prisma.CustomerGetPayload<{ select: typeof companyFields }>;

/** What a tax invoice says of a company registered for VAT, as far as nobody has filled it in. */
const missingOf = ({ idCardNumber, taxBranch, address }: Company): string[] => [
  // Companies added while selling carry a made-up number, and "—" for the rest
  ...(/^\d{13}$/.test(idCardNumber) ? [] : ["เลขประจำตัวผู้เสียภาษี"]),
  ...(taxBranch ? [] : ["สำนักงานใหญ่หรือสาขา"]),
  ...(address && !/^[—-]$/.test(address.trim()) ? [] : ["ที่อยู่"]),
];
const describeCompany = (company: Company) => ({ id: company.id, name: company.name, missing: missingOf(company) });

const include = {
  customer: { select: companyFields },
  createdBy: person,
  taxInvoice: feeLedger.taxInvoice,
  sales: {
    select: {
      id: true,
      saleDate: true,
      status: true,
      customer: person,
      motorcycle: {
        select: { brand: true, model: true, modelVersion: true, color: true, chassisNumber: true, engineNumber: true },
      },
    },
    orderBy: [{ saleDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  },
  payments: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: { recordedBy: person, verifiedBy: person, rejectedBy: person, ...RECEIPT_OF_PAYMENT },
  },
} satisfies Prisma.PromotionFeeInclude;
type FullFee = Prisma.PromotionFeeGetPayload<{ include: typeof include }>;

type Status = "open" | "paid" | "cancelled";
const statusOf = (cancelledAt: Date | null, { pending, outstanding }: { pending: number; outstanding: number }): Status =>
  cancelledAt ? "cancelled" : pending === 0 && outstanding === 0 ? "paid" : "open";

function describe(fee: FullFee) {
  const figures = feeFiguresOf({ ...fee, payments: fee.payments.filter((p) => !p.rejectedAt) });
  const { taxInvoice: invoice } = fee;
  return {
    id: fee.id,
    fee_number: fee.feeNumber,
    company: describeCompany(fee.customer),
    month: iso(fee.month).slice(0, 7),
    description: fee.description,
    notes: fee.notes,
    created_by: fee.createdBy,
    created_at: fee.createdAt,
    status: statusOf(fee.cancelledAt, figures),
    cancel_reason: fee.cancelReason,
    /** amount, vat and total: what the invoice is for today, or what was typed */
    ...figures,
    invoice: invoice && {
      id: invoice.id,
      invoice_number: invoice.invoiceNumber,
      date: iso(dayOf(invoice.issuedAt)),
      adjusted: invoice.adjustments.length > 0,
    },
    /** Whose commission is in it, also those that were cancelled since */
    sales: fee.sales.map(({ status, ...sale }) => ({ ...sale, cancelled: status === "cancelled" })),
    payments: fee.payments.map((p) => ({
      id: p.id,
      amount: Number(p.amount),
      withheld_tax: Number(p.withheldTax ?? 0),
      payment_date: iso(p.paymentDate),
      channel: p.paymentChannel,
      state: p.rejectedAt ? ("rejected" as const) : p.verified ? ("approved" as const) : ("pending" as const),
      notes: p.notes,
      recorded_by: p.recordedBy,
      decided_by: p.verifiedBy ?? p.rejectedBy,
      receipt: receiptOf(p),
    })),
  };
}

export async function getFee(id: string) {
  const fee = await prisma.promotionFee.findUnique({ where: { id }, include });
  if (!fee) throw httpError(404, "ไม่พบรายการค่าส่งเสริมการขาย");
  return { data: describe(fee) };
}

const NEWEST = [{ month: "desc" }, { feeNumber: "desc" }] satisfies Prisma.PromotionFeeOrderByWithRelationInput[];

export async function listFees({ state, q, customer_id, month }: ListFeesInput, { page, limit, skip }: Paging) {
  // What is owed is worked out, not stored. There are a few of these a month, so all are looked at
  const all = await prisma.promotionFee.findMany({
    where: {
      customerId: customer_id,
      month,
      ...(q && {
        OR: [
          { feeNumber: { contains: q } },
          { description: { contains: q } },
          { customer: { name: { contains: q } } },
          { taxInvoice: { invoiceNumber: { contains: q } } },
        ],
      }),
    },
    include: feeLedger,
    orderBy: NEWEST,
  });
  const rows = all.map((fee) => {
    const figures = feeFiguresOf(fee);
    return { id: fee.id, ...figures, status: statusOf(fee.cancelledAt, figures), isInvoiced: !!fee.taxInvoice };
  });
  const of = {
    open: rows.filter((r) => r.status === "open"),
    uninvoiced: rows.filter((r) => r.status !== "cancelled" && !r.isInvoiced),
    paid: rows.filter((r) => r.status === "paid"),
    all: rows,
  };
  const found = of[state];
  const shown = found.slice(skip, skip + limit).map((r) => r.id);
  const fees = await prisma.promotionFee.findMany({ where: { id: { in: shown } }, include, orderBy: NEWEST });
  return {
    data: fees.map(describe),
    total: found.length,
    page,
    summary: {
      open: { count: of.open.length, amount: sumOf(of.open, (r) => r.outstanding), pending: sumOf(of.open, (r) => r.pending) },
      uninvoiced: { count: of.uninvoiced.length, amount: sumOf(of.uninvoiced, (r) => r.total) },
    },
  };
}

/** What the form starts from: the finance companies with the sales that wait for a commission, and what papers add to a year */
export async function feeOptions() {
  const [companies, waiting, dateFormat] = await Promise.all([
    prisma.customer.findMany({ where: { type: "finance", anonymizedAt: null }, select: companyFields, orderBy: { name: "asc" } }),
    commissionsWaiting(),
    getSetting("date_format"),
  ]);
  const salesOf = new Map(waiting.data.map(({ company, sales }) => [company.id, sales]));
  return {
    data: {
      companies: companies.map((c) => ({ ...describeCompany(c), waiting: salesOf.get(c.id) ?? [] })),
      years_added: dateFormat === "buddhist" ? 543 : 0,
    },
  };
}

// ─── Create, change ───────────────────────────────────────────────────────────

async function assertCompany(tx: Tx, id: string): Promise<void> {
  const company = await tx.customer.findUnique({ where: { id }, select: { type: true, anonymizedAt: true } });
  if (!company || company.anonymizedAt) throw httpError(404, "ไม่พบบริษัทไฟแนนซ์");
  if (company.type !== "finance") throw httpError(400, "ค่าส่งเสริมการขายออกให้ได้เฉพาะบริษัทไฟแนนซ์");
}

/** The same sum entered twice would get two tax invoices: another one for a month has to be meant. */
async function assertNotTwice(tx: Tx, { customer_id, month, same_month_ok }: FeeInput, self?: string): Promise<void> {
  if (same_month_ok) return;
  const other = await tx.promotionFee.findFirst({
    where: { customerId: customer_id, month, cancelledAt: null, ...(self && { id: { not: self } }) },
    select: { feeNumber: true },
  });
  if (other) {
    throw httpError(409, `ไฟแนนซ์นี้มีค่าส่งเสริมการขายของเดือนนี้แล้ว (${other.feeNumber}) ถ้าเป็นคนละยอดกัน ให้ยืนยันแล้วบันทึกอีกครั้ง`);
  }
}

const columns = (input: FeeInput) => ({
  customerId: input.customer_id,
  month: input.month,
  description: input.description,
  amount: input.amount,
  vatAmount: input.vat_amount,
  notes: input.notes ?? null,
});

export async function createFee(input: CreateFeeInput, userId: string) {
  const create = async (tx: Tx) => {
    await lockSales(tx, input.sale_ids);
    // Whoever holds the number is the only one adding a fee, so two people can't both find none for the month
    const feeNumber = await nextPromotionFeeNumber(tx, todayInBangkok());
    await assertCompany(tx, input.customer_id);
    await assertNotTwice(tx, input);
    const fee = await tx.promotionFee.create({ data: { ...columns(input), feeNumber, createdByUserId: userId } });
    await assignSales(tx, fee, input.sale_ids);
    if (input.issue_invoice) await issueFeeInvoice(tx, fee);
    return fee.id;
  };
  return getFee(await retryOnDeadlock(() => prisma.$transaction(create, FRESH_READS)));
}

/** Until it has a tax invoice. After that its amounts are changed on the invoice, where every change is on record. */
export async function updateFee(id: string, input: FeeInput) {
  const update = async (tx: Tx) => {
    const fee = await lockPromotionFee(tx, id);
    if (fee.cancelledAt) throw httpError(409, "รายการนี้ถูกยกเลิกแล้ว");
    const invoice = await tx.taxInvoice.findUnique({ where: { promotionFeeId: id }, select: { invoiceNumber: true } });
    if (invoice) {
      throw httpError(409, `ออกใบกำกับภาษีแล้ว (${invoice.invoiceNumber}) แก้ที่นี่ไม่ได้ ถ้ายอดผิดให้ปรับยอดที่หน้าใบกำกับภาษีขาย`);
    }
    const { pending } = await feeFigures(tx, id);
    if (input.customer_id !== fee.customerId) {
      if (pending > 0) throw httpError(409, "บันทึกเงินเข้าของรายการนี้แล้ว เปลี่ยนไฟแนนซ์ไม่ได้");
      if ((await salesOfFee(tx, id)).length > 0) {
        throw httpError(409, "ในรายการนี้มีรถของไฟแนนซ์เดิมอยู่ เอารถออกก่อนจึงเปลี่ยนไฟแนนซ์ได้");
      }
    }
    if (satang(pending) > satang(input.amount) + satang(input.vat_amount)) {
      throw httpError(409, `บันทึกเงินเข้าไว้แล้ว ${pending.toFixed(2)} บาท ยอดใหม่ต้องไม่น้อยกว่านี้`);
    }
    await assertCompany(tx, input.customer_id);
    await assertNotTwice(tx, input, id);
    await tx.promotionFee.update({ where: { id }, data: columns(input) });
  };
  await retryOnDeadlock(() => prisma.$transaction(update, FRESH_READS));
  return getFee(id);
}

/** Whose commission is in it. The tax invoice names no motorcycle, so this can change after it too. */
export async function setFeeSales(id: string, saleIds: string[]) {
  await retryOnDeadlock(() => prisma.$transaction((tx) => assignSales(tx, id, saleIds), FRESH_READS));
  return getFee(id);
}

/** Its tax invoice, before the money or after. */
export async function invoiceFee(id: string) {
  const issue = async (tx: Tx) => {
    const fee = await lockPromotionFee(tx, id);
    if (fee.cancelledAt) throw httpError(409, "รายการนี้ถูกยกเลิกแล้ว ออกใบกำกับภาษีไม่ได้");
    const existing = await tx.taxInvoice.findUnique({ where: { promotionFeeId: id }, select: { invoiceNumber: true } });
    if (existing) throw httpError(409, `รายการนี้ออกใบกำกับภาษีแล้ว (${existing.invoiceNumber})`);
    await issueFeeInvoice(tx, fee);
  };
  await retryOnDeadlock(() => prisma.$transaction(issue, FRESH_READS));
  return getFee(id);
}

/** Its sales wait for a commission again, and money nobody has approved is rejected with it. An invoice stays on the sales VAT report, marked as cancelled. */
export async function cancelFee(id: string, reason: string, user: { id: string; isAdmin: boolean }) {
  const cancel = async (tx: Tx) => {
    const fee = await freeSales(tx, id);
    if (fee.cancelledAt) throw httpError(409, "รายการนี้ถูกยกเลิกไปแล้ว");
    const { approved } = await feeFigures(tx, id);
    const isInvoiced = (await tx.taxInvoice.count({ where: { promotionFeeId: id } })) > 0;
    if ((approved > 0 || isInvoiced) && !user.isAdmin) {
      throw httpError(403, "รายการนี้ออกใบกำกับภาษีหรือรับเงินแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ");
    }
    await rejectUndecided(tx, { promotionFeeId: id }, user.id, `ยกเลิกค่าส่งเสริมการขาย: ${reason}`);
    await tx.promotionFee.update({ where: { id }, data: { cancelledAt: new Date(), cancelReason: reason } });
  };
  await retryOnDeadlock(() => prisma.$transaction(cancel, FRESH_READS));
  return getFee(id);
}
