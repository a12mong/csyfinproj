import { describe, expect, it } from "vitest";
import { buildStatement, isInDrawer } from "../../src/modules/cash-drawer/statement";

const entry = (direction: "cash_in" | "cash_out", category: string, amount: number, over = {}) => ({
  direction,
  category,
  amount,
  transferAmount: null,
  status: "approved" as const,
  ...over,
});

describe("buildStatement", () => {
  it("works out a day the way the shop's sheet does, bank deposit included", () => {
    const day = buildStatement(5000, {
      received: [{ purpose: "down_payment", amount: 7000, verified: true }],
      handedBack: [],
      entries: [
        entry("cash_in", "parts_sales", 450),
        entry("cash_out", "other_expense", 1500),
        entry("cash_out", "food", 120),
        entry("cash_out", "bank_deposit", 6000),
        entry("cash_out", "bank_deposit", 80),
      ],
    });
    expect(day).toMatchObject({ opening: 5000, total_in: 7450, total_out: 7700, expected: 4750 });
    expect(day.money_in.map((l) => l.key)).toEqual(["down_payment", "parts_sales"]);
    expect(day.money_out.map((l) => [l.key, l.amount, l.count])).toEqual([
      ["food", 120, 1],
      ["other_expense", 1500, 1],
      ["bank_deposit", 6080, 2],
    ]);
  });

  it("counts what waits for approval, not what was rejected, and never a transfer", () => {
    const day = buildStatement("100.10", {
      received: [
        { purpose: "installment", amount: "0.20", verified: false },
        { purpose: "installment", amount: "0.10", verified: true },
      ],
      handedBack: [{ amount: 50 }],
      entries: [
        entry("cash_in", "parts_sales", 300, { transferAmount: 80, status: "pending" }),
        entry("cash_out", "food", 999, { status: "rejected" }),
      ],
    });
    expect(day.expected).toBe(350.4);
    expect(day.parts_transfer).toBe(80);
    expect(day.money_in[0]).toMatchObject({ key: "installment", amount: 0.3, count: 2, pending: 0.2 });
    expect(day.money_in[1]).toMatchObject({ key: "parts_sales", pending: 300 });
    expect(day.money_out).toEqual([
      { key: "payment_returned", label: "คืนเงินรายการรับชำระที่ปฏิเสธ", amount: 50, count: 1, pending: 0 },
    ]);
  });
});

describe("isInDrawer", () => {
  const evening = { businessDate: new Date("2026-03-10"), countedAt: new Date("2026-03-10T11:00:00Z") };
  /** Received with the payment form unless `over` says otherwise */
  const at = (createdAt: string, paymentDate: string, verified: boolean, counts = [evening], over = {}) =>
    isInDrawer(
      { createdAt: new Date(createdAt), paymentDate: new Date(paymentDate), verified, received: true, recordedBy: {}, ...over },
      counts
    );

  it("ticks new cash, also what was taken after the count on the same day", () => {
    expect(at("2026-03-10T12:00:00Z", "2026-03-10", true)).toEqual({ included: true, backdated: false });
    expect(at("2026-03-11T02:00:00Z", "2026-03-11", false)).toEqual({ included: true, backdated: false });
  });
  it("leaves out what is entered now for a day already counted", () => {
    expect(at("2026-03-11T02:00:00Z", "2026-03-08", true)).toEqual({ included: false, backdated: true });
  });
  it("still leaves it out after another count, however it was decided since", () => {
    const next = { businessDate: new Date("2026-03-11"), countedAt: new Date("2026-03-11T11:00:00Z") };
    expect(at("2026-03-11T02:00:00Z", "2026-03-08", true, [next, evening]).included).toBe(false);
  });
  it("knows that a day counted the next morning is over", () => {
    const morning = { businessDate: new Date("2026-03-10"), countedAt: new Date("2026-03-11T02:00:00Z") };
    expect(at("2026-03-11T03:00:00Z", "2026-03-10", false, [morning]).backdated).toBe(true);
    // Entered today for today, before yesterday was counted
    expect(at("2026-03-11T01:30:00Z", "2026-03-11", false, [morning]).included).toBe(true);
  });
  it("keeps a payment that was not there at the last count unticked until it is approved", () => {
    expect(at("2026-03-09T02:00:00Z", "2026-03-09", false).included).toBe(false);
    expect(at("2026-03-09T02:00:00Z", "2026-03-09", true).included).toBe(true);
  });
  it("waits for money a contract still owes, and ticks what a sale expects today", () => {
    const owed = { received: false, recordedBy: null };
    expect(at("2026-03-11T02:00:00Z", "2025-01-08", false, [evening], owed)).toEqual({ included: false, backdated: false });
    expect(at("2026-03-11T02:00:00Z", "2025-01-08", true, [evening], owed)).toEqual({ included: true, backdated: false });
    expect(at("2026-03-11T02:00:00Z", "2026-03-11", false, [evening], { received: false }).included).toBe(true);
  });
  it("starts only with money staff say they received", () => {
    expect(at("2026-03-10T02:00:00Z", "2026-03-10", false, []).included).toBe(true);
    expect(at("2026-03-10T02:00:00Z", "2026-03-10", false, [], { received: false }).included).toBe(false);
  });
});
