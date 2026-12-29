import { todayInBangkok } from "../../lib/dates.js";
import { nextInvoiceAdjustmentNumber } from "../../lib/doc-number.js";
import { httpError } from "../../lib/http-error.js";
import { FRESH_READS, lockInvoice, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { satang, sumOf } from "../../lib/money.js";
import { prisma } from "../../lib/prisma.js";
import { changeOf } from "./adjustments.js";
import { currentFigures, figures, NEWEST_FIRST, sameFigures, type Figures } from "./figures.js";
import type { AdjustInput } from "./schemas.js";
import { billedSales, priceOf } from "./subject.js";

// Changing what a tax invoice is for. The sale, the payment and the receipt stay as
// they are, and so does the invoice's own row: only a new adjustment is written.

interface Line {
  saleId: string;
  total: number;
}

/** The invoice as it stands, with its row locked: adjustments of one invoice go one after another. */
async function lockedInvoice(tx: Tx, id: string) {
  await lockInvoice(tx, id);
  const invoice = await tx.taxInvoice.findUniqueOrThrow({
    where: { id },
    include: {
      adjustments: { orderBy: NEWEST_FIRST, take: 1, include: { lines: true } },
      wholesaleBill: { select: { status: true, sales: { select: { id: true, status: true, totalPrice: true, discountAmount: true } } } },
    },
  });
  const [last] = invoice.adjustments;
  const { wholesaleBill: bill } = invoice;
  /** The price of each motorcycle on a wholesale invoice today */
  const lines: Line[] = !bill
    ? []
    : last
      ? last.lines.map((l) => ({ saleId: l.saleId, total: Number(l.totalAfter) }))
      : billedSales(bill).map((s) => ({ saleId: s.id, total: priceOf(s) }));
  return { id, current: currentFigures(invoice), lines };
}

async function write(
  tx: Tx,
  invoice: Awaited<ReturnType<typeof lockedInvoice>>,
  change: { after: Figures; lines: Line[]; categoryId: string; reason: string; reversesId?: string },
  userId: string
): Promise<void> {
  const { current, lines: before } = invoice;
  const { after, lines, categoryId, reason, reversesId } = change;
  const priceNow = new Map(before.map((l) => [l.saleId, l.total]));
  if (after.total <= 0) throw httpError(400, "ยอดใหม่ต้องมากกว่า 0");
  if (after.amount < 0 || after.vat < 0 || after.vat > after.amount) throw httpError(400, "ยอด VAT ไม่ถูกต้อง");
  if (sameFigures(current, after) && lines.every((l) => priceNow.get(l.saleId) === l.total)) {
    throw httpError(400, "ยอดใหม่เท่ากับยอดเดิม ไม่มีอะไรให้ปรับ");
  }
  await tx.taxInvoiceAdjustment.create({
    data: {
      adjustmentNumber: await nextInvoiceAdjustmentNumber(tx, todayInBangkok()),
      taxInvoiceId: invoice.id,
      categoryId,
      amountBefore: current.amount,
      vatBefore: current.vat,
      amountAfter: after.amount,
      vatAfter: after.vat,
      reason,
      reversesId: reversesId ?? null,
      createdByUserId: userId,
      lines: { create: lines.map((l) => ({ saleId: l.saleId, totalBefore: priceNow.get(l.saleId)!, totalAfter: l.total })) },
    },
  });
}

export async function adjustInvoice(id: string, input: AdjustInput, userId: string): Promise<void> {
  const adjust = async (tx: Tx) => {
    const invoice = await lockedInvoice(tx, id);
    if (!sameFigures(invoice.current, figures(input.seen.amount, input.seen.vat_amount))) {
      throw httpError(409, "มีคนปรับยอดใบนี้ไปแล้ว กรุณาดูยอดล่าสุดก่อนปรับอีกครั้ง");
    }
    const category = await tx.invoiceAdjustmentCategory.findUnique({ where: { id: input.category_id } });
    if (!category) throw httpError(404, "ไม่พบหมวด");
    if (!category.active) throw httpError(409, `ปิดใช้หมวด "${category.name}" แล้ว กรุณาเลือกหมวดอื่น`);

    const onBill = new Set(invoice.lines.map((l) => l.saleId));
    const lines = (input.lines ?? []).map((l) => ({ saleId: l.sale_id, total: l.total }));
    // The paper lists every motorcycle with its price, and they must add up to the total
    if (lines.length !== onBill.size || new Set(lines.map((l) => l.saleId)).size !== lines.length || lines.some((l) => !onBill.has(l.saleId))) {
      throw httpError(400, onBill.size > 0 ? "กรุณากรอกราคาของรถทุกคันในใบกำกับ" : "ใบนี้ไม่ใช่ใบกำกับขายส่ง กรุณากรอกยอดรวมของใบ");
    }
    const amount = input.amount ?? (satang(sumOf(lines, (l) => l.total)) - satang(input.vat_amount)) / 100;
    await write(tx, invoice, { after: figures(amount, input.vat_amount), lines, categoryId: category.id, reason: input.reason }, userId);
  };
  await retryOnDeadlock(() => prisma.$transaction(adjust, FRESH_READS));
}

/** Take one adjustment back, also one with others after it: what it added comes off again. */
export async function reverseAdjustment(invoiceId: string, id: string, reason: string, userId: string): Promise<void> {
  const found = await prisma.taxInvoiceAdjustment.count({ where: { id, taxInvoiceId: invoiceId } });
  if (found === 0) throw httpError(404, "ไม่พบรายการปรับยอด");

  const reverse = async (tx: Tx) => {
    const invoice = await lockedInvoice(tx, invoiceId);
    const adjustment = await tx.taxInvoiceAdjustment.findUniqueOrThrow({ where: { id }, include: { lines: true, reversedBy: true } });
    if (adjustment.reversedBy) throw httpError(409, `รายการนี้ยกเลิกไปแล้วด้วยรายการ ${adjustment.reversedBy.adjustmentNumber}`);
    if (adjustment.reversesId) throw httpError(409, "รายการนี้คือการยกเลิกอยู่แล้ว ถ้าต้องการยอดอื่นให้ปรับยอดใหม่");

    const change = changeOf(adjustment);
    const minus = (a: number, b: number) => (satang(a) - satang(b)) / 100;
    const added = new Map(adjustment.lines.map((l) => [l.saleId, minus(Number(l.totalAfter), Number(l.totalBefore))]));
    const lines = invoice.lines.map((l) => ({ saleId: l.saleId, total: minus(l.total, added.get(l.saleId) ?? 0) }));
    if (lines.some((l) => l.total <= 0)) throw httpError(409, "ยกเลิกรายการนี้ไม่ได้ เพราะราคารถบางคันจะติดลบ ให้ปรับยอดใหม่แทน");
    const after = figures(minus(invoice.current.amount, change.amount), minus(invoice.current.vat, change.vat));
    if (after.amount <= 0 || after.vat < 0) throw httpError(409, "ยกเลิกรายการนี้ไม่ได้ เพราะยอดจะติดลบ ให้ปรับยอดใหม่แทน");
    await write(tx, invoice, { after, lines, categoryId: adjustment.categoryId, reason, reversesId: id }, userId);
  };
  await retryOnDeadlock(() => prisma.$transaction(reverse, FRESH_READS));
}
