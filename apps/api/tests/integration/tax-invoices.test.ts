import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { asRead, parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { bikes, openShop, worker, type Shop, type Worker } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

const today = todayIso();
const month = `from=${today.slice(0, 7)}-01&to=${today}`;
const oneDay = `from=${today}&to=${today}`;

let shop: Shop;
/** Looks at the money, may adjust */
let owner: Worker;
let wrongPrice: { id: string };
let kept: string[];
beforeEach(async () => {
  shop = await openShop();
  owner = await worker(["finance.view", "finance.adjust_invoice"], "เจ้าของร้าน");
  const categories = await prisma.invoiceAdjustmentCategory.findMany();
  kept = categories.map((c) => c.id);
  wrongPrice = categories.find((c) => c.isDefault)!;
});
afterEach(async () => {
  // The one that comes with the system stays, as it came
  await prisma.taxInvoiceAdjustment.deleteMany();
  await prisma.invoiceAdjustmentCategory.deleteMany({ where: { id: { notIn: kept } } });
  await prisma.invoiceAdjustmentCategory.updateMany({ data: { isDefault: true, active: true, name: "ค่ารถบันทึกผิด" } });
});

/** A motorcycle sold for cash and approved: what the invoice says is what came in */
async function sold(price = 53500, name = "ลูกค้าทดสอบ") {
  const customer = await factories.createCustomer({ name });
  const [motorcycle] = await bikes(1);
  const { data: sale } = await shop.staff.done("POST", "/sales", {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: motorcycle!.id,
    total_price: price,
    payment_method: "cash",
  });
  await shop.approveAll({ sale_id: sale.id });
  const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { saleId: sale.id } });
  return { customer, motorcycle: motorcycle!, sale, invoice };
}

async function soldWholesale(prices: number[]) {
  const dealer = await factories.createCustomer({ name: "ร้านย่อยต่างอำเภอ" });
  const { data: bill } = await shop.staff.done("POST", "/wholesale-bills", {
    customer_id: dealer.id,
    motorcycles: (await bikes(prices.length)).map((m, i) => ({ id: m.id, price: prices[i] })),
  });
  await shop.manager.done("POST", `/wholesale-bills/${bill.id}/tax-invoice`);
  return { bill, invoice: await prisma.taxInvoice.findFirstOrThrow({ where: { wholesaleBillId: bill.id } }) };
}

const invoiceOf = async (id: string) => (await owner.done("GET", `/tax-invoices/${id}`)).data;
/** What the form sends, with the amounts it shows */
const change = async (id: string, fields: Record<string, unknown>, by: Worker = owner) => {
  const { current } = await invoiceOf(id);
  return by.call("POST", `/tax-invoices/${id}/adjustments`, {
    category_id: wrongPrice.id,
    reason: "บันทึกราคารถผิด",
    seen: { amount: current.amount, vat_amount: current.vat },
    ...fields,
  });
};
const adjusted = async (...args: Parameters<typeof change>) => {
  const { status, body } = await change(...args);
  if (status !== 201) throw new Error(`adjust ${status}: ${JSON.stringify(body)}`);
  return body.data;
};
const figures = (amount: number, vat: number) => ({ amount, vat, total: Math.round((amount + vat) * 100) / 100 });
const cells = (sheet: any, kind = "line"): string[][] => sheet.rows.filter((r: any) => r.kind === kind).map((r: any) => r.cells);
const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const print = async (id: string, by: Worker = shop.manager) => text((await by.page(`/payments/invoices/${id}/print`)).html);

describe("Adjusting a tax invoice", () => {
  it("keeps the first amounts, and says who changed what, when, why and under which category", async () => {
    const { invoice, sale, motorcycle, customer } = await sold(53500);
    const after = await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });

    expect(after).toMatchObject({
      invoice_number: invoice.invoiceNumber,
      date: today,
      customer: { id: customer.id },
      issued: figures(50000, 3500),
      current: figures(52000, 3640),
      difference: figures(2000, 140),
      adjusted: true,
      sale_price: 53500,
      real_amount: 53500,
      received: { amount: 53500, channel: "cash" },
      // The sale and the money say something else now
      differs: true,
    });
    expect(after.bikes).toMatchObject([{ sale_id: sale.id, price: 53500, invoiced: null, motorcycle: { chassis_number: motorcycle.chassisNumber } }]);
    expect(after.history).toHaveLength(1);
    expect(after.history[0]).toMatchObject({
      adjustment_number: expect.stringMatching(/^\d{4}A-\d{4}$/),
      created_by: { id: owner.id, name: "เจ้าของร้าน" },
      category: { id: wrongPrice.id, name: "ค่ารถบันทึกผิด" },
      reason: "บันทึกราคารถผิด",
      before: figures(50000, 3500),
      after: figures(52000, 3640),
      difference: figures(2000, 140),
    });

    // Nothing but the record of the adjustment was written
    const row = await prisma.taxInvoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(row).toEqual(invoice);
    expect(Number((await prisma.sale.findUniqueOrThrow({ where: { id: sale.id } })).totalPrice)).toBe(53500);
    expect(Number((await prisma.payment.findFirstOrThrow({ where: { saleId: sale.id } })).amount)).toBe(53500);
  });

  it("goes on from the last amounts, and takes the VAT as it was typed", async () => {
    const { invoice } = await sold(53500);
    await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    const twice = await adjusted(invoice.id, { amount: 51000.01, vat_amount: 3569.99, reason: "แก้อีกครั้ง" });
    expect(twice.current).toEqual(figures(51000.01, 3569.99));
    expect(twice.issued).toEqual(figures(50000, 3500));
    expect(twice.history.map((h: any) => [h.before.total, h.after.total])).toEqual([[55640, 54570], [53500, 55640]]);
  });

  it("goes only to who has the right", async () => {
    const { invoice } = await sold();
    // The manager reads finance but was not given it, staff do not even see the list
    expect((await change(invoice.id, { amount: 1, vat_amount: 0 }, shop.manager)).status).toBe(403);
    expect((await shop.manager.call("GET", `/tax-invoices?${month}`)).status).toBe(200);
    expect((await shop.staff.call("GET", `/tax-invoices?${month}`)).status).toBe(403);
    expect((await shop.manager.call("POST", "/invoice-categories", { name: "x" })).status).toBe(403);
    expect((await change(invoice.id, { amount: 60000, vat_amount: 4200 }, shop.admin)).status).toBe(201);
  });

  it("refuses what makes no sense", async () => {
    const { invoice } = await sold(53500);
    const refused: Array<[Record<string, unknown>, string]> = [
      [{ amount: 50000, vat_amount: 3500 }, "เท่ากับยอดเดิม"],
      [{ amount: 0, vat_amount: 0 }, "มากกว่า 0"],
      [{ amount: 100, vat_amount: 200 }, "VAT"],
      [{ amount: 52000, vat_amount: 3640, reason: " " }, "เหตุผล"],
      [{ amount: 52000, vat_amount: 3640, category_id: undefined }, "หมวด"],
      [{ vat_amount: 3640 }, "ยอดใหม่"],
      [{ amount: 52000.001, vat_amount: 3640 }, ""],
      [{ vat_amount: 3640, lines: [{ sale_id: invoice.saleId, total: 1000 }] }, "ขายส่ง"],
    ];
    for (const [fields, message] of refused) {
      const { status, body } = await change(invoice.id, fields);
      expect(status, JSON.stringify(fields)).toBe(400);
      expect(JSON.stringify(body)).toContain(message);
    }
    expect((await change(invoice.id, { amount: 1000, vat_amount: 70, category_id: invoice.id })).status).toBe(404);
    expect(await prisma.taxInvoiceAdjustment.count()).toBe(0);
  });

  it("takes only one of several changes made from the same amounts", async () => {
    const { invoice } = await sold(53500);
    const body = (i: number) => ({
      category_id: wrongPrice.id,
      reason: `คนที่ ${i}`,
      amount: 51000 + i,
      vat_amount: 3570,
      seen: { amount: 50000, vat_amount: 3500 },
    });
    const answers = await parallel(4, (i) => owner.call("POST", `/tax-invoices/${invoice.id}/adjustments`, body(i)));
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409, 409, 409]);
    expect(answers.find((a) => a.status === 409)!.body.error ?? "").toContain("มีคนปรับยอดใบนี้ไปแล้ว");
  });

  it("numbers adjustments of different invoices one after another", async () => {
    const invoices = [await sold(), await sold(), await sold()].map((s) => s.invoice);
    const made = await parallel(3, (i) => adjusted(invoices[i]!.id, { amount: 1000, vat_amount: 70 }));
    const numbers = made.map((m) => Number(m.history[0].adjustment_number.slice(-4))).sort((a, b) => a - b);
    expect(numbers).toEqual([numbers[0], numbers[0]! + 1, numbers[0]! + 2]);
  });
});

describe("Taking an adjustment back", () => {
  const reverse = (invoice: { id: string }, id: string, by: Worker = owner, reason = "ปรับผิดใบ") =>
    by.call("POST", `/tax-invoices/${invoice.id}/adjustments/${id}/reverse`, { reason });

  it("writes another one the other way round, and leaves the first in the list", async () => {
    const { invoice } = await sold(53500);
    const { history } = await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    expect((await reverse(invoice, history[0].id, shop.manager)).status).toBe(403);
    expect((await reverse(invoice, history[0].id, owner, "")).status).toBe(400);

    const { status, body } = await reverse(invoice, history[0].id);
    expect(status).toBe(201);
    expect(body.data).toMatchObject({ current: figures(50000, 3500), difference: figures(0, 0), adjusted: true, differs: false });
    const [back, first] = body.data.history;
    expect(back).toMatchObject({ reason: "ปรับผิดใบ", difference: figures(-2000, -140), reverses: { id: first.id }, category: first.category });
    expect(first.reversed_by).toEqual({ id: back.id, adjustment_number: back.adjustment_number });

    expect((await reverse(invoice, first.id)).status).toBe(409);
    expect((await reverse(invoice, back.id)).status).toBe(409);
    expect((await reverse(invoice, invoice.id)).status).toBe(404);
    // Only through its own invoice
    expect((await reverse({ id: first.id }, first.id)).status).toBe(404);
  });

  it("takes off what an earlier one added, with later ones left as they are", async () => {
    const { invoice } = await sold(53500);
    const { history } = await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    await adjusted(invoice.id, { amount: 52100, vat_amount: 3647 });
    const { body } = await reverse(invoice, history[0].id);
    expect(body.data.current).toEqual(figures(50100, 3507));
  });

  it("happens once, however often it is pressed", async () => {
    const { invoice } = await sold(53500);
    const { history } = await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    const answers = await parallel(3, () => reverse(invoice, history[0].id));
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409, 409]);
    expect((await invoiceOf(invoice.id)).current).toEqual(figures(50000, 3500));
  });
});

describe("Wholesale invoices", () => {
  it("are adjusted motorcycle by motorcycle, so that the paper adds up", async () => {
    const { invoice, bill } = await soldWholesale([53500, 42800]);
    const [a, b] = bill.bikes.map((x: any) => x.sale_id);
    const lines = [{ sale_id: a, total: 54570 }, { sale_id: b, total: 42800 }];
    const after = await adjusted(invoice.id, { lines, vat_amount: 6370 });
    expect(after.current).toEqual(figures(91000, 6370));
    expect(after.bikes.map((x: any) => [x.price, x.invoiced])).toEqual([[53500, 54570], [42800, 42800]]);
    // Only the one that changed is named
    expect(after.history[0].lines).toMatchObject([{ sale_id: a, before: 53500, after: 54570 }]);

    const paper = await print(invoice.id);
    for (const part of ["54,570.00", "42,800.00", "97,370.00", "6,370.00", `ปรับยอดตามรายการเลขที่ ${after.history[0].adjustment_number}`]) {
      expect(paper).toContain(part);
    }
    expect(paper).not.toContain("53,500.00");
    // The bill still says what was sold
    expect(text((await shop.staff.page(`/wholesale-bills/${bill.id}/print`)).html)).toContain("53,500.00");

    const { status, body } = await owner.call("POST", `/tax-invoices/${invoice.id}/adjustments/${after.history[0].id}/reverse`, { reason: "ราคาเดิมถูกแล้ว" });
    expect(status).toBe(201);
    expect(body.data.bikes.map((x: any) => x.invoiced)).toEqual([53500, 42800]);
  });

  it("need the price of every motorcycle on them, and of no other", async () => {
    const { invoice, bill } = await soldWholesale([53500, 42800]);
    const [a] = bill.bikes.map((x: any) => x.sale_id);
    const wrong = [
      { amount: 90000, vat_amount: 6300 },
      { lines: [{ sale_id: a, total: 50000 }], vat_amount: 6300 },
      { lines: [{ sale_id: a, total: 50000 }, { sale_id: a, total: 50000 }], vat_amount: 6300 },
      { lines: [{ sale_id: a, total: 50000 }, { sale_id: invoice.id, total: 50000 }], vat_amount: 6300 },
    ];
    for (const fields of wrong) expect((await change(invoice.id, fields)).status).toBe(400);
  });
});

describe("The printed tax invoice", () => {
  it("has the adjusted amounts, and is no receipt for money that did not come in", async () => {
    const { invoice } = await sold(53500);
    const before = await print(invoice.id);
    expect(before).toContain("53,500.00");

    const { history } = await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    const after = await print(invoice.id);
    for (const part of ["52,000.00", "3,640.00", "55,640.00", "ห้าหมื่นห้าพันหกร้อยสี่สิบบาทถ้วน", `ปรับยอดตามรายการเลขที่ ${history[0].adjustment_number}`]) {
      expect(after).toContain(part);
    }
    expect(after).not.toMatch(/53,500\.00|ใบเสร็จรับเงิน|ชำระ/);

    // Taken back, it is the paper it was
    await owner.done("POST", `/tax-invoices/${invoice.id}/adjustments/${history[0].id}/reverse`, { reason: "ปรับผิดใบ" });
    expect(await print(invoice.id)).toBe(before);
  });

  it("opens for who reads finance, also without the payments screen", async () => {
    const { invoice } = await sold();
    expect((await owner.page(`/payments/invoices/${invoice.id}/print`)).status).toBe(200);
    expect((await shop.viewer.page(`/payments/invoices/${invoice.id}/print`)).status).toBe(403);
  });

  it("leaves the customer's receipt at the money that came in", async () => {
    const { invoice, sale } = await sold(53500);
    const payment = await prisma.payment.findFirstOrThrow({ where: { saleId: sale.id } });
    const { data: receipt } = await shop.staff.done("POST", "/receipts", { payment_ids: [payment.id] });
    await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    const paper = text((await shop.staff.page(`/receipts/${receipt.id}/print`)).html);
    expect(paper).toContain("53,500.00");
    expect(paper).not.toContain("55,640.00");
    expect((await invoiceOf(invoice.id)).receipt).toMatchObject({ receipt_number: receipt.receipt_number });
  });
});

describe("The list of tax invoices", () => {
  it("adds up a day and a month, and finds the adjusted ones and those that no longer agree", async () => {
    const first = await sold(53500, "นายหนึ่ง");
    const second = await sold(42800, "นายสอง");
    const third = await sold(32100, "นายสาม");
    // Last month's stays out
    const old = await sold(10700, "นายเก่า");
    await prisma.taxInvoice.update({ where: { id: old.invoice.id }, data: { issuedAt: new Date(Date.parse(`${today.slice(0, 7)}-01T00:00:00+07:00`) - 1) } });

    await adjusted(first.invoice.id, { amount: 52000, vat_amount: 3640 });
    const { history } = await adjusted(second.invoice.id, { amount: 30000, vat_amount: 2100 });
    await owner.done("POST", `/tax-invoices/${second.invoice.id}/adjustments/${history[0].id}/reverse`, { reason: "ปรับผิดใบ" });

    const list = await owner.done("GET", `/tax-invoices?${month}`);
    expect(list.data.map((i: any) => i.customer.name)).toEqual(["นายสาม", "นายสอง", "นายหนึ่ง"]);
    expect(list.summary).toEqual({
      count: 3,
      adjusted: 2,
      differing: 1,
      issued: figures(120000, 8400),
      current: figures(122000, 8540),
      difference: figures(2000, 140),
    });
    expect(list.days).toEqual([expect.objectContaining({ date: today, count: 3, current: figures(122000, 8540) })]);

    const found = async (query: string) => (await owner.done("GET", `/tax-invoices?${oneDay}&${query}`)).data.map((i: any) => i.customer.name);
    expect(await found("state=adjusted")).toEqual(["นายสอง", "นายหนึ่ง"]);
    expect(await found("state=differs")).toEqual(["นายหนึ่ง"]);
    expect(await found(`q=${third.motorcycle.chassisNumber.slice(-8)}`)).toEqual(["นายสาม"]);
    expect(await found(`q=${encodeURIComponent("นายสอง")}`)).toEqual(["นายสอง"]);
    expect(await found(`q=${third.invoice.invoiceNumber}`)).toEqual(["นายสาม"]);

    const paged = await owner.done("GET", `/tax-invoices?${month}&page=2&limit=2`);
    expect(paged.data).toHaveLength(1);
    // Of everything, not of the page
    expect(paged.summary.count).toBe(3);

    expect((await owner.call("GET", "/tax-invoices?from=2026-01-01&to=2026-03-01")).status).toBe(400);
    expect((await owner.call("GET", "/tax-invoices")).status).toBe(400);
  });

  it("goes with every adjustment on its own, by category", async () => {
    const { data: other } = await owner.done("POST", "/invoice-categories", { name: "ส่วนลดท้ายบิล" });
    const { invoice } = await sold(53500, "นายหนึ่ง");
    await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    await adjusted(invoice.id, { amount: 51000, vat_amount: 3570, category_id: other.id, reason: "ลดท้ายบิล" });

    const list = await owner.done("GET", `/tax-invoices/adjustments?${oneDay}`);
    expect(list.total).toBe(2);
    expect(list.data[0]).toMatchObject({
      invoice: { id: invoice.id, invoice_number: invoice.invoiceNumber, date: today, customer: { name: "นายหนึ่ง" } },
      category: { name: "ส่วนลดท้ายบิล" },
      reason: "ลดท้ายบิล",
      created_by: { name: "เจ้าของร้าน" },
    });
    expect(list.by_category).toEqual(
      expect.arrayContaining([
        { category: { id: wrongPrice.id, name: "ค่ารถบันทึกผิด" }, count: 1, difference: figures(2000, 140) },
        { category: { id: other.id, name: "ส่วนลดท้ายบิล" }, count: 1, difference: figures(-1000, -70) },
      ])
    );
    const only = await owner.done("GET", `/tax-invoices/adjustments?${oneDay}&category_id=${other.id}`);
    expect([only.total, only.by_category.length]).toEqual([1, 2]);
    expect((await owner.done("GET", `/tax-invoices/adjustments?${oneDay}&q=${encodeURIComponent("ลดท้าย")}`)).total).toBe(1);
  });
});

describe("Categories", () => {
  const save = (id: string, fields: object) => owner.call("PUT", `/invoice-categories/${id}`, { name: "ค่ารถบันทึกผิด", active: true, is_default: true, ...fields });

  it("can be renamed, also when used: old records follow", async () => {
    const { invoice } = await sold();
    await adjusted(invoice.id, { amount: 1000, vat_amount: 70 });
    expect((await save(wrongPrice.id, { name: "  แก้ราคารถ  " })).body.data).toMatchObject({ name: "แก้ราคารถ", is_default: true, used: 1 });
    expect((await invoiceOf(invoice.id)).history[0].category.name).toBe("แก้ราคารถ");
  });

  it("always have one default that is open", async () => {
    expect((await save(wrongPrice.id, { active: false })).status).toBe(409);
    expect((await save(wrongPrice.id, { is_default: false })).status).toBe(409);
    expect((await owner.call("DELETE", `/invoice-categories/${wrongPrice.id}`)).status).toBe(409);
    expect((await owner.call("POST", "/invoice-categories", { name: "ปิดไว้", active: false, is_default: true })).status).toBe(400);

    const { data: other } = await owner.done("POST", "/invoice-categories", { name: "อื่นๆ", is_default: true });
    const { data } = await owner.done("GET", "/invoice-categories");
    expect(data.filter((c: any) => c.is_default).map((c: any) => c.id)).toEqual([other.id]);
    expect((await owner.call("POST", "/invoice-categories", { name: "อื่นๆ" })).status).toBe(409);
  });

  it("are closed once used, and take no new adjustments then", async () => {
    const { data: other } = await owner.done("POST", "/invoice-categories", { name: "ใช้แล้ว" });
    const { data: unused } = await owner.done("POST", "/invoice-categories", { name: "ไม่เคยใช้" });
    const { invoice } = await sold();
    await adjusted(invoice.id, { amount: 1000, vat_amount: 70, category_id: other.id });
    expect((await owner.call("DELETE", `/invoice-categories/${other.id}`)).status).toBe(409);
    expect((await owner.call("DELETE", `/invoice-categories/${unused.id}`)).status).toBe(200);

    expect((await save(other.id, { name: "ใช้แล้ว", active: false, is_default: false })).status).toBe(200);
    const refused = await change(invoice.id, { amount: 2000, vat_amount: 140, category_id: other.id });
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("ปิดใช้หมวด");
  });
});

describe("Reports", () => {
  const vat = async () => (await owner.done("GET", `/reports/sales_vat?${month}`)).data;

  it("count the adjusted amounts, and list every adjustment under its category", async () => {
    const { invoice } = await sold(53500, "นายหนึ่ง");
    await sold(42800, "นายสอง");
    expect((await vat()).sheets).toHaveLength(1);

    const { history } = await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    const { sheets, checks } = await vat();
    expect(sheets.map((s: any) => s.tab)).toEqual(["ใบกำกับภาษีขาย", "การปรับยอด"]);
    expect(cells(sheets[0], "total")).toEqual([["92,000.00", "6,440.00", "98,440.00", ""]]);
    expect(cells(sheets[0]).find((c) => c[2] === invoice.invoiceNumber)!.slice(6)).toEqual([
      "52,000.00", "3,640.00", "55,640.00", "ค่ารถ, ปรับยอด +2,140.00",
    ]);

    const [, list] = sheets;
    expect(list.rows[0]).toEqual({ kind: "group", text: "หมวด ค่ารถบันทึกผิด" });
    expect(cells(list)).toEqual([
      [
        `${history[0].adjustment_number}\n${asRead(today)}`, asRead(today), invoice.invoiceNumber, "นายหนึ่ง",
        "53,500.00", "55,640.00", "+2,000.00", "+140.00", "+2,140.00", "53,500.00", "บันทึกราคารถผิด\nโดย เจ้าของร้าน",
      ],
    ]);
    expect(list.summary.map((s: any) => s.value)).toEqual(["96,300.00 บาท", "+2,140.00 บาท", "98,440.00 บาท"]);
    expect(checks.join()).toContain(`${invoice.invoiceNumber} (จริง 53,500.00)`);
  });

  it("print the month's invoices for the accounting office only behind the list of adjustments", async () => {
    const { invoice } = await sold(53500, "นายหนึ่ง");
    const other = await sold(42800, "นายสอง");
    await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    await sold(32100, "ยกเลิกแล้ว");

    const { status, html } = await owner.page(`/reports/sales-invoices/print?${month}&now=1`);
    expect(status).toBe(200);
    expect(html).toContain("data-print-now");
    const [reports, papers] = html.split('<div class="papers">');
    expect(text(reports!)).toMatch(/รายงานภาษีขาย[\s\S]*รายการปรับยอดใบกำกับภาษีขาย[\s\S]*บันทึกราคารถผิด/);
    // A sheet for each invoice, in the order of the report, with today's amounts
    expect(papers!.match(/class="sheet"/g)).toHaveLength(3);
    const said = text(papers!);
    expect(said.indexOf(invoice.invoiceNumber)).toBeLessThan(said.indexOf(other.invoice.invoiceNumber));
    expect(said).toContain("55,640.00");

    // Not for who may not read finance, and an empty month has the report alone
    expect((await shop.staff.page(`/reports/sales-invoices/print?${month}`)).status).toBe(403);
    const empty = await owner.page("/reports/sales-invoices/print?from=2020-01-01&to=2020-01-31");
    expect(empty.status).toBe(200);
    expect(text(empty.html)).toContain("ไม่มีใบกำกับภาษีขายในเดือนนี้");
  });

  it("leave what an adjustment does out of the cash report", async () => {
    const { invoice } = await sold(53500);
    const read = async () => (await shop.manager.done("GET", `/reports/daily_cash_flow?${oneDay}`)).data.sheets;
    const before = await read();
    await adjusted(invoice.id, { amount: 52000, vat_amount: 3640 });
    expect(await read()).toEqual(before);
  });
});

describe("The log", () => {
  it("names the invoice of an adjustment", async () => {
    const { invoice } = await sold();
    await adjusted(invoice.id, { amount: 1000, vat_amount: 70 });
    await expect
      .poll(async () => (await prisma.auditLog.findFirst({ where: { userId: owner.id, entity: "tax-invoices" } }))?.summary)
      .toBe(`ปรับยอดใบกำกับภาษีขาย · ${invoice.invoiceNumber}`);
  });
});
