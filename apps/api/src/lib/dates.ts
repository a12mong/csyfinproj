import { z } from "zod";
import { todayInBangkok } from "../modules/contracts/installment-schedule.js";
import { gregorianDate } from "../modules/grn/document-math.js";

// Date columns (@db.Date) hold a calendar day as UTC midnight. "Today" is the
// day in Thailand, whatever zone the server runs in.

export { todayInBangkok };

const BANGKOK_OFFSET_MS = 7 * 3_600_000;
const DAY_MS = 86_400_000;

/** The current moment shifted so that its UTC fields read as the clock in Thailand. */
export function bangkokNow(now: Date = new Date()): Date {
  return new Date(now.getTime() + BANGKOK_OFFSET_MS);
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

/** Past its due date. Due today is not overdue. */
export function isOverdue(dueDate: Date, today: Date = todayInBangkok()): boolean {
  return dueDate.getTime() < today.getTime();
}

// ─── Display ──────────────────────────────────────────────────────────────────

/** 20 กรกฎาคม 2569 */
export function formatThaiDate(d: Date | string | null | undefined): string {
  if (!d) return "-";
  return new Date(d).toLocaleDateString("th-TH", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/** 20 กรกฎาคม 2569 14:30 น. */
export function formatThaiDateTime(d: Date | string | null | undefined): string {
  if (!d) return "-";
  const time = new Date(d).toLocaleTimeString("th-TH", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return `${formatThaiDate(d)} ${time} น.`;
}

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
