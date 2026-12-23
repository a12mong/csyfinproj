/**
 * Money maths of a supplier invoice, done in satang (integers) so results match
 * the paper to the last satang. The web form shows the same totals while typing
 * (apps/web/src/lib/receiving.ts) — keep the two in step.
 *
 * The supplier rounds the discounted UNIT price to 2 decimals first and then
 * multiplies by the quantity; rounding the line total instead gives different
 * amounts.
 */

export const toSatang = (baht: number): number => Math.round(baht * 100);
export const toBaht = (satang: number): number => satang / 100;

/** Unit cost after discount, rounded to 2 decimals. */
export function discountedUnitCost(listPrice: number, discountPercent = 0): number {
  const basisPoints = Math.round(discountPercent * 100);
  return toBaht(Math.round((toSatang(listPrice) * (10_000 - basisPoints)) / 10_000));
}

export function lineAmount(unitCost: number, quantity: number): number {
  return toBaht(toSatang(unitCost) * quantity);
}

export interface DocumentTotals {
  subtotal: number;
  vatAmount: number;
  grandTotal: number;
}

/** Totals of a document whose item prices are before VAT. */
export function documentTotals(
  items: Array<{ unitCost: number; quantity: number }>,
  vatRate: number
): DocumentTotals {
  const subtotal = items.reduce((sum, it) => sum + toSatang(it.unitCost) * it.quantity, 0);
  const vat = Math.round((subtotal * Math.round(vatRate * 100)) / 10_000);
  return { subtotal: toBaht(subtotal), vatAmount: toBaht(vat), grandTotal: toBaht(subtotal + vat) };
}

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
