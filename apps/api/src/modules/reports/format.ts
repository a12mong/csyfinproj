import { bangkokDayRange, bangkokMonthRange, bangkokNow, type DateRange } from "../../lib/dates.js";
import type { Period } from "./report.js";

const DAY_MS = 86_400_000;
const MONTHS = [
  "มกราคม",
  "กุมภาพันธ์",
  "มีนาคม",
  "เมษายน",
  "พฤษภาคม",
  "มิถุนายน",
  "กรกฎาคม",
  "สิงหาคม",
  "กันยายน",
  "ตุลาคม",
  "พฤศจิกายน",
  "ธันวาคม",
];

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

const yearOf = (day: Date, buddhist: boolean) => day.getUTCFullYear() + (buddhist ? 543 : 0);

/** 25/12/2569 */
export function shortDate(day: Date | null | undefined, buddhist: boolean): string {
  if (!day) return "-";
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(day.getUTCDate())}/${two(day.getUTCMonth() + 1)}/${yearOf(day, buddhist)}`;
}

/** 25 ธันวาคม 2569 */
export const longDate = (day: Date, buddhist: boolean): string =>
  `${day.getUTCDate()} ${MONTHS[day.getUTCMonth()]} ${yearOf(day, buddhist)}`;

/** ธันวาคม 2569 */
export const monthName = (day: Date, buddhist: boolean): string =>
  `${MONTHS[day.getUTCMonth()]} ${yearOf(day, buddhist)}`;

export function periodText({ from, to }: Period, buddhist: boolean): string {
  return from.getTime() === to.getTime()
    ? `ประจำวันที่ ${longDate(to, buddhist)}`
    : `วันที่ ${longDate(from, buddhist)} ถึง ${longDate(to, buddhist)}`;
}
