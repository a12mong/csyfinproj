import type { Prisma } from "@prisma/client";
import { BIKE_FIELDS, bikeAnswer, bikeNumberHas } from "../../lib/bike.js";
import { asMoments, bangkokDayRange, dayOf, type DateRange } from "../../lib/dates.js";
import type { Paging } from "../../lib/http-error.js";
import { satang, sumOf } from "../../lib/money.js";
import { prisma } from "../../lib/prisma.js";
import { ADJUSTMENTS, currentFigures, difference, figures, NEWEST_FIRST, type Figures } from "./figures.js";
import type { AdjustmentListInput } from "./schemas.js";
import { realAmount, SUBJECT } from "./subject.js";

// The record of what was changed: a row for each time, with who, when, why and how much.

const person = { select: { id: true, name: true } } as const;
const other = { select: { id: true, adjustmentNumber: true } } as const;

export const ADJUSTMENT_ROW = {
  category: person,
  createdBy: person,
  reverses: other,
  reversedBy: other,
  lines: { select: { saleId: true, totalBefore: true, totalAfter: true, sale: { select: { motorcycle: { select: { ...BIKE_FIELDS, id: true } } } } } },
} satisfies Prisma.TaxInvoiceAdjustmentInclude;
type AdjustmentRow = Prisma.TaxInvoiceAdjustmentGetPayload<{ include: typeof ADJUSTMENT_ROW }>;

const beforeOf = (a: { amountBefore: unknown; vatBefore: unknown }) => figures(a.amountBefore, a.vatBefore);
const afterOf = (a: { amountAfter: unknown; vatAfter: unknown }) => figures(a.amountAfter, a.vatAfter);
export const changeOf = (a: Parameters<typeof beforeOf>[0] & Parameters<typeof afterOf>[0]): Figures =>
  difference(beforeOf(a), afterOf(a));

const reference = (a: { id: string; adjustmentNumber: string } | null) => a && { id: a.id, adjustment_number: a.adjustmentNumber };

/** As an answer of the API */
export const describeAdjustment = (a: AdjustmentRow) => ({
  id: a.id,
  adjustment_number: a.adjustmentNumber,
  created_at: a.createdAt,
  created_by: a.createdBy,
  category: a.category,
  reason: a.reason,
  before: beforeOf(a),
  after: afterOf(a),
  difference: changeOf(a),
  /** Wholesale: the motorcycles whose price changed */
  lines: a.lines
    .filter((l) => satang(l.totalBefore) !== satang(l.totalAfter))
    .map((l) => ({
      sale_id: l.saleId,
      motorcycle: bikeAnswer(l.sale.motorcycle),
      before: Number(l.totalBefore),
      after: Number(l.totalAfter),
    })),
  reverses: reference(a.reverses),
  reversed_by: reference(a.reversedBy),
});

export const addUp = (parts: Figures[]): Figures => figures(sumOf(parts, (p) => p.amount), sumOf(parts, (p) => p.vat));

/** Every adjustment made on the chosen days, the newest first, and what each category comes to. */
export async function listAdjustments({ from, to, q, category_id }: AdjustmentListInput, { page, limit, skip }: Paging) {
  const where: Prisma.TaxInvoiceAdjustmentWhereInput = {
    createdAt: asMoments({ start: from, end: bangkokDayRange(to).end }),
    ...(q && {
      OR: [
        { adjustmentNumber: { contains: q } },
        { reason: { contains: q } },
        { createdBy: { name: { contains: q } } },
        { taxInvoice: { invoiceNumber: { contains: q } } },
        { taxInvoice: { customer: { name: { contains: q } } } },
        { taxInvoice: { sale: { motorcycle: bikeNumberHas(q) } } },
        { lines: { some: { sale: { motorcycle: bikeNumberHas(q) } } } },
      ],
    }),
  };
  const ofCategory = { ...where, ...(category_id && { categoryId: category_id }) };
  const [rows, total, all] = await Promise.all([
    prisma.taxInvoiceAdjustment.findMany({
      where: ofCategory,
      include: { ...ADJUSTMENT_ROW, taxInvoice: { select: { id: true, invoiceNumber: true, issuedAt: true, customer: person } } },
      orderBy: NEWEST_FIRST,
      skip,
      take: limit,
    }),
    prisma.taxInvoiceAdjustment.count({ where: ofCategory }),
    prisma.taxInvoiceAdjustment.findMany({
      where,
      select: { category: person, amountBefore: true, vatBefore: true, amountAfter: true, vatAfter: true },
    }),
  ]);

  const categories = new Map<string, { category: { id: string; name: string }; changes: Figures[] }>();
  for (const a of all) {
    const entry = categories.get(a.category.id) ?? { category: a.category, changes: [] };
    entry.changes.push(changeOf(a));
    categories.set(a.category.id, entry);
  }
  return {
    data: rows.map(({ taxInvoice, ...a }) => ({
      ...describeAdjustment(a),
      invoice: {
        id: taxInvoice.id,
        invoice_number: taxInvoice.invoiceNumber,
        date: dayOf(taxInvoice.issuedAt).toISOString().slice(0, 10),
        customer: taxInvoice.customer,
      },
    })),
    total,
    page,
    /** Of all categories, whichever one is chosen */
    by_category: [...categories.values()]
      .map(({ category, changes }) => ({ category, count: changes.length, difference: addUp(changes) }))
      .sort((a, b) => a.category.name.localeCompare(b.category.name, "th")),
  };
}

export interface AdjustmentOfMonth {
  number: string;
  madeAt: Date;
  invoiceNumber: string;
  issuedAt: Date;
  customer: string;
  category: { id: string; name: string };
  before: Figures;
  after: Figures;
  difference: Figures;
  /** What the shop really sold or received, and whether the invoice now says something else */
  real: number | null;
  differs: boolean;
  reason: string;
  by: string;
}

/** Adjustments of the invoices dated in these days, whenever they were made: in order of category and time. */
export async function adjustmentsOf(days: DateRange): Promise<AdjustmentOfMonth[]> {
  const rows = await prisma.taxInvoiceAdjustment.findMany({
    where: { taxInvoice: { issuedAt: asMoments(days) } },
    include: { category: person, createdBy: person, taxInvoice: { include: { ...SUBJECT, ...ADJUSTMENTS } } },
    orderBy: [{ createdAt: "asc" }, { adjustmentNumber: "asc" }],
  });
  return rows
    .map(({ taxInvoice: invoice, ...a }): AdjustmentOfMonth => {
      const real = realAmount(invoice);
      return {
        number: a.adjustmentNumber,
        madeAt: a.createdAt,
        invoiceNumber: invoice.invoiceNumber,
        issuedAt: invoice.issuedAt,
        customer: invoice.customer.name,
        category: a.category,
        before: beforeOf(a),
        after: afterOf(a),
        difference: changeOf(a),
        real,
        differs: real !== null && currentFigures(invoice).total !== real,
        reason: a.reason,
        by: a.createdBy.name,
      };
    })
    .sort((a, b) => a.category.name.localeCompare(b.category.name, "th"));
}
