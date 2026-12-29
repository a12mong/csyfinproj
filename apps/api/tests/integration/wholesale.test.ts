import { beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { bikes, openShop, type Shop } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

const DAY = 86_400_000;
const daysFrom = (n: number) => new Date(Date.parse(`${todayIso()}T00:00:00Z`) + n * DAY);
const iso = (d: Date) => d.toISOString().slice(0, 10);

let shop: Shop;
let dealer: { id: string };
beforeEach(async () => {
  shop = await openShop();
  dealer = await factories.createCustomer({ name: "ร้านย่อยต่างอำเภอ" });
});

async function sellWholesale(prices: number[], extra: Record<string, unknown> = {}) {
  const motorcycles = await bikes(prices.length);
  const { data } = await shop.staff.done("POST", "/wholesale-bills", {
    customer_id: dealer.id,
    motorcycles: motorcycles.map((m, i) => ({ id: m.id, price: prices[i] })),
    ...extra,
  });
  return { bill: data, motorcycles };
}
const billOf = async (id: string) => (await shop.staff.done("GET", `/wholesale-bills/${id}`)).data;
const statusOf = async (id: string) => (await prisma.motorcycle.findUniqueOrThrow({ where: { id } })).status;
const makeOverdue = (id: string, days: number) =>
  prisma.wholesaleBill.update({
    where: { id },
    data: { billDate: daysFrom(-days - 30), dueDate: daysFrom(-days) },
  });

describe("Wholesale bills", () => {
  it("sells several motorcycles on one bill, on credit", async () => {
    const { bill, motorcycles } = await sellWholesale([42000, 43500.5, 45000], { credit_days: 45, notes: "ส่งที่ร้าน" });

    expect(bill.bill_number).toMatch(/^\d{4}S-\d{4}$/);
    expect(bill).toMatchObject({
      status: "open",
      credit_days: 45,
      bill_date: todayIso(),
      due_date: iso(daysFrom(45)),
      days_left: 45,
      total: 130500.5,
      approved: 0,
      outstanding: 130500.5,
    });
    // As they were chosen, one sale each
    expect(bill.bikes.map((b: any) => b.motorcycle.id)).toEqual(motorcycles.map((m) => m.id));
    for (const m of motorcycles) expect(await statusOf(m.id)).toBe("sold");
    const sales = await prisma.sale.findMany({ where: { wholesaleBillId: bill.id } });
    expect(sales.every((s) => s.paymentMethod === "wholesale" && s.status === "active")).toBe(true);
    // On credit: no money is expected in the drawer or for approval
    expect(await prisma.payment.count()).toBe(0);

    const { data: listed } = await shop.staff.done("GET", "/sales?payment_method=wholesale");
    expect(listed).toHaveLength(3);
    expect(listed[0].wholesaleBill.billNumber).toBe(bill.bill_number);
  });

  it("takes the credit days from the settings when the bill doesn't say", async () => {
    await shop.admin.done("PUT", "/settings/wholesale_credit_days", { value: "60" });
    try {
      expect((await sellWholesale([40000])).bill.credit_days).toBe(60);
      expect((await shop.staff.done("GET", "/wholesale-bills")).default_credit_days).toBe(60);
      expect((await shop.admin.call("PUT", "/settings/wholesale_credit_days", { value: "400" })).status).toBe(400);
    } finally {
      await prisma.systemSetting.deleteMany({ where: { key: "wholesale_credit_days" } });
    }
  });

  it("is paid bit by bit and closes with the last approved money", async () => {
    const { bill } = await sellWholesale([40000, 41000]);
    const first = await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 50000 });
    expect(first.status).toBe(201);
    expect(await billOf(bill.id)).toMatchObject({ approved: 0, pending: 50000, outstanding: 31000, status: "open" });

    // More than is left, also counting money that waits
    expect((await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 31000.01 })).status).toBe(400);
    const second = await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 31000, payment_channel: "bank_transfer" }, true);
    expect(second.status).toBe(201);
    expect((await shop.staff.verify(first.body.data.id)).status).toBe(403);
    expect((await shop.manager.verify(first.body.data.id)).status).toBe(200);
    expect((await billOf(bill.id)).status).toBe("open");
    expect((await shop.manager.verify(second.body.data.id)).status).toBe(200);

    expect(await billOf(bill.id)).toMatchObject({ status: "paid", approved: 81000, outstanding: 0, days_left: null });
    const sales = await prisma.sale.findMany({ where: { wholesaleBillId: bill.id } });
    expect(sales.map((s) => s.status)).toEqual(["completed", "completed"]);
    // The bill's one tax invoice is made on request, and nobody is told anything
    expect(await prisma.taxInvoice.count()).toBe(0);
    expect(await prisma.notificationLog.count()).toBe(0);
    expect((await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 1 })).status).toBe(409);
  });

  it("takes money on the spot, with its receipt", async () => {
    const { data: deposit } = await shop.staff.done("POST", "/deposits", { kind: "booking", customer_id: dealer.id, amount: 5000, wanted: "2 คัน" });
    const [a, b] = await bikes(2);
    const body = {
      customer_id: dealer.id,
      motorcycles: [{ id: a!.id, price: 40000 }, { id: b!.id, price: 41000 }],
      deposits: [{ id: deposit.id }],
      paid_now: 20000,
      payment_channel: "bank_transfer",
      issue_receipt: true,
    };
    expect((await shop.staff.call("POST", "/wholesale-bills", body)).status).toBe(400);
    expect((await shop.staff.call("POST", "/wholesale-bills", { ...body, payment_channel: "cash", paid_now: 76000.01 })).status).toBe(400);
    const { status, body: json } = await shop.staff.withSlip("/wholesale-bills", body);
    expect(status).toBe(201);
    expect(json.data).toMatchObject({ total: 81000, pending: 25000, outstanding: 56000 });
    expect(json.receipt.total_amount).toBe(20000);
    const { data: receipt } = await shop.staff.done("GET", `/receipts/${json.receipt.id}`);
    expect(receipt.lines.map((l: any) => l.amount)).toEqual([25000, -5000]);
    expect((await shop.staff.page(`/receipts/${receipt.id}/print`)).html).toContain("คงค้างตามบิล 56,000.00");
  });

  it("owes the money again when a payment is rejected", async () => {
    const { bill } = await sellWholesale([40000]);
    const paid = await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 40000 });
    expect((await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 1 })).status).toBe(422);
    expect((await shop.manager.verify(paid.body.data.id, false, { notes: "เงินไม่ครบ" })).status).toBe(200);
    expect(await billOf(bill.id)).toMatchObject({ outstanding: 40000, pending: 0, status: "open" });
  });

  it("sells a motorcycle once, whoever is first", async () => {
    const [bike] = await bikes(1);
    const body = { customer_id: dealer.id, motorcycles: [{ id: bike!.id, price: 40000 }] };
    const results = await parallel(4, () => shop.staff.call("POST", "/wholesale-bills", body));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(await prisma.wholesaleBill.count()).toBe(1);
  });

  it("gives bills made at the same moment different numbers", async () => {
    const all = await bikes(5);
    const results = await parallel(5, (i) =>
      shop.staff.call("POST", "/wholesale-bills", { customer_id: dealer.id, motorcycles: [{ id: all[i]!.id, price: 40000 }] })
    );
    expect(results.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(new Set(results.map((r) => r.body.data.bill_number)).size).toBe(5);
  });

  it("refuses what makes no sense", async () => {
    const [bike, unread] = [await factories.createMotorcycle(), await factories.createMotorcycle({ engineNumber: null })];
    const finance = await factories.createCustomer({ type: "finance" });
    const post = (body: unknown, who = shop.staff) => who.call("POST", "/wholesale-bills", body);
    const line = { id: bike.id, price: 40000 };
    expect((await post({ customer_id: dealer.id, motorcycles: [] })).body.error).toBe("กรุณาเลือกรถอย่างน้อย 1 คัน");
    expect((await post({ customer_id: dealer.id, motorcycles: [line, line] })).status).toBe(400);
    expect((await post({ customer_id: dealer.id, motorcycles: [{ ...line, price: 0 }] })).status).toBe(400);
    expect((await post({ customer_id: dealer.id, motorcycles: [line], credit_days: 366 })).status).toBe(400);
    expect((await post({ customer_id: finance.id, motorcycles: [line] })).status).toBe(400);
    expect((await post({ customer_id: dealer.id, motorcycles: [line] }, shop.viewer)).status).toBe(403);
    // One of them can't be sold: none is
    const both = await post({ customer_id: dealer.id, motorcycles: [line, { id: unread.id, price: 1 }] });
    expect(both.status).toBe(409);
    expect(both.body.error).toContain("ยังไม่มีเลขเครื่องยนต์");
    expect(await statusOf(bike.id)).toBe("in_stock");
  });

  it("lists what is owed, the most urgent first", async () => {
    const late = (await sellWholesale([40000])).bill;
    const soon = (await sellWholesale([30000], { credit_days: 5 })).bill;
    const later = (await sellWholesale([20000], { credit_days: 60 })).bill;
    await makeOverdue(late.id, 3);
    const paid = await shop.staff.pay({ wholesale_bill_id: late.id, amount: 15000 });
    await shop.manager.verify(paid.body.data.id);
    expect((await shop.staff.pay({ wholesale_bill_id: soon.id, amount: 4000 })).status).toBe(201);

    const open = await shop.staff.done("GET", "/wholesale-bills");
    expect(open.data.map((b: any) => b.id)).toEqual([late.id, soon.id, later.id]);
    expect(open.data[0]).toMatchObject({ days_overdue: 3, days_left: -3 });
    expect(open.summary).toEqual({
      open: { count: 3, amount: 71000, pending: 4000 },
      overdue: { count: 1, amount: 25000, pending: 0 },
      due_soon: { count: 1, amount: 26000, pending: 4000 },
    });
    const only = async (query: string) => (await shop.staff.done("GET", `/wholesale-bills?${query}`)).data.map((b: any) => b.id);
    expect(await only("state=overdue")).toEqual([late.id]);
    expect(await only(`q=${soon.bikes[0].motorcycle.chassis_number}`)).toEqual([soon.id]);
    expect(await only(`q=${later.bill_number}`)).toEqual([later.id]);
    expect(await only("state=paid")).toEqual([]);
  });

  it("changes the credit days and the note while it is open", async () => {
    const { bill } = await sellWholesale([40000]);
    const { data } = await shop.staff.done("PATCH", `/wholesale-bills/${bill.id}`, { credit_days: 60, notes: " เลื่อนให้ " });
    expect(data).toMatchObject({ credit_days: 60, due_date: iso(daysFrom(60)), notes: "เลื่อนให้" });
    await prisma.wholesaleBill.update({ where: { id: bill.id }, data: { status: "paid" } });
    expect((await shop.staff.call("PATCH", `/wholesale-bills/${bill.id}`, { credit_days: 30 })).status).toBe(409);
  });

  it("takes one motorcycle off the bill, also from the sale's own page", async () => {
    const { bill, motorcycles } = await sellWholesale([40000, 41000, 42000]);
    const cancel = (sale_ids: string[]) =>
      shop.staff.call("POST", `/wholesale-bills/${bill.id}/cancel`, { sale_ids, reason: "ร้านคืนรถ" });
    const [a, b] = bill.bikes;
    const { body } = await cancel([a.sale_id]);
    expect(body.data).toMatchObject({ total: 83000, status: "open" });
    expect(await statusOf(motorcycles[0]!.id)).toBe("in_stock");
    expect((await cancel([a.sale_id])).status).toBe(409);

    const fromSale = await shop.staff.call("PATCH", `/sales/${b.sale_id}`, { status: "cancelled", cancel_reason: "คืนอีกคัน" });
    expect(fromSale.status).toBe(200);
    expect(fromSale.body.data).toMatchObject({ status: "cancelled" });
    expect(await billOf(bill.id)).toMatchObject({ total: 42000 });
    // Its status otherwise follows the bill
    const last = bill.bikes[2].sale_id;
    expect((await shop.staff.call("PATCH", `/sales/${last}`, { status: "completed" })).status).toBe(409);
  });

  it("doesn't take off more than the money already received allows, and closes when the rest is paid", async () => {
    const { bill } = await sellWholesale([40000, 41000]);
    const paid = await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 41000 });
    const cancel = (sale: any, who = shop.staff) =>
      who.call("POST", `/wholesale-bills/${bill.id}/cancel`, { sale_ids: [sale.sale_id], reason: "ร้านคืนรถ" });
    // 40,000 would be left, and 41,000 is recorded
    expect((await cancel(bill.bikes[1])).status).toBe(409);
    await shop.manager.verify(paid.body.data.id);
    expect((await cancel(bill.bikes[0])).status).toBe(403);
    expect((await cancel(bill.bikes[0], shop.admin)).status).toBe(200);
    expect(await billOf(bill.id)).toMatchObject({ status: "paid", total: 41000, outstanding: 0 });
  });

  it("cancels the whole bill: motorcycles back, waiting money rejected, its receipt void", async () => {
    const { bill, motorcycles } = await sellWholesale([40000, 41000]);
    const paid = await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 10000 });
    const receipt = (await shop.staff.done("POST", "/receipts", { payment_ids: [paid.body.data.id] })).data;
    const { data } = await shop.staff.done("POST", `/wholesale-bills/${bill.id}/cancel`, { reason: "ร้านไม่เอาแล้ว" });
    expect(data.status).toBe("cancelled");
    expect(data.notes).toContain("ร้านไม่เอาแล้ว");
    expect(data.payments[0].state).toBe("rejected");
    for (const m of motorcycles) expect(await statusOf(m.id)).toBe("in_stock");
    expect((await prisma.receipt.findUniqueOrThrow({ where: { id: receipt.id } })).voidedAt).not.toBeNull();
    expect((await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 1 })).status).toBe(409);
    expect((await shop.staff.call("POST", `/wholesale-bills/${bill.id}/cancel`, { reason: "อีกครั้ง" })).status).toBe(409);
  });

  it("makes one tax invoice for the whole bill when asked", async () => {
    const { bill } = await sellWholesale([53500, 53500]);
    expect((await shop.staff.call("POST", `/wholesale-bills/${bill.id}/tax-invoice`)).status).toBe(403);
    const results = await parallel(3, () => shop.manager.call("POST", `/wholesale-bills/${bill.id}/tax-invoice`));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const invoices = await prisma.taxInvoice.findMany();
    expect(invoices).toHaveLength(1);
    expect(invoices[0]).toMatchObject({ type: "wholesale", wholesaleBillId: bill.id, customerId: dealer.id });
    expect([Number(invoices[0]!.amount), Number(invoices[0]!.vatAmount)]).toEqual([100000, 7000]);

    const { html } = await shop.staff.page(`/payments/invoices/${invoices[0]!.id}/print`);
    for (const b of bill.bikes) expect(html).toContain(b.motorcycle.chassis_number);
    for (const text of [bill.bill_number, "53,500.00", "107,000.00", "7,000.00", "copies=separate"]) expect(html).toContain(text);
    expect(html.match(/class="sheet/g)).toHaveLength(1);
    const apart = await shop.staff.page(`/payments/invoices/${invoices[0]!.id}/print?copies=separate`);
    expect(apart.html.match(/class="sheet/g)).toHaveLength(2);

    // The invoice is for everything on the bill
    const partly = { sale_ids: [bill.bikes[0].sale_id], reason: "คืนรถ" };
    expect((await shop.admin.call("POST", `/wholesale-bills/${bill.id}/cancel`, partly)).status).toBe(409);
    expect((await shop.staff.call("POST", `/wholesale-bills/${bill.id}/cancel`, { reason: "คืนรถ" })).status).toBe(403);
    expect((await shop.admin.call("POST", `/wholesale-bills/${bill.id}/cancel`, { reason: "คืนรถ" })).status).toBe(200);
    // Printed again it still says what was sold
    expect((await shop.staff.page(`/payments/invoices/${invoices[0]!.id}/print`)).html).toContain("2 คัน");
  });

  it("prints the bill with its motorcycles and due date", async () => {
    const { bill } = await sellWholesale([40000, 41000]);
    await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 1000 });
    const { status, html } = await shop.staff.page(`/wholesale-bills/${bill.id}/print`);
    expect(status).toBe(200);
    for (const text of [bill.bill_number, "ร้านย่อยต่างอำเภอ", "81,000.00", "แปดหมื่นหนึ่งพันบาทถ้วน", "คงค้าง 80,000.00", "สำเนา"]) {
      expect(html).toContain(text);
    }
    expect((await shop.viewer.page(`/wholesale-bills/${bill.id}/print`)).status).toBe(403);
  });

  it("shows its payments under the bill on the payments screen", async () => {
    const { bill } = await sellWholesale([40000, 41000]);
    await shop.staff.pay({ wholesale_bill_id: bill.id, amount: 5000 });
    const bills = await shop.staff.done("GET", "/payments/bills?verified=false&kind=wholesale");
    expect(bills.counts).toEqual({ all: 1, sale: 0, contract: 0, wholesale: 1, deposit: 0, promotion: 0 });
    expect(bills.data[0]).toMatchObject({
      kind: "wholesale",
      wholesale: { billNumber: bill.bill_number, total: 81000, pending: 5000, outstanding: 76000, customer: { id: dealer.id } },
      payments: [{ purpose: "wholesale", amount: "5000" }],
    });
    expect(bills.data[0].wholesale.sales).toHaveLength(2);
    expect((await shop.staff.done("GET", `/payments/bills?q=${bill.bill_number}`)).total).toBe(1);
  });
});
