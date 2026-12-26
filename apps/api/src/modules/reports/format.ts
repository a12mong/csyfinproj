import { bangkokDayRange, bangkokMonthRange, bangkokNow, formatThaiDate, type DateRange } from "../../lib/dates.js";
import type { Period } from "./report.js";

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

/** The day in Thailand at that moment, as a date-only value. */
export const dayOf = (moment: Date): Date => bangkokDayRange(bangkokNow(moment)).start;

export const dayBefore = (day: Date): Date => new Date(day.getTime() - DAY_MS);
export const dayAfter = (day: Date): Date => new Date(day.getTime() + DAY_MS);

export const monthOf = (day: Date): DateRange => bangkokMonthRange(day.getUTCFullYear(), day.getUTCMonth() + 1);

/** Date-only bounds as moments, for a column that holds a time: a day in Thailand starts at 17:00 UTC. */
export const asMoments = ({ start, end }: DateRange) => ({
  gte: new Date(`${start.toISOString().slice(0, 10)}T00:00:00+07:00`),
  lt: new Date(`${end.toISOString().slice(0, 10)}T00:00:00+07:00`),
});

/** วันที่ 01/12/2026 ถึง 25/12/2026 */
export function periodText({ from, to }: Period): string {
  return from.getTime() === to.getTime()
    ? `ประจำวันที่ ${formatThaiDate(to)}`
    : `วันที่ ${formatThaiDate(from)} ถึง ${formatThaiDate(to)}`;
}
