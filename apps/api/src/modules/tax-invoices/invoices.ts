import type { Prisma } from "@prisma/client";
import { bikeNumberHas } from "../../lib/bike.js";
import { asMoments, bangkokDayRange, dayOf } from "../../lib/dates.js";
import { httpError, type Paging } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { ADJUSTMENT_ROW, addUp, describeAdjustment } from "./adjustments.js";
import { ADJUSTMENTS, currentFigures, difference, issuedFigures, NEWEST_FIRST } from "./figures.js";
import type { ListInput } from "./schemas.js";
import { describeSubject, realAmount, SUBJECT } from "./subject.js";

const isoDay = (moment: Date) => dayOf(moment).toISOString().slice(0, 10);

type Invoice = Prisma.TaxInvoiceGetPayload<{ include: typeof SUBJECT & typeof ADJUSTMENTS }>;

function describe(invoice: Invoice) {
  const [issued, current] = [issuedFigures(invoice), currentFigures(invoice)];
  const subject = describeSubject(invoice);
  const isAdjusted = invoice.adjustments.length > 0;
  return {
    id: invoice.id,
    invoice_number: invoice.invoiceNumber,
    date: isoDay(invoice.issuedAt),
    type: invoice.type,
    ...subject,
    /** What it was made out for, what it is for today, and what lies between */
    issued,
    current,
    difference: difference(issued, current),
    adjusted: isAdjusted,
    /** Adjusted to something else than what was really sold or received */
    differs: isAdjusted && subject.real_amount !== null && current.total !== subject.real_amount,
  };
}

const matching = (q: string): Prisma.TaxInvoiceWhereInput => ({
  OR: [
    { invoiceNumber: { contains: q } },
    { customer: { name: { contains: q } } },
    { sale: { motorcycle: bikeNumberHas(q) } },
    { promotionFee: { OR: [{ feeNumber: { contains: q } }, { description: { contains: q } }] } },
    { wholesaleBill: { OR: [{ billNumber: { contains: q } }, { sales: { some: { motorcycle: bikeNumberHas(q) } } }] } },
    { payment: { contract: { contractNumber: { contains: q } } } },
    { payment: { contract: { contractSales: { some: { sale: { motorcycle: bikeNumberHas(q) } } } } } },
    { payment: { receiptItems: { some: { activePaymentId: { not: null }, receipt: { receiptNumber: { contains: q } } } } } },
  ],
});

/** Adjusted invoices whose amount is not what was really sold or received. There are few adjusted ones, so all are looked at. */
async function differing(where: Prisma.TaxInvoiceWhereInput): Promise<string[]> {
  const adjusted = await prisma.taxInvoice.findMany({
    where: { ...where, adjustments: { some: {} } },
    include: { ...SUBJECT, ...ADJUSTMENTS },
  });
  return adjusted
    .filter((i) => {
      const real = realAmount(i);
      return real !== null && currentFigures(i).total !== real;
    })
    .map((i) => i.id);
}

/** The invoices of a day or a month, the newest first, with what each day and all of them come to. */
export async function listInvoices({ from, to, q, state }: ListInput, { page, limit, skip }: Paging) {
  const days: Prisma.TaxInvoiceWhereInput = { issuedAt: asMoments({ start: from, end: bangkokDayRange(to).end }) };
  const ofPeriod: Prisma.TaxInvoiceWhereInput = { ...days, ...(q && matching(q)) };
  const differ = await differing(ofPeriod);
  const where: Prisma.TaxInvoiceWhereInput = {
    ...ofPeriod,
    ...(state === "adjusted" && { adjustments: { some: {} } }),
    ...(state === "differs" && { id: { in: differ } }),
  };

  // The totals need the figures of every invoice; the rest is read for the page alone
  const all = await prisma.taxInvoice.findMany({
    where,
    select: { id: true, issuedAt: true, amount: true, vatAmount: true, ...ADJUSTMENTS },
    orderBy: [{ issuedAt: "desc" }, { invoiceNumber: "desc" }],
  });
  const rows = await prisma.taxInvoice.findMany({
    where: { id: { in: all.slice(skip, skip + limit).map((i) => i.id) } },
    include: { ...SUBJECT, ...ADJUSTMENTS },
    orderBy: [{ issuedAt: "desc" }, { invoiceNumber: "desc" }],
  });

  const totalsOf = (invoices: typeof all) => {
    const [issued, current] = [addUp(invoices.map(issuedFigures)), addUp(invoices.map(currentFigures))];
    return {
      count: invoices.length,
      adjusted: invoices.filter((i) => i.adjustments.length > 0).length,
      issued,
      current,
      difference: difference(issued, current),
    };
  };
  const byDay = new Map<string, typeof all>();
  for (const invoice of all) {
    const day = isoDay(invoice.issuedAt);
    byDay.set(day, [...(byDay.get(day) ?? []), invoice]);
  }
  return {
    data: rows.map(describe),
    total: all.length,
    page,
    /** Of everything found, not of this page only */
    summary: { ...totalsOf(all), differing: differ.length },
    days: [...byDay].map(([date, invoices]) => ({ date, ...totalsOf(invoices) })),
  };
}

export async function getInvoice(id: string) {
  const invoice = await prisma.taxInvoice.findUnique({ where: { id }, include: { ...SUBJECT, ...ADJUSTMENTS } });
  if (!invoice) throw httpError(404, "ไม่พบใบกำกับภาษี");
  const history = await prisma.taxInvoiceAdjustment.findMany({
    where: { taxInvoiceId: id },
    include: ADJUSTMENT_ROW,
    orderBy: NEWEST_FIRST,
  });
  // On a wholesale invoice every adjustment holds the price of every motorcycle
  const priceNow = new Map(history[0]?.lines.map((l) => [l.saleId, Number(l.totalAfter)]));
  const { bikes, ...rest } = describe(invoice);
  return {
    data: {
      ...rest,
      bikes: bikes.map((b) => ({ ...b, invoiced: invoice.wholesaleBill ? (priceNow.get(b.sale_id) ?? b.price) : null })),
      history: history.map(describeAdjustment),
    },
  };
}
