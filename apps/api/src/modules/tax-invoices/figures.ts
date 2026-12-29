import type { Prisma } from "@prisma/client";
import { satang } from "../../lib/money.js";

// What a tax invoice is for. Its own row holds the amounts it was made out for, and
// each adjustment those before and after it. So the last adjustment says what counts.

/** The three figures of an invoice, in baht */
export interface Figures {
  /** Before VAT */
  amount: number;
  vat: number;
  total: number;
}

export const figures = (amount: unknown, vat: unknown): Figures => ({
  amount: satang(amount) / 100,
  vat: satang(vat) / 100,
  total: (satang(amount) + satang(vat)) / 100,
});

/** What `after` has more than `before`; below zero where it has less */
export const difference = (before: Figures, after: Figures): Figures =>
  figures((satang(after.amount) - satang(before.amount)) / 100, (satang(after.vat) - satang(before.vat)) / 100);

export const sameFigures = (a: Figures, b: Figures) => a.amount === b.amount && a.vat === b.vat;

/** Newest first. Within one moment the number decides: they are given out in order */
export const NEWEST_FIRST = [
  { createdAt: "desc" },
  { adjustmentNumber: "desc" },
] satisfies Prisma.TaxInvoiceAdjustmentOrderByWithRelationInput[];

/** Include this with a tax invoice to know what it is for today. */
export const ADJUSTMENTS = {
  adjustments: { orderBy: NEWEST_FIRST, take: 1, select: { amountAfter: true, vatAfter: true, adjustmentNumber: true } },
} satisfies Prisma.TaxInvoiceInclude;

interface Issued {
  amount: unknown;
  vatAmount: unknown;
}
interface Adjusted extends Issued {
  adjustments: Array<{ amountAfter: unknown; vatAfter: unknown }>;
}

/** What it was first made out for */
export const issuedFigures = (invoice: Issued): Figures => figures(invoice.amount, invoice.vatAmount);

/** What it is for today */
export function currentFigures(invoice: Adjusted): Figures {
  const [last] = invoice.adjustments;
  return last ? figures(last.amountAfter, last.vatAfter) : issuedFigures(invoice);
}

/** An invoice as other screens read it, with today's amounts in place of the first ones. */
export function withCurrentAmounts<T extends Adjusted>({ adjustments, ...invoice }: T) {
  const { amount, vat, total } = currentFigures({ ...invoice, adjustments });
  return { ...invoice, amount, vatAmount: vat, totalAmount: total, adjusted: adjustments.length > 0 };
}

/** Where an invoice is only named or printed. Its row's amounts are left out: they may not be today's. */
export const INVOICE_NUMBERS = { select: { id: true, invoiceNumber: true } } as const;
