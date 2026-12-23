import { describe, expect, it } from "vitest";
import {
  applyFeeCredit,
  computeLateFee,
  describeLateFee,
  type FeeInstallment,
  type LateFeeTerms,
} from "../../src/modules/late-fees/late-fee";

const d = (s: string) => new Date(s);
const terms = (over: Partial<LateFeeTerms> = {}): LateFeeTerms => ({
  type: "percent",
  value: 5,
  period: "year",
  graceDays: 0,
  capRate: null,
  roundDown: false,
  ...over,
});
const inst = (payments: Array<[string, number]> = [], amountPaid?: number): FeeInstallment => ({
  dueDate: d("2026-01-05"),
  amountDue: 2500,
  amountPaid: amountPaid ?? payments.reduce((s, [, a]) => s + a, 0),
  payments: payments.map(([day, amount]) => ({ paymentDate: d(day), amount })),
});

describe("computeLateFee", () => {
  it("charges nothing up to and on the due date", () => {
    expect(computeLateFee(inst(), terms(), d("2026-01-04")).fee).toBe(0);
    expect(computeLateFee(inst(), terms(), d("2026-01-05"))).toEqual({ daysLate: 0, fee: 0, capped: false });
    expect(computeLateFee(inst([["2026-01-05", 2500]]), terms(), d("2026-06-01")).fee).toBe(0);
  });

  it("works out each unit", () => {
    const asOf = d("2026-02-04"); // 30 days late
    const fee = (t: Partial<LateFeeTerms>) => computeLateFee(inst(), terms(t), asOf).fee;
    expect(fee({})).toBe(10.27); // 2500 × 5% × 30/365
    expect(fee({ value: 1, period: "month" })).toBe(24.66); // 2500 × 1% × 12 × 30/365
    expect(fee({ value: 0.1, period: "day" })).toBe(75);
    expect(fee({ value: 2, period: "once" })).toBe(50);
    expect(fee({ type: "fixed", value: 2.5, period: "day" })).toBe(75);
    expect(fee({ type: "fixed", value: 100, period: "once" })).toBe(100);
  });

  it("stops at the day the installment was paid", () => {
    const paid = inst([["2026-01-15", 2500]]);
    expect(computeLateFee(paid, terms({ type: "fixed", value: 2.5, period: "day" }), d("2026-12-31"))).toEqual({
      daysLate: 10,
      fee: 25,
      capped: false,
    });
  });

  it("charges a percentage only on what is still overdue", () => {
    // 2500 for 10 days, then 1000 for 20
    const partly = inst([["2026-01-15", 1500]]);
    expect(computeLateFee(partly, terms({ value: 0.1, period: "day" }), d("2026-02-04")).fee).toBe(45);
    // Part paid in advance never counts as overdue
    const advance = inst([["2025-12-20", 1500]]);
    expect(computeLateFee(advance, terms({ value: 0.1, period: "day" }), d("2026-01-15")).fee).toBe(10);
  });

  it("is free within the grace days, and counts from the due date after them", () => {
    const t = terms({ type: "fixed", value: 2.5, period: "day", graceDays: 9 });
    expect(computeLateFee(inst(), t, d("2026-01-14")).fee).toBe(0);
    expect(computeLateFee(inst(), t, d("2026-01-15")).fee).toBe(25);
    expect(computeLateFee(inst([["2026-01-14", 2500]]), t, d("2026-06-01")).fee).toBe(0);
    const once = terms({ value: 2, period: "once", graceDays: 9 });
    expect(computeLateFee(inst([["2026-01-10", 1500]]), once, d("2026-01-20")).fee).toBe(20);
  });

  it("keeps the fee under the ceiling and says so", () => {
    const t = terms({ type: "fixed", value: 2.5, period: "day", capRate: 5 });
    expect(computeLateFee(inst(), t, d("2026-02-04"))).toEqual({ daysLate: 30, fee: 10.27, capped: true });
    expect(computeLateFee(inst(), terms({ capRate: 5 }), d("2026-02-04")).capped).toBe(false);
  });

  it("drops satang when asked, without losing a baht to float noise", () => {
    expect(computeLateFee(inst(), terms({ roundDown: true }), d("2026-02-04")).fee).toBe(10);
    const t = terms({ value: 0.1, period: "day", roundDown: true });
    for (let days = 1; days <= 400; days++) {
      const asOf = new Date(d("2026-01-05").getTime() + days * 86_400_000);
      expect(computeLateFee(inst(), t, asOf).fee).toBe(Math.floor((days * 25) / 10));
    }
  });

  it("treats money without a dated payment as paid in time", () => {
    expect(computeLateFee(inst([], 2500), terms(), d("2026-06-01")).fee).toBe(0);
  });
});

describe("applyFeeCredit", () => {
  const line = (fee: number, paid = 0, waived = 0) => ({
    fee,
    paid,
    waived,
    outstanding: Math.max(0, fee - paid - waived),
  });
  const credit = (...args: Parameters<typeof applyFeeCredit>) => {
    const { lines, overpaid } = applyFeeCredit(...args);
    return { lines: lines.map((l) => [l.credit_applied, l.outstanding]), overpaid };
  };

  it("changes nothing when no fee is in excess", () => {
    expect(credit([line(100, 40), line(50, 0, 50)])).toEqual({ lines: [[0, 60], [0, 0]], overpaid: 0 });
    expect(credit([])).toEqual({ lines: [], overpaid: 0 });
  });

  it("covers the oldest open fee first and reports what is left", () => {
    expect(credit([line(100, 160), line(50), line(30)])).toEqual({ lines: [[0, 0], [50, 0], [10, 20]], overpaid: 0 });
    expect(credit([line(30), line(0, 50.1)])).toEqual({ lines: [[30, 0], [0, 0]], overpaid: 20.1 });
  });

  it("counts only money, not waivers", () => {
    expect(credit([line(0, 0, 50), line(80)])).toEqual({ lines: [[0, 0], [0, 80]], overpaid: 0 });
    expect(credit([line(60, 30, 50), line(80)])).toEqual({ lines: [[0, 0], [20, 60]], overpaid: 0 });
  });

  it("judges the excess by today's fee when looking at an earlier day", () => {
    expect(credit([line(100, 150), line(50)], [line(150, 150), line(90)])).toEqual({ lines: [[0, 0], [0, 50]], overpaid: 0 });
  });
});

describe("describeLateFee", () => {
  it("says what is charged, the grace days and the ceiling", () => {
    expect(describeLateFee(terms({ graceDays: 7 }))).toBe(
      "ร้อยละ 5 ต่อปีของค่างวดที่ค้างชำระ เมื่อชำระช้าเกิน 7 วัน โดยนับจากวันครบกำหนด"
    );
    expect(describeLateFee(terms({ type: "fixed", value: 2.5, period: "day", capRate: 5 }))).toBe(
      "2.5 บาทต่อวันต่องวด แต่ไม่เกินร้อยละ 5 ต่อปีของค่างวดที่ค้างชำระ"
    );
  });
});
