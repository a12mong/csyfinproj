import { describe, expect, it } from "vitest";
import {
  buildSchedule,
  checkScheduleEdit,
  dueDateFor,
  minimumMonthlyAmount,
  standardMonthlyAmount,
  type RoundingStep,
  type ScheduleTerms,
} from "../../src/modules/contracts/installment-schedule.js";
import { todayInBangkok } from "../../src/lib/dates.js";
import { scheduleLockReason } from "../../src/modules/contracts/schedule-edit.service.js";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const iso = (date: Date) => date.toISOString().slice(0, 10);
const cents = (n: number) => Math.round(n * 100);
const sum = (xs: number[]) => xs.reduce((a, b) => a + cents(b), 0) / 100;

// Figures from two of the shop's paper cards (money and dates only)
const CARD_1 = {
  terms: { method: "flat_monthly", principal: 47000, rate: 1.09, numInstallments: 36, roundTo: 10 } as ScheduleTerms,
  startDate: d("2026-04-16"),
  down: 30000,
  monthly: 1820,
  hirePurchasePrice: 95520,
};
const CARD_2 = {
  terms: { method: "flat_monthly", principal: 62000, rate: 1.25, numInstallments: 36, roundTo: 10 } as ScheduleTerms,
  startDate: d("2025-02-05"),
  down: 5000,
  monthly: 2500,
  hirePurchasePrice: 95000,
};

describe("flat_monthly matches the paper cards", () => {
  for (const [name, card] of Object.entries({ CARD_1, CARD_2 })) {
    it(`${name}: amount, price, dates and balance`, () => {
      const s = buildSchedule({ ...card.terms, startDate: card.startDate });
      expect(s.monthlyAmount).toBe(card.monthly);
      expect(s.rows).toHaveLength(36);
      expect(s.rows.every((r) => r.amountDue === card.monthly)).toBe(true);
      expect(card.down + s.totalAmount).toBe(card.hirePurchasePrice);
      s.rows.forEach((r, i) => {
        expect(r.dueDate.getUTCDate()).toBe(card.startDate.getUTCDate());
        expect(r.remainingBalance).toBe(card.hirePurchasePrice - card.down - card.monthly * (i + 1));
      });
      expect(sum(s.rows.map((r) => r.principalPortion))).toBe(card.terms.principal);
      expect(sum(s.rows.map((r) => r.interestPortion))).toBe(s.totalInterest);
    });
  }

  it("reads the same dates as the cards", () => {
    const one = buildSchedule({ ...CARD_1.terms, startDate: CARD_1.startDate }).rows;
    expect([iso(one[0]!.dueDate), iso(one[8]!.dueDate), iso(one[20]!.dueDate)]).toEqual([
      "2026-05-16", "2027-01-16", "2028-01-16",
    ]);
    const two = buildSchedule({ ...CARD_2.terms, startDate: CARD_2.startDate }).rows;
    expect([iso(two[0]!.dueDate), iso(two[20]!.dueDate)]).toEqual(["2025-03-05", "2026-11-05"]);
    // Card 2's handwritten balances after installments 1, 3 and 10
    expect([two[0]!, two[2]!, two[9]!].map((r) => r.remainingBalance)).toEqual([87500, 82500, 65000]);
  });

  it("rounds up to the chosen step", () => {
    const at = (roundTo: RoundingStep) => standardMonthlyAmount({ ...CARD_1.terms, roundTo });
    expect([at(0), at(1), at(5), at(10)]).toEqual([1817.86, 1818, 1820, 1820]);
    // An exact amount stays put
    expect(standardMonthlyAmount({ ...CARD_1.terms, principal: 36000, rate: 1, roundTo: 10 })).toBe(1360);
  });

  it("never charges interest on an interest-free contract", () => {
    const s = buildSchedule({ ...CARD_1.terms, rate: 0, startDate: CARD_1.startDate });
    expect(s.totalInterest).toBe(0);
    expect(s.totalAmount).toBe(47000);
    expect(s.rows[0]!.amountDue).toBe(1310);
    expect(s.rows[35]!.amountDue).toBe(47000 - 1310 * 35);
  });
});

describe("declining_balance is unchanged", () => {
  // The formula as it stood before the two methods were split out
  function legacy(principal: number, annualRate: number, n: number) {
    const round2 = (x: number) => Math.round(x * 100) / 100;
    const r = annualRate / 12 / 100;
    const factor = Math.pow(1 + r, n);
    const emi = annualRate === 0 ? round2(principal / n) : round2((principal * r * factor) / (factor - 1));
    let remaining = principal;
    return Array.from({ length: n }, (_, k) => {
      const interest = round2(remaining * r);
      const p = k === n - 1 ? round2(remaining) : round2(emi - interest);
      remaining = round2(remaining - p);
      return { amountDue: round2(p + interest), principal: p, interest, balance: remaining };
    });
  }

  it("gives the old schedule to the satang", () => {
    for (const principal of [47000, 62000, 80000, 151546.5, 33333.33]) {
      for (const rate of [0, 1.97, 2, 5.5, 15, 23]) {
        for (const n of [6, 12, 24, 36, 48]) {
          const rows = buildSchedule({
            method: "declining_balance", principal, rate, numInstallments: n, roundTo: 0, startDate: d("2026-01-31"),
          }).rows.map((r) => ({
            amountDue: r.amountDue, principal: r.principalPortion, interest: r.interestPortion, balance: r.remainingBalance,
          }));
          expect(rows).toEqual(legacy(principal, rate, n));
        }
      }
    }
  });

  it("can round the installment up and settles the rest in the last one", () => {
    const s = buildSchedule({
      method: "declining_balance", principal: 47000, rate: 23, numInstallments: 36, roundTo: 10, startDate: d("2026-04-16"),
    });
    expect(s.rows.slice(0, 35).every((r) => r.amountDue === 1820)).toBe(true);
    expect(s.rows[35]!.amountDue).toBeLessThan(1820);
    expect(s.rows[35]!.remainingBalance).toBe(0);
    expect(sum(s.rows.map((r) => r.amountDue))).toBe(s.totalAmount);
  });
});

describe("every schedule adds up", () => {
  it("over a grid of terms", () => {
    for (const method of ["flat_monthly", "declining_balance"] as const) {
      for (const principal of [500, 9999.99, 47000, 123456.78]) {
        for (const rate of [0, 0.01, 1.25, 5]) {
          for (const n of [1, 7, 36, 60, 120]) {
            for (const roundTo of [0, 1, 5, 10] as const) {
              const s = buildSchedule({ method, principal, rate, numInstallments: n, roundTo, startDate: d("2026-08-31") });
              expect(s.rows).toHaveLength(n);
              expect(sum(s.rows.map((r) => r.principalPortion))).toBe(principal);
              expect(sum(s.rows.map((r) => r.amountDue))).toBe(s.totalAmount);
              expect(cents(principal) + cents(s.totalInterest)).toBe(cents(s.totalAmount));
              expect(s.rows[n - 1]!.remainingBalance).toBe(0);
              for (const r of s.rows) {
                expect(r.amountDue).toBeGreaterThan(0);
                expect(r.interestPortion).toBeGreaterThanOrEqual(0);
                expect(cents(r.principalPortion) + cents(r.interestPortion)).toBe(cents(r.amountDue));
              }
            }
          }
        }
      }
    }
  });
});

describe("due dates", () => {
  it("clamps to short months and comes back", () => {
    expect([1, 2, 3].map((n) => iso(dueDateFor(d("2027-01-31"), n)))).toEqual(["2027-02-28", "2027-03-31", "2027-04-30"]);
    const s = buildSchedule({ ...CARD_1.terms, startDate: d("2027-01-31"), firstDueDate: d("2027-02-28") });
    expect(iso(s.rows[1]!.dueDate)).toBe("2027-03-31");
  });

  it("follows a changed first due date", () => {
    const s = buildSchedule({ ...CARD_1.terms, startDate: CARD_1.startDate, firstDueDate: d("2026-05-01") });
    expect([iso(s.rows[0]!.dueDate), iso(s.rows[1]!.dueDate)]).toEqual(["2026-05-01", "2026-06-01"]);
  });

  it("uses the Thai calendar day", () => {
    expect(iso(todayInBangkok(new Date("2026-04-16T17:00:00Z")))).toBe("2026-04-17");
    expect(iso(todayInBangkok(new Date("2026-04-16T16:59:00Z")))).toBe("2026-04-16");
  });
});

describe("checkScheduleEdit", () => {
  const contract = { ...CARD_1.terms, startDate: CARD_1.startDate };
  const today = d("2026-04-20");
  const edit = (over: object = {}) => ({
    numInstallments: 36, firstDueDate: d("2026-05-16"), monthlyAmount: 1820, ...over,
  });
  const check = (over: object = {}) => checkScheduleEdit(contract, edit(over), today);

  it("accepts the paper amount and a small round-up", () => {
    expect(check()).toEqual([]);
    expect(check({ monthlyAmount: 1850 })).toEqual([]);
  });

  it("refuses a cut below what the contract rate gives", () => {
    expect(minimumMonthlyAmount(contract)).toBe(1817.86);
    expect(check({ monthlyAmount: 1817.85 })).toHaveLength(1);
    expect(check({ monthlyAmount: 1500 })[0]).toContain("ต่ำเกินไป");
  });

  it("refuses more than 2% above the standard amount", () => {
    expect(check({ monthlyAmount: 1856.4 })).toEqual([]);
    expect(check({ monthlyAmount: 1856.41 })[0]).toContain("สูงเกิน");
  });

  it("allows a lower installment only over more months, with their interest", () => {
    // 47,000 / 48 + 512.30 = 1,491.47
    expect(check({ numInstallments: 48, monthlyAmount: 1500 })).toEqual([]);
    expect(check({ numInstallments: 48, monthlyAmount: 1490 })).toHaveLength(1);
    expect(check({ numInstallments: 24, monthlyAmount: 1820 })).toHaveLength(1);
    expect(check({ numInstallments: 61, monthlyAmount: 1290 })[0]).toContain("60 งวด");
  });

  it("keeps the first due date after today and within two months of the start", () => {
    expect(check({ firstDueDate: d("2026-04-21") })).toEqual([]);
    expect(check({ firstDueDate: d("2026-04-20") })).toHaveLength(1);
    expect(check({ firstDueDate: d("2026-06-16") })).toEqual([]);
    expect(check({ firstDueDate: d("2026-06-17") })).toHaveLength(1);
  });
});

describe("scheduleLockReason", () => {
  const inst = (over: object = {}) => ({ dueDate: d("2026-05-16"), amountPaid: 0, status: "pending", payments: [], ...over });
  const contract = (over: object = {}) =>
    ({ status: "active", payments: [], installments: [inst(), inst({ dueDate: d("2026-06-16") })], ...over }) as never;
  const today = d("2026-05-15");

  it("is open until the day before the first due date", () => {
    expect(scheduleLockReason(contract(), today)).toBeNull();
    expect(scheduleLockReason(contract(), d("2026-05-16"))).toContain("ถึงกำหนด");
  });

  it("locks on any payment that was not rejected", () => {
    expect(scheduleLockReason(contract({ payments: [{ rejectedAt: null }] }), today)).toContain("รับชำระ");
    expect(scheduleLockReason(contract({ payments: [{ rejectedAt: new Date() }] }), today)).toBeNull();
    expect(scheduleLockReason(contract({ installments: [inst({ amountPaid: 1 })] }), today)).toContain("รับชำระ");
  });

  it("locks on anything but an active contract", () => {
    for (const status of ["cancelled", "completed", "defaulted"]) {
      expect(scheduleLockReason(contract({ status }), today)).not.toBeNull();
    }
  });
});
