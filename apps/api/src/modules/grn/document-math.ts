/**
 * Money maths of a supplier invoice, done in satang (integers) so results match
 * the paper to the last satang.
 *
 * This file exists twice, word for word: apps/api/src/modules/grn/document-math.ts
 * and apps/web/src/lib/document-math.ts, so the form shows what the API will
 * store. A unit test fails when they differ.
 */

export const toSatang = (baht: number): number => Math.round(baht * 100);
export const toBaht = (satang: number): number => satang / 100;
export const sameMoney = (a: number, b: number): boolean => toSatang(a) === toSatang(b);

/**
 * Unit price after discount, rounded to 2 decimals. The supplier rounds this
 * first and then multiplies by the quantity; rounding the line total instead
 * gives different amounts.
 */
export function discountedUnitCost(listPrice: number, discountPercent = 0): number {
  const basisPoints = Math.round(discountPercent * 100);
  return toBaht(Math.round((toSatang(listPrice) * (10_000 - basisPoints)) / 10_000));
}

// ─── VAT ──────────────────────────────────────────────────────────────────────

const rateOf = (vatRate: number) => Math.round(vatRate * 100);

/** VAT to add to an amount before VAT. */
export const vatOn = (beforeVat: number, vatRate: number): number =>
  toBaht(Math.round((toSatang(beforeVat) * rateOf(vatRate)) / 10_000));

/** VAT contained in an amount that includes it. */
export const vatWithin = (includingVat: number, vatRate: number): number =>
  toBaht(Math.round((toSatang(includingVat) * rateOf(vatRate)) / (10_000 + rateOf(vatRate))));

/** One price split into its three figures. */
export function splitVat(price: number, vatRate: number, includesVat: boolean, vat?: number | null) {
  const vatAmount = vat ?? (includesVat ? vatWithin(price, vatRate) : vatOn(price, vatRate));
  const difference = includesVat ? toSatang(price) - toSatang(vatAmount) : toSatang(price);
  return {
    beforeVat: toBaht(difference),
    vat: vatAmount,
    includingVat: toBaht(difference + toSatang(vatAmount)),
  };
}

// ─── Totals ───────────────────────────────────────────────────────────────────

export interface Totals {
  subtotal: number;
  vat: number;
  total: number;
}

/** Totals typed from the paper; leave out what was not typed. */
export type PaperTotals = Partial<Record<keyof Totals, number | null>>;

/** A larger gap than this between VAT on the paper and calculated VAT is not rounding. */
const VAT_ROUNDING_LIMIT = 1;

/** VAT typed by hand that is too far from the calculated one to be rounding. */
export const vatDiffers = (typed: number, calculated: number): boolean =>
  Math.abs(toSatang(typed) - toSatang(calculated)) > toSatang(VAT_ROUNDING_LIMIT);

/**
 * Totals to store. What is on the paper wins; what was not typed is worked out
 * from what was, so the three figures always add up. When only one side of the
 * VAT was typed and it is within rounding of the calculated figure, the goods
 * are right and the supplier rounded the VAT differently: the gap goes on the VAT.
 */
function settleTotals(calculated: Totals, paper: PaperTotals, vatRate: number, includesVat: boolean): Totals {
  const { subtotal, vat, total } = paper;
  const sum = (a: number, b: number) => toBaht(toSatang(a) + toSatang(b));
  const minus = (a: number, b: number) => toBaht(toSatang(a) - toSatang(b));
  const isRounding = (a: number, b: number, vatLeft: number) =>
    vatRate > 0 && vatLeft >= 0 && Math.abs(minus(a, b)) <= VAT_ROUNDING_LIMIT;

  if (subtotal != null && vat != null) return { subtotal, vat, total: total ?? sum(subtotal, vat) };
  if (subtotal != null && total != null) return { subtotal, vat: minus(total, subtotal), total };
  if (vat != null && total != null) return { subtotal: minus(total, vat), vat, total };
  if (vat != null) {
    return includesVat
      ? { subtotal: minus(calculated.total, vat), vat, total: calculated.total }
      : { subtotal: calculated.subtotal, vat, total: sum(calculated.subtotal, vat) };
  }
  if (subtotal != null) {
    const rest = minus(calculated.total, subtotal);
    if (includesVat && isRounding(subtotal, calculated.subtotal, rest)) {
      return { subtotal, vat: rest, total: calculated.total };
    }
    const added = sameMoney(subtotal, calculated.subtotal) ? calculated.vat : vatOn(subtotal, vatRate);
    return { subtotal, vat: added, total: sum(subtotal, added) };
  }
  if (total != null) {
    const rest = minus(total, calculated.subtotal);
    if (!includesVat && isRounding(total, calculated.total, rest)) {
      return { subtotal: calculated.subtotal, vat: rest, total };
    }
    const within = sameMoney(total, calculated.total) ? calculated.vat : vatWithin(total, vatRate);
    return { subtotal: minus(total, within), vat: within, total };
  }
  return calculated;
}

/** Divide the document's VAT over its lines so that the parts add up to it exactly. */
export function shareVat(vat: number, amounts: number[]): number[] {
  const weights = amounts.map(toSatang);
  const all = weights.reduce((a, b) => a + b, 0);
  if (all <= 0) return amounts.map(() => 0);
  const exact = weights.map((w) => (toSatang(vat) * w) / all);
  const shares = exact.map(Math.floor);
  let left = toSatang(vat) - shares.reduce((a, b) => a + b, 0);
  // The satang left over go to the lines that lost most by rounding down
  const order = exact
    .map((e, i) => ({ i, lost: e - Math.floor(e) }))
    .sort((a, b) => b.lost - a.lost || a.i - b.i);
  for (const { i } of order) {
    if (left <= 0) break;
    shares[i]!++;
    left--;
  }
  return shares.map(toBaht);
}

export interface PricedLine {
  /** Per unit */
  unitCost: number;
  unitVat: number;
  /** Whole line */
  amount: number;
  vat: number;
  total: number;
}

export interface PricedDocument {
  lines: PricedLine[];
  /** From the lines alone */
  calculated: Totals;
  /** To store: the paper's figures where typed */
  totals: Totals;
  /** The three figures typed from the paper don't add up */
  inconsistent: boolean;
  /** The goods, or the VAT by more than rounding, differ from the paper */
  differs: boolean;
}

export function priceDocument(input: {
  /** Unit prices after discount, as typed (with or without VAT) */
  lines: Array<{ price: number; quantity: number }>;
  vatRate: number;
  includesVat: boolean;
  paper?: PaperTotals;
}): PricedDocument {
  const { vatRate, includesVat, paper = {} } = input;
  const typed = input.lines.map((l) => toBaht(toSatang(l.price) * l.quantity));
  const goods = toBaht(typed.reduce((sum, a) => sum + toSatang(a), 0));
  const split = splitVat(goods, vatRate, includesVat);
  const calculated = { subtotal: split.beforeVat, vat: split.vat, total: split.includingVat };
  const totals = settleTotals(calculated, paper, vatRate, includesVat);

  const goodsDiffer = !(includesVat
    ? sameMoney(totals.total, calculated.total)
    : sameMoney(totals.subtotal, calculated.subtotal));
  // VAT on the paper for other goods than these lines is not theirs to carry
  const shares = shareVat(goodsDiffer ? calculated.vat : totals.vat, typed);
  const lines = input.lines.map((l, i) => {
    const vat = shares[i]!;
    const unitVat = l.quantity > 0 ? toBaht(Math.round(toSatang(vat) / l.quantity)) : 0;
    const line = splitVat(typed[i]!, vatRate, includesVat, vat);
    return {
      unitCost: splitVat(l.price, vatRate, includesVat, unitVat).beforeVat,
      unitVat,
      amount: line.beforeVat,
      vat,
      total: line.includingVat,
    };
  });

  return {
    lines,
    calculated,
    totals,
    inconsistent: toSatang(totals.subtotal) + toSatang(totals.vat) !== toSatang(totals.total),
    differs: goodsDiffer || vatDiffers(totals.vat, calculated.vat),
  };
}

// ─── Codes and dates ──────────────────────────────────────────────────────────

/** Part numbers are compared without case or spacing differences. */
export function normalizeCode(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, "");
}

/**
 * Thai documents print Buddhist-era years (2569). A date typed with one is
 * converted to the Gregorian year the database stores.
 */
export function gregorianDate(isoDate: string): string {
  const year = Number(isoDate.slice(0, 4));
  return year >= 2400 ? `${year - 543}${isoDate.slice(4)}` : isoDate;
}
