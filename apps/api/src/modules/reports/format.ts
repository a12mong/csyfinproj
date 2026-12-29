import { bangkokMonthRange, type DateRange, type DateWriter } from "../../lib/dates.js";
import type { Period } from "./report.js";

export { asMoments, dayOf, startOf } from "../../lib/dates.js";

const DAY_MS = 86_400_000;

const wholeNumber = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const twoDecimals = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "-0" and "-0.00" are zeros too */
const withoutMinusZero = (figure: string) => (/^-[0.]+$/.test(figure) ? figure.slice(1) : figure);

export const count = (n: number): string => withoutMinusZero(wholeNumber.format(n));

/** 1,234.50; "-" for a figure nobody recorded */
export const money = (n: unknown): string =>
  n == null ? "-" : withoutMinusZero(twoDecimals.format(Number(n)));

// ─── Days ─────────────────────────────────────────────────────────────────────

export const dayBefore = (day: Date): Date => new Date(day.getTime() - DAY_MS);
export const dayAfter = (day: Date): Date => new Date(day.getTime() + DAY_MS);

export const monthOf = (day: Date): DateRange => bangkokMonthRange(day.getUTCFullYear(), day.getUTCMonth() + 1);

/** วันที่ 01/12/2026 ถึง 25/12/2026 */
export function periodText({ from, to }: Period, dates: DateWriter): string {
  return from.getTime() === to.getTime()
    ? `ประจำวันที่ ${dates.date(to)}`
    : `วันที่ ${dates.date(from)} ถึง ${dates.date(to)}`;
}
