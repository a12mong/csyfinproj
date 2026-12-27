import { beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { bikes, openShop, type Shop, type Worker } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

const COMPANY = "ลีสซิ่งทดสอบ";
let shop: Shop;
beforeEach(async () => {
  shop = await openShop();
});

/** Sold through a finance company: 45,000 to come from it, and a commission nobody knows yet */
async function financed(extra: Record<string, unknown> = {}) {
  const [bike] = await bikes(1);
  const customer = await factories.createCustomer({ name: "ผู้ซื้อ ทดสอบ" });
  const sale = (
    await shop.staff.done("POST", "/sales", {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: bike!.id,
      total_price: 50000,
      down_payment: 5000,
      payment_method: "finance_company",
      finance_company_name: COMPANY,
      commission_awaited: true,
      ...extra,
    })
  ).data;
  return { id: sale.id as string, frame: bike!.chassisNumber };
}
const state = (id: string, body: object, who: Worker = shop.staff) => who.call("PUT", `/sales/${id}/commission`, body);
const receive = (id: string, body: object) => shop.staff.call("POST", `/sales/${id}/finance-money`, { received_on: todayIso(), ...body });
const transfer = (body: object, who: Worker = shop.staff) =>
  who.call("POST", "/sales/commission-transfers", { received_on: todayIso(), ...body });
/** Bikes that wait, as [sale, amount or null], company by company */
const waiting = async () =>
  (await shop.staff.done("GET", "/sales/commissions-waiting")).data.map((g: any) => [
    g.company.name,
    g.sales.map((s: any) => [s.id, s.commission]),
  ]);
const stored = async (id: string) => {
  const { commissionAmount, commissionAwaited } = await prisma.sale.findUniqueOrThrow({ where: { id } });
  return [commissionAmount === null ? null : Number(commissionAmount), commissionAwaited];
};
const commissionRows = (id: string) =>
  prisma.payment.findMany({ where: { saleId: id, purpose: "commission", rejectedAt: null }, orderBy: { createdAt: "asc" } });

describe("A commission that is known later", () => {
  it("waits from the sale on, without a payment and without an amount", async () => {
    const sale = await financed();
    expect(await stored(sale.id)).toEqual([null, true]);
    expect(await commissionRows(sale.id)).toHaveLength(0);

    const { data, total } = await shop.staff.done("GET", "/sales/commissions-waiting");
    expect(total).toBe(1);
    expect(data[0].company.name).toBe(COMPANY);
    expect(data[0].sales[0]).toMatchObject({
      id: sale.id,
      daysWaiting: 0,
      commission: null,
      payoutWaiting: 45000,
      customer: { name: "ผู้ซื้อ ทดสอบ" },
      motorcycle: { model: "YZF-R15", color: "Blue", chassisNumber: sale.frame, engineNumber: expect.any(String) },
    });
    // The price is here, the commission still is not
    expect((await receive(sale.id, { payout: 45000 })).status).toBe(201);
    expect(await stored(sale.id)).toEqual([null, true]);
    expect(await waiting()).toEqual([[COMPANY, [[sale.id, null]]]]);
  });

  it("does not wait when the amount is known, there is none, or nobody said", async () => {
    const known = await financed({ commission_awaited: false, commission_amount: 1500 });
    await financed({ commission_awaited: false });
    await financed({ commission_awaited: undefined });
    expect(await waiting()).toEqual([[COMPANY, [[known.id, 1500]]]]);
    const both = await shop.staff.call("POST", "/sales", {
      invoice_customer_id: (await factories.createCustomer()).id,
      motorcycle_id: (await bikes(1))[0]!.id,
      total_price: 50000,
      down_payment: 5000,
      payment_method: "finance_company",
      finance_company_name: COMPANY,
      commission_amount: 1500,
      commission_awaited: true,
    });
    expect(both.status).toBe(400);
    const cash = await financed({ payment_method: "cash" });
    expect(await stored(cash.id)).toEqual([null, false]);
  });

  it("can be stated before the money comes, corrected, and taken back", async () => {
    const sale = await financed();
    const { status, body } = await state(sale.id, { state: "known", amount: 1800 });
    expect(status).toBe(200);
    expect(body.data.receivables.find((r: any) => r.purpose === "commission")).toMatchObject({ expected: 1800, approved: 0 });
    expect(body.data.payments.find((p: any) => p.purpose === "commission")).toMatchObject({ expected: true, verified: false });

    await state(sale.id, { state: "known", amount: 2000 });
    expect((await commissionRows(sale.id)).map((p) => Number(p.amount))).toEqual([2000]);
    expect(await waiting()).toEqual([[COMPANY, [[sale.id, 2000]]]]);

    await state(sale.id, { state: "awaited" });
    expect(await stored(sale.id)).toEqual([null, true]);
    expect(await commissionRows(sale.id)).toHaveLength(0);

    await state(sale.id, { state: "none" });
    expect(await stored(sale.id)).toEqual([null, false]);
    expect(await waiting()).toEqual([]);
    // A sale from before, or one that turns out to get one after all
    await state(sale.id, { state: "awaited" });
    expect(await waiting()).toEqual([[COMPANY, [[sale.id, null]]]]);
  });

  it("refuses what makes no sense", async () => {
    const sale = await financed();
    for (const body of [{}, { state: "known" }, { state: "known", amount: 0 }, { state: "known", amount: -5 }, { state: "maybe" }]) {
      expect((await state(sale.id, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await state(sale.id, { state: "none" }, shop.viewer)).status).toBe(403);
    expect((await shop.viewer.call("GET", "/sales/commissions-waiting")).status).toBe(403);
    const cash = await financed({ payment_method: "cash" });
    expect((await state(cash.id, { state: "awaited" })).status).toBe(409);

    // Money that is in the bank is not changed by a word
    expect((await receive(sale.id, { commission: 1500 })).status).toBe(201);
    expect(await stored(sale.id)).toEqual([1500, false]);
    for (const body of [{ state: "none" }, { state: "awaited" }, { state: "known", amount: 5 }]) {
      expect((await state(sale.id, body)).status).toBe(409);
    }
    expect((await commissionRows(sale.id)).map((p) => Number(p.amount))).toEqual([1500]);
  });

  it("no longer waits once the sale is cancelled", async () => {
    const sale = await financed();
    await shop.staff.done("PATCH", `/sales/${sale.id}`, { status: "cancelled", cancel_reason: "ไฟแนนซ์ไม่ผ่าน" });
    expect(await stored(sale.id)).toEqual([null, false]);
    expect(await waiting()).toEqual([]);
    expect((await state(sale.id, { state: "known", amount: 100 })).status).toBe(409);
  });
});

describe("One transfer with the commissions of several bikes", () => {
  it("is divided over them, with the tax, and approved and invoiced one by one", async () => {
    const [a, b, c, later] = [await financed(), await financed(), await financed(), await financed()];
    await state(b!.id, { state: "known", amount: 1500 });
    // 2,140 + 1,605 + 1,070 = 4,815, of which 4,500 before VAT; 3 % of that is 135
    const sales = [
      { id: a!.id, commission: 2140 },
      { id: b!.id, commission: 1605 },
      { id: c!.id, commission: 1070 },
    ];
    const { status, body } = await transfer({ received_total: 4680, withheld_tax: 135, sales });
    expect(status).toBe(201);
    expect(body.data).toMatchObject({ sales: 3, received_total: 4680 });
    expect(body.warnings).toBeUndefined();

    const rows = (await Promise.all(sales.map((s) => commissionRows(s.id)))).flat();
    expect(rows.map((p) => [Number(p.amount), Number(p.withheldTax)])).toEqual([[2080, 60], [1560, 45], [1040, 30]]);
    expect(rows.every((p) => p.batchId === body.data.batch_id && !p.verified && p.paymentChannel === "bank_transfer")).toBe(true);
    expect(await Promise.all(sales.map((s) => stored(s.id)))).toEqual([[2140, false], [1605, false], [1070, false]]);
    expect(await waiting()).toEqual([[COMPANY, [[later!.id, null]]]]);

    // Whoever approves one of them sees that it is part of a larger transfer
    const { data: bills } = await shop.manager.done("GET", "/payments/bills?verified=false&kind=sale");
    const shown = bills.find((x: any) => x.id === a!.id).payments.find((p: any) => p.purpose === "commission");
    expect(shown).toMatchObject({ batchCount: 3, batchTotal: 4680 });

    // One receipt for the company, with the tax in one line
    const issued = await shop.staff.done("POST", "/receipts", { batch_id: body.data.batch_id });
    expect(issued.data.total_amount).toBe(4680);
    const receipt = (await shop.staff.done("GET", `/receipts/${issued.data.id}`)).data;
    expect(receipt.customer.name).toBe(COMPANY);
    expect(receipt.lines.map((l: any) => l.amount).sort((x: number, y: number) => x - y)).toEqual([-135, 1070, 1605, 2140]);

    for (const p of rows) expect((await shop.manager.verify(p.id)).status).toBe(200);
    const invoices = await prisma.taxInvoice.findMany({ where: { type: "commission" }, orderBy: { totalAmount: "desc" } });
    expect(invoices.map((i) => [Number(i.amount), Number(i.vatAmount)])).toEqual([[2000, 140], [1500, 105], [1000, 70]]);
  });

  it("never loses a satang of the tax", async () => {
    const sales = [];
    for (let i = 0; i < 3; i++) sales.push({ id: (await financed()).id, commission: 333.33 });
    expect((await transfer({ received_total: 989.99, withheld_tax: 10, sales })).status).toBe(201);
    const rows = await prisma.payment.findMany({ where: { purpose: "commission" } });
    const sum = (pick: (p: (typeof rows)[number]) => unknown) => Math.round(rows.reduce((n, p) => n + Number(pick(p)) * 100, 0));
    expect([sum((p) => p.amount), sum((p) => p.withheldTax)]).toEqual([98999, 1000]);
    for (const p of rows) expect(Number(p.amount) + Number(p.withheldTax)).toBeCloseTo(333.33, 5);
  });

  it("has to add up to the money in the account", async () => {
    const [a, b] = [await financed(), await financed()];
    const sales = [{ id: a!.id, commission: 1000 }, { id: b!.id, commission: 500 }];
    const short = await transfer({ received_total: 1500, withheld_tax: 45, sales });
    expect(short.status).toBe(400);
    expect(short.body.error).toContain("1455.00");
    for (const body of [
      { received_total: 1000, sales: [] },
      { received_total: 2000, sales: [sales[0], sales[0]] },
      { received_total: 700, withheld_tax: 800, sales },
      { received_total: 1500, sales, received_on: "2099-01-01" },
    ]) {
      expect((await transfer(body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await transfer({ received_total: 1500, sales }, shop.viewer)).status).toBe(403);
    expect(await prisma.payment.count({ where: { purpose: "commission" } })).toBe(0);
  });

  it("takes only bikes of one company that still wait, and all of them or none", async () => {
    const [a, done, other] = [await financed(), await financed(), await financed({ finance_company_name: "อีกบริษัท" })];
    await receive(done!.id, { commission: 700 });
    const twice = await transfer({ received_total: 1700, sales: [{ id: a!.id, commission: 1000 }, { id: done!.id, commission: 700 }] });
    expect(twice.status).toBe(409);
    expect(twice.body.error).toContain(done!.frame);
    const mixed = await transfer({ received_total: 1500, sales: [{ id: a!.id, commission: 1000 }, { id: other!.id, commission: 500 }] });
    expect(mixed.status).toBe(400);
    expect(await commissionRows(a!.id)).toHaveLength(0);
    expect((await waiting()).map(([name]: [string]) => name).sort()).toEqual([COMPANY, "อีกบริษัท"].sort());
  });

  it("is recorded once when two people press at the same time, and says when it looks like a second time", async () => {
    const [a, b] = [await financed(), await financed()];
    const sales = [{ id: a!.id, commission: 1000 }, { id: b!.id, commission: 500 }];
    const results = await parallel(3, () => transfer({ received_total: 1500, sales }));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    expect(await prisma.payment.count({ where: { purpose: "commission" } })).toBe(2);

    const next = await financed();
    const { body } = await transfer({ received_total: 1500, sales: [{ id: next.id, commission: 1500 }] });
    expect(body.warnings).toHaveLength(1);
  });

  it("lets one of them wait again when it is rejected, and the others stand", async () => {
    const [a, b] = [await financed(), await financed()];
    await transfer({ received_total: 1455, withheld_tax: 45, sales: [{ id: a!.id, commission: 1000 }, { id: b!.id, commission: 500 }] });
    const [row] = await commissionRows(a!.id);
    expect((await shop.manager.verify(row!.id, false, { notes: "แบ่งผิดคัน" })).status).toBe(200);
    expect(await waiting()).toEqual([[COMPANY, [[a!.id, 1000]]]]);
    expect(await stored(b!.id)).toEqual([500, false]);
    // The amount was wrong: back to not knowing it
    expect((await state(a!.id, { state: "awaited" })).status).toBe(200);
    expect(await waiting()).toEqual([[COMPANY, [[a!.id, null]]]]);
  });
});
