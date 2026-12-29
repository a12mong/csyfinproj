import { z } from "zod";
import { gregorianDate } from "./document-math.js";

// Date columns (@db.Date) hold a calendar day as UTC midnight. "Today" is the
// day in Thailand, whatever zone the server runs in.

const BANGKOK_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/** The current moment shifted so that its UTC fields read as the clock in Thailand. */
export function bangkokNow(now: Date = new Date()): Date {
  return new Date(now.getTime() + BANGKOK_OFFSET_MS);
}

/** Today's date in Thailand as a UTC-midnight, date-only value (the server runs in UTC). */
export function todayInBangkok(now: Date = new Date()): Date {
  const local = bangkokNow(now);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
}

export interface DateRange {
  /** First day, inclusive: use with `gte` */
  start: Date;
  /** Day after the last one, exclusive: use with `lt` */
  end: Date;
}

/** One day as bounds for a date column. `day` is a date-only value; default today in Thailand. */
export function bangkokDayRange(day: Date = todayInBangkok()): DateRange {
  const start = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate()));
  return { start, end: new Date(start.getTime() + DAY_MS) };
}

/** One calendar month (1-12) as bounds for a date column. */
export function bangkokMonthRange(year: number, month: number): DateRange {
  return { start: new Date(Date.UTC(year, month - 1, 1)), end: new Date(Date.UTC(year, month, 1)) };
}

/** The day in Thailand at that moment, as a date-only value. */
export const dayOf = (moment: Date): Date => bangkokDayRange(bangkokNow(moment)).start;

/** The moment a date-only day starts in Thailand: 17:00 UTC of the day before. */
export const startOf = (day: Date): Date => new Date(`${day.toISOString().slice(0, 10)}T00:00:00+07:00`);

/** Date-only bounds as moments, for a column that holds a time. */
export const asMoments = ({ start, end }: DateRange) => ({ gte: startOf(start), lt: startOf(end) });

/** Past its due date. Due today is not overdue. */
export function isOverdue(dueDate: Date, today: Date = todayInBangkok()): boolean {
  return dueDate.getTime() < today.getTime();
}

// ─── Display ──────────────────────────────────────────────────────────────────

// Every date people see is day/month/year. On screens, in messages and in LINE
// notifications the year is CE (ค.ศ.), as in the web app's lib/format.ts. Papers
// and reports take the year chosen in the settings: see getPaperDates.

const THAI_MONTHS = [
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

type Day = Date | string | null | undefined;

/** Year, month and day in Thailand, as text with its zeros */
const thaiDay = (d: Date | string) => bangkokNow(new Date(d)).toISOString().split(/\D/) as [string, string, string];

/** Ways to write the day in Thailand of a date-only value or a moment. Without a time: papers carry none. */
function dateWriter(yearsAhead: number) {
  const yearOf = (ce: string) => Number(ce) + yearsAhead;

  /** 20/07/2026 */
  const date = (d: Day): string => {
    if (!d) return "-";
    const [year, month, day] = thaiDay(d);
    return `${day}/${month}/${yearOf(year)}`;
  };
  return {
    date,
    /** กรกฎาคม 2026: a month has no day to write, so it goes by its name */
    month(d: Date | string): string {
      const [year, month] = thaiDay(d);
      return `${THAI_MONTHS[Number(month) - 1]} ${yearOf(year)}`;
    },
  };
}
export type DateWriter = ReturnType<typeof dateWriter>;

/** 20/07/2026 */
export const CE_DATES = dateWriter(0);
/** 20/07/2569 */
export const BUDDHIST_DATES = dateWriter(543);

/** For everything but papers and reports: 20/07/2026 */
export const formatThaiDate = CE_DATES.date;

// ─── Input ────────────────────────────────────────────────────────────────────

export interface BusinessDateOptions {
  minYear?: number;
  /** Days after today that are still accepted; 0 = not in the future */
  maxFutureDays?: number;
  /** Days before today that are still accepted; left out = only minYear counts */
  maxPastDays?: number;
}

const INVALID_DATE = "วันที่ไม่ถูกต้อง";

/**
 * A date typed by staff, YYYY-MM-DD. A Buddhist-era year is converted. The
 * parsed value is again a YYYY-MM-DD string, in the Gregorian calendar.
 */
export function businessDate({ minYear = 2000, maxFutureDays = 0, maxPastDays }: BusinessDateOptions = {}) {
  return z
    .string({ required_error: INVALID_DATE, invalid_type_error: INVALID_DATE })
    .transform((value, ctx) => {
      const fail = (message: string) => {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message });
        return z.NEVER;
      };
      const typed = value.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(typed)) return fail(INVALID_DATE);
      const iso = gregorianDate(typed);
      const date = new Date(`${iso}T00:00:00.000Z`);
      // 2026-02-30 would roll over to March
      if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso) return fail(INVALID_DATE);

      const daysAhead = (date.getTime() - todayInBangkok().getTime()) / DAY_MS;
      if (daysAhead > maxFutureDays) {
        return fail(maxFutureDays === 0 ? "วันที่ต้องไม่เกินวันนี้" : `วันที่ล่วงหน้าได้ไม่เกิน ${maxFutureDays} วัน`);
      }
      if (date.getUTCFullYear() < minYear || (maxPastDays !== undefined && -daysAhead > maxPastDays)) {
        return fail("วันที่ย้อนหลังเกินกำหนด");
      }
      return iso;
    });
}
