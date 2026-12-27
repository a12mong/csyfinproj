import { describe, expect, it } from "vitest";
import { bahtText } from "../../src/lib/baht-text";
import { RECEIPT_NUMBER } from "../../src/lib/doc-number";
import { billFiguresOf as billFigures } from "../../src/modules/balances/wholesale";
import { depositFiguresOf as depositFigures } from "../../src/modules/balances/deposits";

describe("bahtText", () => {
  it.each([
    [0, "ศูนย์บาทถ้วน"],
    [1, "หนึ่งบาทถ้วน"],
    [10, "สิบบาทถ้วน"],
    [11, "สิบเอ็ดบาทถ้วน"],
    [21, "ยี่สิบเอ็ดบาทถ้วน"],
    [101, "หนึ่งร้อยเอ็ดบาทถ้วน"],
    [111, "หนึ่งร้อยสิบเอ็ดบาทถ้วน"],
    [10850.5, "หนึ่งหมื่นแปดร้อยห้าสิบบาทห้าสิบสตางค์"],
    [0.25, "ยี่สิบห้าสตางค์"],
    [1.01, "หนึ่งบาทหนึ่งสตางค์"],
    [1_000_000, "หนึ่งล้านบาทถ้วน"],
    [1_000_001, "หนึ่งล้านเอ็ดบาทถ้วน"],
    [21_350_000, "ยี่สิบเอ็ดล้านสามแสนห้าหมื่นบาทถ้วน"],
    [-20, "ลบยี่สิบบาทถ้วน"],
  ])("%d → %s", (amount, text) => {
    expect(bahtText(amount)).toBe(text);
  });
});

it("knows the shop's receipt numbers", () => {
  expect(["69W-1455", "70W-0001", "69W-123456"].every((n) => RECEIPT_NUMBER.test(n))).toBe(true);
  expect(["69W1455", "2569W-1455", "69W-1", "69W-1234567", "69R-1455"].some((n) => RECEIPT_NUMBER.test(n))).toBe(false);
});

describe("What is left", () => {
  it("of a wholesale bill: to the satang, never below zero", () => {
    const sales = [
      { totalPrice: "42000.10", discountAmount: "0" },
      { totalPrice: "43000.20", discountAmount: "500" },
    ];
    expect(billFigures({ sales, payments: [] })).toEqual({ total: 84500.3, approved: 0, pending: 0, outstanding: 84500.3 });
    const payments = [
      { amount: "80000.10", verified: true },
      { amount: "4500.20", verified: false },
    ];
    expect(billFigures({ sales, payments })).toEqual({ total: 84500.3, approved: 80000.1, pending: 4500.2, outstanding: 0 });
  });

  it("of a deposit: without what was rejected on either side", () => {
    const payment = (amount: string, paymentChannel: string, verified = false, rejectedAt: Date | null = null) =>
      ({ amount, paymentChannel, verified, rejectedAt }) as never;
    const payout = (amount: string, status: string, entry?: string) =>
      ({ amount, status, cashEntry: entry ? { status: entry } : null }) as never;
    const figures = depositFigures({
      payments: [
        payment("3000", "cash", true),
        payment("500.50", "bank_transfer"),
        payment("900", "cash", false, new Date()),
        payment("1000", "deposit"),
        payment("2000", "deposit", false, new Date()),
      ],
      // A cash payout is decided as an entry of the drawer; its own status is not used
      payouts: [payout("500", "pending"), payout("700", "rejected"), payout("400", "pending", "rejected")],
    });
    expect(figures).toEqual({ received: 3500.5, pending: 500.5, used: 1000, paid_out: 500, balance: 2000.5 });
  });
});
