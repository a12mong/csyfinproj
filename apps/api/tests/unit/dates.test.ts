import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BUDDHIST_DATES,
  CE_DATES,
  bangkokDayRange,
  bangkokMonthRange,
  bangkokNow,
  businessDate,
  formatThaiDate,
  isOverdue,
} from "../../src/lib/dates";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const message = (result: { success: boolean; error?: { issues: Array<{ message: string }> } }) =>
  result.error?.issues[0]?.message;

describe("dates", () => {
  // 00:30 on 24 Dec in Thailand, still 23 Dec in UTC
  beforeEach(() => void vi.useFakeTimers().setSystemTime(new Date("2026-12-23T17:30:00Z")));
  afterEach(() => void vi.useRealTimers());

  it("uses the day in Thailand", () => {
    expect(bangkokNow().toISOString()).toBe("2026-12-24T00:30:00.000Z");
    expect(bangkokDayRange()).toEqual({ start: day("2026-12-24"), end: day("2026-12-25") });
    expect(bangkokDayRange(day("2026-12-31"))).toEqual({ start: day("2026-12-31"), end: day("2027-01-01") });
    expect(bangkokMonthRange(2026, 12)).toEqual({ start: day("2026-12-01"), end: day("2027-01-01") });
  });

  it("does not call an installment due today overdue", () => {
    expect(isOverdue(day("2026-12-23"))).toBe(true);
    expect(isOverdue(day("2026-12-24"))).toBe(false);
    expect(isOverdue(day("2026-12-25"))).toBe(false);
  });

  it("writes day/month/year with the CE year, by the clock in Thailand", () => {
    expect(formatThaiDate(day("2026-12-24"))).toBe("24/12/2026");
    expect(formatThaiDate("2026-01-05")).toBe("05/01/2026");
    expect(formatThaiDate("2026-12-31T17:00:00.000Z")).toBe("01/01/2027");
    expect(CE_DATES.dateTime(new Date("2026-12-23T17:30:00Z"))).toBe("24/12/2026 00:30 น.");
    expect([formatThaiDate(null), CE_DATES.dateTime(undefined)]).toEqual(["-", "-"]);
    expect(CE_DATES.month(day("2026-12-01"))).toBe("ธันวาคม 2026");
  });

  it("writes the same with the พ.ศ. year for papers of a shop that wants it", () => {
    expect(BUDDHIST_DATES.date("2026-12-31T17:00:00.000Z")).toBe("01/01/2570");
    expect(BUDDHIST_DATES.date(day("2024-02-29"))).toBe("29/02/2567");
    expect(BUDDHIST_DATES.dateTime(new Date("2026-12-23T17:30:00Z"))).toBe("24/12/2569 00:30 น.");
    expect(BUDDHIST_DATES.month(day("2026-12-01"))).toBe("ธันวาคม 2569");
    expect(BUDDHIST_DATES.date(null)).toBe("-");
  });

  it("accepts Gregorian and Buddhist-era dates up to today", () => {
    const schema = businessDate();
    expect(schema.parse("2026-12-24")).toBe("2026-12-24");
    expect(schema.parse("2569-12-24")).toBe("2026-12-24");
    expect(schema.parse("2567-02-29")).toBe("2024-02-29");
    expect(message(schema.safeParse("2026-12-25"))).toBe("วันที่ต้องไม่เกินวันนี้");
  });

  it("refuses dates that do not exist", () => {
    for (const bad of ["2026-02-30", "2026-13-45", "24/12/2569", "", undefined, 20261224]) {
      expect(message(businessDate().safeParse(bad))).toBe("วันที่ไม่ถูกต้อง");
    }
  });

  it("keeps to the given range", () => {
    const schema = businessDate({ maxFutureDays: 366, maxPastDays: 365 });
    expect(schema.safeParse("2027-12-25").success).toBe(true);
    expect(message(schema.safeParse("2027-12-26"))).toBe("วันที่ล่วงหน้าได้ไม่เกิน 366 วัน");
    expect(schema.safeParse("2025-12-24").success).toBe(true);
    expect(message(schema.safeParse("2025-12-23"))).toBe("วันที่ย้อนหลังเกินกำหนด");
    expect(message(businessDate().safeParse("1999-12-31"))).toBe("วันที่ย้อนหลังเกินกำหนด");
  });
});
