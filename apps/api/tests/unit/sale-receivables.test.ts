import { describe, expect, it } from "vitest";
import { effectivePurpose, saleReceivables } from "../../src/lib/sale-receivables";

const finance = { paymentMethod: "finance_company", downPayment: 5000, commissionAmount: 1500 } as const;

describe("effectivePurpose", () => {
  it("uses the stored purpose when there is one", () => {
    // Down payment and commission of the same amount: only the stored purpose can tell
    const sale = { ...finance, commissionAmount: 5000 };
    expect(effectivePurpose({ purpose: "down_payment", amount: 5000 }, sale)).toBe("down_payment");
    expect(effectivePurpose({ purpose: "commission", amount: 5000 }, sale)).toBe("commission");
  });

  it("falls back to the links and the amount", () => {
    expect(effectivePurpose({ addonId: "a", amount: 1500 }, finance)).toBe("addon");
    expect(effectivePurpose({ installmentId: "i", amount: 1500 }, null)).toBe("installment");
    expect(effectivePurpose({ installmentId: "i", isLateFee: true, amount: 20 }, null)).toBe("late_fee");
    expect(effectivePurpose({ amount: "1500" }, finance)).toBe("commission");
    expect(effectivePurpose({ amount: "5000.00" }, finance)).toBe("down_payment");
    expect(effectivePurpose({ amount: 40000 }, finance)).toBe("finance_payout");
    expect(effectivePurpose({ amount: 40000 }, { paymentMethod: "installment", downPayment: 5000 })).toBe("down_payment");
    expect(effectivePurpose({ amount: 40000 }, { paymentMethod: "cash", downPayment: 0 })).toBe("motorcycle");
  });
});

describe("saleReceivables", () => {
  const base = { totalPrice: "60000", discountAmount: "0", downPayment: "0", financeAmount: "0", commissionAmount: null, saleAddons: [], payments: [] };
  const rowsOf = (sale: object) =>
    saleReceivables({ sale: { findUnique: async () => ({ ...base, ...sale }) } } as never, "s");
  const payment = (purpose: string | null, amount: string, state: "approved" | "pending" | "rejected", addonId: string | null = null) => ({
    purpose, amount, addonId, installmentId: null, isLateFee: false,
    verified: state === "approved", rejectedAt: state === "rejected" ? new Date() : null,
  });

  it("lists down payment, payout, commission and add-ons paid separately", async () => {
    const rows = await rowsOf({
      paymentMethod: "finance_company", downPayment: "5000", financeAmount: "55000", commissionAmount: "5000",
      saleAddons: [
        { addonId: "a1", priceAtSale: "350.50", billingOption: "pay_separately", addon: { name: "หมวกกันน็อก" } },
        { addonId: "a2", priceAtSale: "900", billingOption: "included_in_finance", addon: { name: "ประกัน" } },
      ],
      payments: [
        payment("down_payment", "5000", "rejected"),
        payment("down_payment", "2000.10", "approved"),
        payment("commission", "5000", "pending"),
      ],
    });
    expect(rows).toEqual([
      { purpose: "down_payment", addon_id: null, label: "เงินดาวน์", expected: 5000, approved: 2000.1, pending: 0, rejected: 5000, outstanding: 2999.9 },
      { purpose: "finance_payout", addon_id: null, label: "ยอดจัดไฟแนนซ์", expected: 55000, approved: 0, pending: 0, rejected: 0, outstanding: 55000 },
      { purpose: "commission", addon_id: null, label: "ค่าคอมมิชชัน", expected: 5000, approved: 0, pending: 5000, rejected: 0, outstanding: 0 },
      { purpose: "addon", addon_id: "a1", label: "หมวกกันน็อก", expected: 350.5, approved: 0, pending: 0, rejected: 0, outstanding: 350.5 },
    ]);
  });

  it("expects the net price of a cash sale", async () => {
    const rows = await rowsOf({ paymentMethod: "cash", discountAmount: "1000", payments: [payment(null, "59000", "approved")] });
    expect(rows).toMatchObject([{ purpose: "motorcycle", expected: 59000, approved: 59000, outstanding: 0 }]);
  });

  it("expects only the down payment of an installment sale, and nothing when there is none", async () => {
    expect(await rowsOf({ paymentMethod: "installment", downPayment: "3000", financeAmount: "57000" })).toHaveLength(1);
    expect(await rowsOf({ paymentMethod: "installment" })).toEqual([]);
  });

  it("answers 404 for a sale that does not exist", async () => {
    await expect(saleReceivables({ sale: { findUnique: async () => null } } as never, "x")).rejects.toMatchObject({ statusCode: 404 });
  });
});
