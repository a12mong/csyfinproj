import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { bikeAndColor, BIKE_FIELDS, bikeNumbers, bikeText } from "../../lib/bike.js";
import { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../../lib/dates.js";
import { nextReceiptNumber } from "../../lib/doc-number.js";
import { httpError, type Paging } from "../../lib/http-error.js";
import { FRESH_READS, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { effectivePurpose, PURPOSE_LABELS, settledBy, type PaymentPurpose } from "../../lib/sale-receivables.js";
import { satang, sumOf } from "../../lib/money.js";
import { getSetting } from "../settings/index.js";
import { billFigures } from "../balances/index.js";

// A receipt says that the shop took this money, so staff issue it when they take
// it, before anyone approves the payment. If the payment is rejected later, the
// receipt becomes void and the rest of it can get a new one. Tax invoices are
// separate: they still come with the approval.

const bikeFields = { select: BIKE_FIELDS } as const;
const contractFields = {
  select: { id: true, contractNumber: true, customerId: true, numInstallments: true, contractSales: { select: { sale: { select: { motorcycle: bikeFields } } } } },
} as const;

const paymentInclude = {
  addon: { select: { name: true } },
  contract: contractFields,
  installment: { select: { installmentNumber: true, contract: contractFields, sale: { select: { customerId: true, motorcycle: bikeFields } } } },
  sale: {
    select: {
      paymentMethod: true,
      downPayment: true,
      commissionAmount: true,
      customerId: true,
      buyerCustomerId: true,
      invoiceCustomerId: true,
      financeAmount: true,
      financeCompanyName: true,
      customer: { select: { name: true } },
      motorcycle: bikeFields,
    },
  },
  wholesaleBill: {
    select: {
      id: true,
      billNumber: true,
      customerId: true,
      sales: { where: { status: { not: "cancelled" } }, select: { motorcycle: bikeFields } },
    },
  },
  promotionFee: { select: { customerId: true, feeNumber: true, description: true, taxInvoice: { select: { invoiceNumber: true } } } },
  deposit: {
    select: {
      id: true,
      depositNumber: true,
      customerId: true,
      wanted: true,
      motorcycle: bikeFields,
      sale: { select: { motorcycle: bikeFields } },
      payments: {
        where: { paymentChannel: { not: "deposit" } },
        select: { receiptItems: { where: { activePaymentId: { not: null } }, select: { receipt: { select: { receiptNumber: true } } } } },
      },
    },
  },
} satisfies Prisma.PaymentInclude;
export type ReceiptPayment = Prisma.PaymentGetPayload<{ include: typeof paymentInclude }>;

/** Either the payments, or the batch they were recorded in */
export interface IssueReceiptInput {
  payment_ids?: string[];
  batch_id?: string;
}

const contractOf = (p: ReceiptPayment) => p.contract ?? p.installment?.contract ?? null;

/** Who handed the money over: the finance company for its transfers, otherwise the customer. */
function payerOf(p: ReceiptPayment): string | null {
  const { sale } = p;
  const purpose = effectivePurpose(p, sale);
  if (sale && (purpose === "finance_payout" || purpose === "commission")) return sale.invoiceCustomerId ?? sale.customerId;
  return (
    contractOf(p)?.customerId ??
    p.wholesaleBill?.customerId ??
    p.promotionFee?.customerId ??
    p.deposit?.customerId ??
    (sale ? sale.buyerCustomerId ?? sale.customerId : null) ??
    p.installment?.sale?.customerId ??
    null
  );
}

/** What the payer still owes on the one contract or bill the money went to. */
async function balanceAfter(tx: Tx, payments: ReceiptPayment[]): Promise<number | null> {
  const contracts = new Set(payments.map((p) => contractOf(p)?.id));
  const bills = new Set(payments.map((p) => p.wholesaleBill?.id));
  const [contractId] = contracts;
  if (contracts.size === 1 && contractId) {
    const installments = await tx.installment.findMany({
      where: { contractId },
      select: { amountDue: true, amountPaid: true },
    });
    return Math.max(0, sumOf(installments, (i) => (satang(i.amountDue) - satang(i.amountPaid)) / 100));
  }
  const [billId] = bills;
  if (bills.size === 1 && billId) return (await billFigures(tx, billId)).outstanding;
  return null;
}

/** Payments of one batch were recorded together: by its id nobody needs to know them one by one. */
async function paymentsFor({ payment_ids, batch_id }: IssueReceiptInput): Promise<string[]> {
  if (!batch_id) return [...new Set(payment_ids)].sort();
  const rows = await prisma.payment.findMany({
    where: { batchId: batch_id, rejectedAt: null },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  if (rows.length === 0) throw httpError(404, "ไม่พบรายการรับชำระ");
  return rows.map((r) => r.id);
}

export async function issueReceipt(input: IssueReceiptInput, userId: string) {
  const ids = await paymentsFor(input);
  const first = await getSetting("receipt_next_number");

  const issue = async (tx: Tx) => {
    // First statement: a rejection of one of them either is seen below or waits for this receipt
    await tx.$queryRaw`SELECT id FROM payments WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
    const payments = await tx.payment.findMany({
      where: { id: { in: ids } },
      include: { ...paymentInclude, receiptItems: { where: { activePaymentId: { not: null } }, select: { receipt: { select: { receiptNumber: true } } } } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    if (payments.length !== ids.length) throw httpError(404, "ไม่พบรายการรับชำระบางรายการ");
    const covered = payments.find((p) => p.receiptItems.length > 0);
    if (covered) throw httpError(409, `มีรายการที่ออกใบเสร็จแล้ว (${covered.receiptItems[0]!.receipt.receiptNumber}) กรุณารีเฟรช`);
    if (payments.some((p) => p.rejectedAt)) throw httpError(409, "มีรายการที่ถูกปฏิเสธไปแล้ว ออกใบเสร็จไม่ได้");
    if (payments.some((p) => Number(p.amount) <= 0)) throw httpError(409, "สลิปนี้ยังไม่ได้กรอกยอดเงิน กรอกยอดและอนุมัติก่อนออกใบเสร็จ");
    const payers = new Set(payments.map(payerOf));
    const [customerId] = payers;
    if (payers.size !== 1 || !customerId) throw httpError(409, "ใบเสร็จหนึ่งใบเป็นของผู้จ่ายเงินคนเดียว กรุณาแยกใบ");
    const money = payments.filter((p) => p.paymentChannel !== "deposit");
    if (money.length === 0) throw httpError(409, "หักจากมัดจำอย่างเดียว ไม่มีเงินรับเพิ่ม ใบเสร็จของเงินนี้คือใบที่ออกตอนรับมัดจำ");

    // Money counts as handed over from here on, also where a sale had only listed it as expected
    const id = randomUUID();
    await tx.payment.updateMany({ where: { id: { in: ids }, batchId: null }, data: { batchId: id } });

    // Numbered by the day it is written; the money may be of an earlier one
    const today = todayInBangkok();
    const receivedOn = new Date(Math.max(...money.map((p) => p.paymentDate.getTime())));
    const balance = await balanceAfter(tx, payments);
    return tx.receipt.create({
      data: {
        id,
        receiptNumber: await nextReceiptNumber(tx, today, first),
        customerId,
        receivedOn,
        totalAmount: sumOf(money, (p) => p.amount),
        balanceAfter: balance,
        issuedByUserId: userId,
        items: {
          create: payments.map((p, i) => ({ paymentId: p.id, activePaymentId: p.id, amount: p.amount, sortOrder: i })),
        },
      },
    });
  };
  const receipt = await retryOnDeadlock(() => prisma.$transaction(issue, FRESH_READS));
  return {
    data: { id: receipt.id, receipt_number: receipt.receiptNumber, total_amount: Number(receipt.totalAmount) },
  };
}

/**
 * The receipt that goes with something just saved. On its own, after it: what was
 * sold stays sold when the receipt fails, which can then be written later.
 */
export async function receiptAfterwards(paymentIds: string[], userId: string) {
  try {
    return { receipt: (await issueReceipt({ payment_ids: paymentIds }, userId)).data };
  } catch (err) {
    console.error("[receipts] after saving:", err);
    return { receipt: null, warnings: ["บันทึกแล้ว แต่ออกใบเสร็จไม่สำเร็จ ให้กดออกใบเสร็จอีกครั้งที่รายการรับเงิน"] };
  }
}

/** Void the receipts that cover these payments, e.g. because one was rejected. */
export async function voidReceiptsOf(tx: Tx, paymentIds: string[], reason: string, userId: string): Promise<void> {
  const receipts = await tx.receipt.findMany({
    where: { items: { some: { activePaymentId: { in: paymentIds } } } },
    select: { id: true },
  });
  for (const { id } of receipts) await voidOne(tx, id, reason, userId);
}

async function voidOne(tx: Tx, id: string, reason: string, userId: string): Promise<boolean> {
  const { count } = await tx.receipt.updateMany({
    where: { id, voidedAt: null },
    data: { voidedAt: new Date(), voidReason: reason.slice(0, 500), voidedByUserId: userId },
  });
  await tx.receiptItem.updateMany({ where: { receiptId: id }, data: { activePaymentId: null } });
  return count === 1;
}

export async function voidReceipt(id: string, reason: string, userId: string) {
  await retryOnDeadlock(() =>
    prisma.$transaction(async (tx) => {
      if (!(await tx.receipt.count({ where: { id } }))) throw httpError(404, "ไม่พบใบเสร็จ");
      if (!(await voidOne(tx, id, reason, userId))) throw httpError(409, "ใบเสร็จนี้ยกเลิกไปแล้ว");
    })
  );
  const { data } = await getReceipt(id);
  return { data };
}

// ─── Reading ──────────────────────────────────────────────────────────────────

const person = { select: { id: true, name: true } } as const;
const receiptInclude = {
  customer: true,
  issuedBy: person,
  voidedBy: person,
  items: { orderBy: { sortOrder: "asc" }, include: { payment: { include: paymentInclude } } },
} satisfies Prisma.ReceiptInclude;
export type FullReceipt = Prisma.ReceiptGetPayload<{ include: typeof receiptInclude }>;

export interface ReceiptLine {
  text: string;
  details: string[];
  /** Below zero for money already taken as a deposit, and for tax that a finance company withheld */
  amount: number;
}

const WITHHELD_TAX = "หัก ภาษี ณ ที่จ่าย";

/** `bikes`: what an installment is for, said once on the receipt however many installments it has */
function lineOf(payment: ReceiptPayment): Omit<ReceiptLine, "amount"> & { bikes?: string[] } {
  const { sale, deposit, wholesaleBill: bill, promotionFee: fee, installment } = payment;
  const purpose: PaymentPurpose = effectivePurpose(payment, sale);
  const contract = contractOf(payment);
  const bike = sale?.motorcycle;
  const ofBike = (text: string, ...more: string[]) => ({
    text: bike ? `${text} ${bikeAndColor(bike)}` : text,
    details: [...(bike ? [bikeNumbers(bike)] : []), ...more],
  });
  switch (purpose) {
    case "motorcycle":
      return ofBike("ค่ารถจักรยานยนต์");
    case "down_payment":
      return ofBike("เงินดาวน์รถจักรยานยนต์");
    case "finance_payout":
      return ofBike("ยอดจัดไฟแนนซ์ ค่ารถจักรยานยนต์", `ผู้ซื้อ ${sale?.customer.name ?? "-"}`);
    case "commission":
      return ofBike("ค่าคอมมิชชันการขายรถจักรยานยนต์", `ผู้ซื้อ ${sale?.customer.name ?? "-"}`);
    case "promotion_fee":
      return {
        text: fee?.description ?? PURPOSE_LABELS.promotion_fee,
        details: [
          [`เลขที่รายการ ${fee?.feeNumber ?? "-"}`, fee?.taxInvoice && `ใบกำกับภาษี ${fee.taxInvoice.invoiceNumber}`]
            .filter(Boolean)
            .join(" · "),
        ],
      };
    case "addon":
      return { text: payment.addon?.name ?? PURPOSE_LABELS.addon, details: [] };
    case "wholesale":
      return {
        text: `ชำระค่ารถจักรยานยนต์ตามบิลขายส่ง ${bill?.billNumber ?? ""} (${bill?.sales.length ?? 0} คัน)`,
        details: [],
      };
    case "booking_deposit": {
      const held = deposit?.motorcycle;
      return {
        text: `มัดจำจองรถจักรยานยนต์ ${held ? bikeAndColor(held) : deposit?.wanted ?? ""}`.trim(),
        details: [...(held ? [bikeNumbers(held)] : []), `เลขที่มัดจำ ${deposit?.depositNumber ?? "-"}`],
      };
    }
    case "transfer_fee": {
      const of = deposit?.sale?.motorcycle ?? bike;
      return {
        text: "รับฝากค่าโอนเล่มทะเบียน",
        details: [`เลขที่เงินฝาก ${deposit?.depositNumber ?? "-"}`, ...(of && !bike ? [bikeText(of)] : [])],
      };
    }
    default: {
      const nth = installment ? `งวดที่ ${installment.installmentNumber}${contract ? `/${contract.numInstallments}` : ""}` : "";
      const bikes = contract?.contractSales.map((cs) => cs.sale.motorcycle) ?? [];
      return {
        text: [purpose === "late_fee" ? "ค่าปรับชำระล่าช้า" : "ค่างวด", nth, contract && `สัญญา ${contract.contractNumber}`]
          .filter(Boolean)
          .join(" "),
        details: [],
        bikes: bikes.map(bikeText),
      };
    }
  }
}

/**
 * What stands on the paper. Money out of a deposit first shows the full price, then
 * comes off as a line of its own. So does tax that the payer kept back.
 */
export function linesOf(receipt: Pick<FullReceipt, "items">): ReceiptLine[] {
  const lines = new Map<string, ReceiptLine & { bikes: string[] }>();
  const taken: ReceiptLine[] = [];
  for (const { payment, amount } of receipt.items) {
    const { text, details, bikes = [] } = lineOf(payment);
    // The down payment and the deposit that pays part of it are one line
    const key = [text, ...details].join("\n");
    const line = lines.get(key) ?? { text, details, bikes, amount: 0 };
    line.amount = (satang(line.amount) + settledBy({ amount, withheldTax: payment.withheldTax })) / 100;
    lines.set(key, line);
    if (satang(payment.withheldTax) > 0) {
      // One line for the whole transfer, however many commissions are in it
      let tax = taken.find((line) => line.text === WITHHELD_TAX);
      if (!tax) taken.push((tax = { text: WITHHELD_TAX, details: [], amount: 0 }));
      tax.amount = (satang(tax.amount) - satang(payment.withheldTax)) / 100;
    }
    if (payment.paymentChannel === "deposit") {
      const receipts = payment.deposit?.payments.flatMap((p) => p.receiptItems.map((i) => i.receipt.receiptNumber)) ?? [];
      taken.push({
        text: "หักเงินมัดจำที่รับไว้แล้ว",
        details: [
          [`เลขที่มัดจำ ${payment.deposit?.depositNumber ?? "-"}`, receipts.length > 0 && `ใบเสร็จ ${receipts.join(", ")}`]
            .filter(Boolean)
            .join(" · "),
        ],
        amount: -Number(amount),
      });
    }
  }
  const named = new Set<string>();
  const written = [...lines.values()].map(({ bikes, details, ...line }) => {
    const first = bikes.filter((bike) => !named.has(bike));
    first.forEach((bike) => named.add(bike));
    return { ...line, details: [...first, ...details] };
  });
  return [...written, ...taken];
}

/** What the receipt says is still to come: owed by the payer, or by the finance company. */
export function remainderOf(receipt: FullReceipt): { label: string; amount: number } | null {
  const payments = receipt.items.map((i) => i.payment);
  if (receipt.balanceAfter !== null) {
    return { label: payments.some((p) => p.wholesaleBill) ? "คงค้างตามบิล" : "คงเหลือตามสัญญา", amount: Number(receipt.balanceAfter) };
  }
  const down = payments.find((p) => effectivePurpose(p, p.sale) === "down_payment")?.sale;
  if (!down || Number(down.financeAmount) <= 0) return null;
  return {
    label: down.paymentMethod === "finance_company" ? `ส่วนที่เหลือรับจาก ${down.financeCompanyName ?? "บริษัทไฟแนนซ์"}` : "ยอดผ่อนกับร้าน",
    amount: Number(down.financeAmount),
  };
}

const describe = (r: FullReceipt) => ({
  id: r.id,
  receipt_number: r.receiptNumber,
  received_on: r.receivedOn.toISOString().slice(0, 10),
  issued_at: r.issuedAt,
  issued_by: r.issuedBy,
  customer: { id: r.customer.id, name: r.customer.name, phone: r.customer.phone },
  total_amount: Number(r.totalAmount),
  lines: linesOf(r),
  voided_at: r.voidedAt,
  void_reason: r.voidReason,
  voided_by: r.voidedBy,
  /** All of its money approved */
  approved: r.items.every((i) => i.payment.verified),
});

export async function loadReceipt(id: string): Promise<FullReceipt> {
  const receipt = await prisma.receipt.findUnique({ where: { id }, include: receiptInclude });
  if (!receipt) throw httpError(404, "ไม่พบใบเสร็จ");
  return receipt;
}

export const getReceipt = async (id: string) => ({ data: describe(await loadReceipt(id)) });

export async function listReceipts(
  filter: { q?: string; state: "valid" | "void" | "all"; customer_id?: string; date?: string },
  { page, limit, skip }: Paging
) {
  const where: Prisma.ReceiptWhereInput = {
    customerId: filter.customer_id,
    ...(filter.state !== "all" && { voidedAt: filter.state === "valid" ? null : { not: null } }),
    ...(filter.date && { receivedOn: new Date(filter.date) }),
    ...(filter.q && {
      OR: [
        { receiptNumber: { contains: filter.q } },
        { customer: { name: { contains: filter.q } } },
        { customer: { phone: { contains: filter.q } } },
      ],
    }),
  };
  const [rows, total] = await Promise.all([
    prisma.receipt.findMany({
      where,
      skip,
      take: limit,
      include: receiptInclude,
      orderBy: [{ issuedAt: "desc" }, { receiptNumber: "desc" }],
    }),
    prisma.receipt.count({ where }),
  ]);
  return { data: rows.map(describe), total, page };
}
