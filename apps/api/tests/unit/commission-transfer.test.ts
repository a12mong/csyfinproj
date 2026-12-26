import { describe, expect, it } from "vitest";
import { transferFigures, vatOf } from "../../../web/src/lib/commission";

// The form of the web app: what it works out has to pass the check of the API

const figures = (input: Partial<Parameters<typeof transferFigures>[0]>) =>
  transferFigures({ received: "", withheld: "", amounts: {}, includesVat: true, ...input });

describe("transferFigures", () => {
  it("adds up amounts that include VAT, and leaves out bikes without one", () => {
    const f = figures({ received: "4680", withheld: "135", amounts: { a: "2140", b: "1605", c: "1070", d: "", e: "0" } });
    expect(f.sales).toEqual([{ id: "a", commission: 2140 }, { id: "b", commission: 1605 }, { id: "c", commission: 1070 }]);
    expect(f).toMatchObject({ beforeVat: 4500, vat: 315, total: 4815, gap: 0 });
  });

  it("adds the VAT to amounts typed without it", () => {
    const f = figures({ received: "4680", withheld: "135", amounts: { a: "2000", b: "1500", c: "1000" }, includesVat: false });
    expect(f.sales.map((s) => s.commission)).toEqual([2140, 1605, 1070]);
    expect(f.gap).toBe(0);
  });

  it("says how much is left to divide, or was divided too much", () => {
    expect(figures({ received: "1500", amounts: { a: "1000" } }).gap).toBe(500);
    expect(figures({ received: "970", amounts: { a: "1000" } }).gap).toBe(-30);
    expect(figures({ received: "970", withheld: "30", amounts: { a: "1000" } }).gap).toBe(0);
    expect(figures({ received: "1000" })).toMatchObject({ sales: [], total: 0, gap: 1000 });
  });

  it("takes up the satang between VAT on the total and VAT on each bike", () => {
    // 3 × 333.35 = 1,000.05 + 7 % = 1,070.05; one by one 356.68 × 3 = 1,070.04
    const f = figures({ received: "1070.05", amounts: { a: "333.35", b: "333.35", c: "333.35" }, includesVat: false });
    expect(f.gap).toBe(0);
    expect(f.total).toBe(1070.05);
    // A real difference stays one, and typed amounts with VAT are never touched
    expect(figures({ received: "1070.10", amounts: { a: "333.35", b: "333.35", c: "333.35" }, includesVat: false }).gap).toBe(0.06);
    expect(figures({ received: "1000.01", amounts: { a: "1000" } }).gap).toBe(0.01);
  });
});

it("vatOf splits each commission as its tax invoice does", () => {
  expect(vatOf([1500])).toEqual({ beforeVat: 1401.87, vat: 98.13 });
  expect(vatOf([1500, 1500])).toEqual({ beforeVat: 2803.74, vat: 196.26 });
});
