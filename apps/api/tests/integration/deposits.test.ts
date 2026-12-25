import { beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { bikes, openShop, worker, type Shop, type Worker } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

let shop: Shop;
let customer: { id: string; name: string };
let bike: { id: string };
beforeEach(async () => {
  shop = await openShop();
  customer = await factories.createCustomer({ name: "ลูกค้าจองรถ" });
  bike = await factories.createMotorcycle();
});

const bikeStatus = async (id = bike.id) => (await prisma.motorcycle.findUniqueOrThrow({ where: { id } })).status;
const depositOf = async (id: string) => (await shop.staff.done("GET", `/deposits/${id}`)).data;

async function book(amount = 2000, extra: Record<string, unknown> = {}, who: Worker = shop.staff) {
  const body = { kind: "booking", customer_id: customer.id, amount, motorcycle_id: bike.id, ...extra };
  return (await who.done("POST", "/deposits", body)).data;
}
const approveIncoming = async (deposit: any) => {
  for (const m of deposit.movements.filter((m: any) => m.type === "received" && m.state === "pending")) {
    expect((await shop.manager.verify(m.id)).status).toBe(200);
  }
};
const sell = (extra: Record<string, unknown> = {}, who: Worker = shop.staff) =>
  who.call("POST", "/sales", {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: bike.id,
    total_price: 50000,
    payment_method: "cash",
    ...extra,
  });
const paymentsOf = async (saleId: string) =>
  (await prisma.payment.findMany({ where: { saleId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((p) => ({
    ...p,
    amount: Number(p.amount),
  }));

describe("Booking deposits", () => {
  it("holds the motorcycle and waits for approval like any money", async () => {
    const deposit = await book(2000, { notes: "มารับวันเสาร์" });
    expect(deposit.deposit_number).toMatch(/^\d{4}F-\d{4}$/);
    expect(deposit).toMatchObject({
      status: "open",
      kind: "booking",
      received: 2000,
      pending: 2000,
      used: 0,
      balance: 2000,
      motorcycle: { id: bike.id, status: "reserved" },
      movements: [{ type: "received", amount: 2000, channel: "cash", state: "pending", date: todayIso() }],
    });
    expect(await bikeStatus()).toBe("reserved");

    await approveIncoming(deposit);
    expect(await depositOf(deposit.id)).toMatchObject({ pending: 0, balance: 2000 });
    // Not a sale yet, and the customer is told nothing by itself
    expect(await prisma.taxInvoice.count()).toBe(0);
    expect(await prisma.notificationLog.count()).toBe(0);
  });

  it("can wait for a motorcycle that isn't in stock yet", async () => {
    const missing = await shop.staff.call("POST", "/deposits", { kind: "booking", customer_id: customer.id, amount: 500 });
    expect(missing.status).toBe(400);
    const deposit = await book(500, { motorcycle_id: undefined, wanted: "Fino สีแดง" });
    expect(deposit).toMatchObject({ motorcycle: null, wanted: "Fino สีแดง" });

    const { data } = await shop.staff.done("PATCH", `/deposits/${deposit.id}`, { motorcycle_id: bike.id });
    expect(data.motorcycle.id).toBe(bike.id);
    expect(await bikeStatus()).toBe("reserved");
    const [other] = await bikes(1);
    await shop.staff.done("PATCH", `/deposits/${deposit.id}`, { motorcycle_id: other!.id });
    expect([await bikeStatus(), await bikeStatus(other!.id)]).toEqual(["in_stock", "reserved"]);
  });

  it("holds a motorcycle for one customer only", async () => {
    const others = [customer, await factories.createCustomer(), await factories.createCustomer()];
    const results = await parallel(3, (i) =>
      shop.staff.call("POST", "/deposits", { kind: "booking", customer_id: others[i]!.id, amount: 1000, motorcycle_id: bike.id })
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409]);

    const holder = (await prisma.customerDeposit.findFirstOrThrow()).customerId;
    const stranger = others.find((c) => c.id !== holder)!;
    const sale = await sell({ invoice_customer_id: stranger.id, buyer_customer_id: stranger.id });
    expect(sale.status).toBe(409);
    expect(sale.body.error).toContain("จองไว้");
    const bill = { customer_id: stranger.id, motorcycles: [{ id: bike.id, price: 40000 }] };
    expect((await shop.staff.call("POST", "/wholesale-bills", bill)).status).toBe(409);
    expect(await bikeStatus()).toBe("reserved");
  });

  it("holds it for one customer also when a booking moves to it at that moment", async () => {
    for (let i = 0; i < 4; i++) {
      const [first, wanted] = await bikes(2);
      const moving = await book(1000, { motorcycle_id: first!.id });
      const other = await factories.createCustomer({ name: `อีกคน ${i}` });
      await Promise.all([
        shop.staff.call("PATCH", `/deposits/${moving.id}`, { motorcycle_id: wanted!.id }),
        shop.staff.call("POST", "/deposits", { kind: "booking", customer_id: other.id, amount: 500, motorcycle_id: wanted!.id }),
      ]);
      expect(await prisma.customerDeposit.count({ where: { motorcycleId: wanted!.id, closedAt: null } })).toBe(1);
    }
  });

  it("needs a slip for a transfer", async () => {
    const body = { kind: "booking", customer_id: customer.id, amount: 2000, motorcycle_id: bike.id, payment_channel: "bank_transfer" };
    expect((await shop.staff.call("POST", "/deposits", body)).status).toBe(400);
    const { status, body: json } = await shop.staff.withSlip("/deposits", body);
    expect(status).toBe(201);
    expect(json.data.movements[0]).toMatchObject({ channel: "bank_transfer" });
    expect(json.data.movements[0].slip_image_url).toMatch(/^\/uploads\//);
  });

  it("comes off the price of a cash sale", async () => {
    const deposit = await book(2000);
    const sale = await sell({ deposits: [{ id: deposit.id }] });
    expect(sale.status).toBe(201);
    const payments = await paymentsOf(sale.body.data.id);
    expect(payments).toMatchObject([
      { amount: 2000, paymentChannel: "deposit", purpose: "motorcycle", verified: false },
      { amount: 48000, paymentChannel: "cash", purpose: "motorcycle", verified: false },
    ]);
    expect(await depositOf(deposit.id)).toMatchObject({ status: "closed", balance: 0, used: 2000 });
    expect(await bikeStatus()).toBe("sold");

    // The deposit's own money comes first, and the payments screen can say so
    const depositOnBill = async () => {
      const { data } = await shop.manager.done("GET", "/payments/bills?kind=sale");
      return data[0].payments.find((p: any) => p.id === payments[0]!.id).deposit;
    };
    const { id, deposit_number: depositNumber } = deposit;
    expect(await depositOnBill()).toEqual({ id, depositNumber, waiting: true });
    const early = await shop.manager.verify(payments[0]!.id);
    expect(early.status).toBe(409);
    expect(early.body.error).toContain(depositNumber);
    await approveIncoming(await depositOf(deposit.id));
    expect(await depositOnBill()).toEqual({ id, depositNumber, waiting: false });
    expect((await shop.manager.verify(payments[0]!.id)).status).toBe(200);
    expect((await shop.manager.verify(payments[1]!.id)).status).toBe(200);

    const { data: detail } = await shop.staff.done("GET", `/sales/${sale.body.data.id}`);
    expect(detail.receivables).toMatchObject([{ purpose: "motorcycle", expected: 50000, approved: 50000, outstanding: 0 }]);
    // VAT on the whole price, once
    const invoices = await prisma.taxInvoice.findMany();
    expect(invoices.reduce((sum, i) => sum + Number(i.totalAmount), 0)).toBe(50000);
  });

  it("is approved with an admin's own cash sale, once its money is", async () => {
    const waiting = await book(2000);
    const first = await sell({ deposits: [{ id: waiting.id }] }, shop.admin);
    expect(first.body.data.cashApproved).toBe(false);
    expect((await paymentsOf(first.body.data.id)).map((p) => p.verified)).toEqual([false, true]);

    bike = await factories.createMotorcycle();
    const deposit = await book(3000);
    await approveIncoming(deposit);
    const second = await sell({ deposits: [{ id: deposit.id }] }, shop.admin);
    expect(second.body.data.cashApproved).toBe(true);
    expect((await paymentsOf(second.body.data.id)).map((p) => p.verified)).toEqual([true, true]);
  });

  it("comes off the down payment, and one can pay all of it", async () => {
    const deposit = await book(5000);
    const sale = await sell({ payment_method: "installment", down_payment: 5000, deposits: [{ id: deposit.id }] });
    expect(sale.status).toBe(201);
    expect(await paymentsOf(sale.body.data.id)).toMatchObject([
      { amount: 5000, paymentChannel: "deposit", purpose: "down_payment" },
    ]);
  });

  it("can be used for part of it, and never for more than there is", async () => {
    const deposit = await book(3000);
    const use = (amount: number, down = 5000) =>
      sell({ payment_method: "installment", down_payment: down, deposits: [{ id: deposit.id, amount }] });
    expect((await use(3000.01)).status).toBe(409);
    expect((await use(2000, 1500)).status).toBe(400);
    expect((await use(1000)).status).toBe(201);
    expect(await depositOf(deposit.id)).toMatchObject({ status: "open", balance: 2000 });

    const stranger = await factories.createCustomer();
    bike = await factories.createMotorcycle();
    const theirs = await sell({ invoice_customer_id: stranger.id, buyer_customer_id: stranger.id, deposits: [{ id: deposit.id }] });
    expect(theirs.status).toBe(409);
    expect(await bikeStatus()).toBe("in_stock");
  });

  it("is used once when two sales want it at the same moment", async () => {
    const [a, b] = await bikes(2);
    const deposit = await book(2000, { motorcycle_id: undefined, wanted: "คันไหนก็ได้" });
    const results = await parallel(2, (i) => sell({ motorcycle_id: [a, b][i]!.id, deposits: [{ id: deposit.id, amount: 2000 }] }));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await depositOf(deposit.id)).toMatchObject({ balance: 0, used: 2000 });
  });

  it("comes back with its motorcycle when the sale is cancelled", async () => {
    const deposit = await book(2000);
    const sale = await sell({ deposits: [{ id: deposit.id }] });
    await shop.staff.done("PATCH", `/sales/${sale.body.data.id}`, { status: "cancelled", cancel_reason: "เปลี่ยนใจ" });
    expect(await depositOf(deposit.id)).toMatchObject({ status: "open", balance: 2000, used: 0 });
    expect(await bikeStatus()).toBe("reserved");
    // And can pay for the next one
    expect((await sell({ deposits: [{ id: deposit.id }] })).status).toBe(201);
  });

  it("comes off a wholesale bill too", async () => {
    const deposit = await book(10000);
    const { data: bill } = await shop.staff.done("POST", "/wholesale-bills", {
      customer_id: customer.id,
      motorcycles: [{ id: bike.id, price: 40000 }],
      deposits: [{ id: deposit.id }],
    });
    expect(bill).toMatchObject({ total: 40000, pending: 10000, outstanding: 30000 });
    expect(bill.payments[0]).toMatchObject({ channel: "deposit", deposit: { deposit_number: deposit.deposit_number } });
    expect((await depositOf(deposit.id)).movements.at(-1)).toMatchObject({ type: "used", reference: bill.bill_number });
    await shop.staff.done("POST", `/wholesale-bills/${bill.id}/cancel`, { reason: "ยกเลิก" });
    expect(await depositOf(deposit.id)).toMatchObject({ status: "open", balance: 10000 });
    expect(await bikeStatus()).toBe("reserved");
  });

  it("can't have its money rejected once it is used", async () => {
    const deposit = await book(2000);
    await sell({ deposits: [{ id: deposit.id }] });
    const [incoming] = deposit.movements;
    const refused = await shop.manager.verify(incoming.id, false, { notes: "ไม่ได้รับเงิน" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("ถูกใช้");
  });

  it("closes and frees the motorcycle when its money is rejected", async () => {
    const deposit = await book(2000);
    expect((await shop.manager.verify(deposit.movements[0].id, false, { notes: "พิมพ์ผิด" })).status).toBe(200);
    expect(await depositOf(deposit.id)).toMatchObject({ status: "closed", balance: 0, received: 0 });
    expect(await bikeStatus()).toBe("in_stock");
  });

  it("takes more money while it is open", async () => {
    const deposit = await book(1000);
    expect((await shop.staff.pay({ deposit_id: deposit.id, amount: 1500 })).status).toBe(201);
    expect(await depositOf(deposit.id)).toMatchObject({ received: 2500, balance: 2500 });
    const bills = await shop.staff.done("GET", "/payments/bills?kind=deposit");
    expect(bills.data).toHaveLength(1);
    expect(bills.data[0]).toMatchObject({ kind: "deposit", deposit: { depositNumber: deposit.deposit_number } });
    expect(bills.data[0].payments).toHaveLength(2);
  });
});

describe("Giving a deposit back", () => {
  /** Money out that waits for someone: in the list, and as its count */
  const waiting = async () => {
    const { data, summary } = await shop.manager.done("GET", "/deposits?state=waiting");
    return { found: data.length, summary: summary.waiting };
  };
  const payOut = (id: string, body: object, who = shop.staff) => who.call("POST", `/deposits/${id}/payouts`, body);

  it("refunds or keeps it, each approved by someone else, and frees the motorcycle", async () => {
    const deposit = await book(3000);
    expect((await payOut(deposit.id, { kind: "refund", amount: 3500, channel: "cash" })).status).toBe(400);
    expect((await payOut(deposit.id, { kind: "refund", amount: 1000 })).status).toBe(400);
    expect((await payOut(deposit.id, { kind: "fee_paid", amount: 1000, channel: "cash" })).status).toBe(409);
    expect((await payOut(deposit.id, { kind: "kept", amount: 1000 })).status).toBe(400);

    expect((await payOut(deposit.id, { kind: "refund", amount: 2000, channel: "cash" })).body.data.balance).toBe(1000);
    expect(await bikeStatus()).toBe("reserved");
    const { body } = await payOut(deposit.id, { kind: "kept", amount: 1000, notes: "ลูกค้าผิดนัดรับรถ" });
    expect(body.data).toMatchObject({ status: "closed", balance: 0, paid_out: 3000 });
    expect(await bikeStatus()).toBe("in_stock");

    const kept = body.data.movements.at(-1);
    const decide = (who: Worker, approved: boolean, reason?: string) =>
      who.call("POST", `/deposits/${deposit.id}/payouts/${kept.id}/decide`, { approved, reason });
    expect((await decide(shop.staff, true)).status).toBe(403);
    expect((await decide(shop.manager, false)).status).toBe(400);
    // Nothing is left of the deposit, but its money out still waits for someone
    expect(await waiting()).toEqual({ found: 1, summary: 1 });
    expect((await decide(shop.manager, true)).status).toBe(200);
    expect((await decide(shop.manager, false, "ไม่ใช่")).status).toBe(409);
    const refund = body.data.movements.find((m: { type: string }) => m.type === "refund");
    await shop.manager.done("POST", `/deposits/${deposit.id}/payouts/${refund.id}/decide`, { approved: true });
    expect(await waiting()).toEqual({ found: 0, summary: 0 });
  });

  it("is decided by a role that may only approve", async () => {
    const boss = await worker(["sales.view", "payments.approve_payment"], "เจ้าของร้าน");
    const deposit = await book(1000);
    const { body } = await payOut(deposit.id, { kind: "kept", amount: 1000, notes: "ไม่มารับรถ" });
    const decided = await boss.call("POST", `/deposits/${deposit.id}/payouts/${body.data.movements.at(-1).id}/decide`, { approved: true });
    expect(decided.status).toBe(200);
  });

  it("opens it again when the payout is rejected", async () => {
    const deposit = await book(2000);
    const { body } = await payOut(deposit.id, { kind: "refund", amount: 2000, channel: "cash" });
    expect(await bikeStatus()).toBe("in_stock");
    const payout = body.data.movements.at(-1);
    // The one who typed it may take it back without a reason
    const back = await shop.staff.call("POST", `/deposits/${deposit.id}/payouts/${payout.id}/decide`, { approved: false });
    expect(back.body.data).toMatchObject({ status: "open", balance: 2000 });
    expect(await bikeStatus()).toBe("reserved");
  });

  it("refunds once when asked twice at the same moment", async () => {
    const deposit = await book(2000);
    const results = await parallel(3, () => payOut(deposit.id, { kind: "refund", amount: 2000, channel: "cash" }));
    expect(results.map((r) => r.status).sort()).toEqual([201, 400, 400]);
  });

  it("takes cash out of the drawer, where it is approved", async () => {
    const { round, approved_before } = (await shop.manager.done("GET", "/cash-drawer")).data;
    await shop.manager.done("POST", "/cash-drawer/start", {
      counted: 5000,
      approved_before: approved_before ?? "",
      payments: round.payments.map((p: any) => ({ id: p.id, verified: p.verified, included: p.included })),
    });
    const deposit = await book(2000);
    const line = (statement: any, side: string, key: string) => statement[side].find((l: any) => l.key === key);
    const drawer = async () => (await shop.staff.done("GET", "/cash-drawer")).data;
    let { statement, payments } = (await drawer()).round;
    expect(line(statement, "money_in", "booking_deposit")).toMatchObject({ label: "เงินมัดจำจองรถ", amount: 2000 });
    expect(payments[0]).toMatchObject({ document: deposit.deposit_number, customer_name: "ลูกค้าจองรถ" });
    expect(statement.expected).toBe(7000);

    const { body } = await payOut(deposit.id, { kind: "refund", amount: 2000, channel: "cash" });
    const payout = body.data.movements.at(-1);
    expect(payout.reference).toMatch(/P-/);
    ({ statement } = (await drawer()).round);
    expect(line(statement, "money_out", "deposit_refund")).toMatchObject({ amount: 2000, pending: 2000 });
    expect(statement.expected).toBe(5000);

    // Decided in one place only, though it is listed as waiting, and not typed in there by hand
    expect(await waiting()).toEqual({ found: 1, summary: 1 });
    const here = await shop.manager.call("POST", `/deposits/${deposit.id}/payouts/${payout.id}/decide`, { approved: true });
    expect(here.status).toBe(409);
    const typed = { date: todayIso(), lines: [{ category: "deposit_refund", amount: 100 }] };
    expect((await shop.staff.call("POST", "/cash-drawer/entries", typed)).status).toBe(400);
    expect((await drawer()).categories.some((c: any) => c.key === "deposit_refund")).toBe(false);

    const entry = await prisma.cashEntry.findFirstOrThrow();
    const entries = [{ id: entry.id, updated_at: entry.updatedAt.toISOString() }];
    await shop.manager.done("POST", "/cash-drawer/entries/decide", { entries, approved: false, reason: "ยังไม่ได้คืน" });
    expect(await waiting()).toEqual({ found: 0, summary: 0 });
    expect(await depositOf(deposit.id)).toMatchObject({ status: "open", balance: 2000 });
    expect(await bikeStatus()).toBe("reserved");
    expect((await drawer()).round.statement.expected).toBe(7000);
  });
});

describe("Money for the registration book", () => {
  it("is taken with the sale, kept apart from the price, and paid on or given back", async () => {
    const sale = await sell({ transfer_fee: 800 });
    expect(sale.status).toBe(201);
    const { data: detail } = await shop.staff.done("GET", `/sales/${sale.body.data.id}`);
    expect(detail.receivables).toMatchObject([
      { purpose: "motorcycle", expected: 50000 },
      { purpose: "transfer_fee", expected: 800, pending: 800, outstanding: 0 },
    ]);
    const { data, summary } = await shop.staff.done("GET", "/deposits?kind=transfer_fee");
    expect(summary).toMatchObject({ transfer_fee: { count: 1, amount: 800 }, booking: { count: 0, amount: 0 } });
    const [deposit] = data;
    expect(deposit).toMatchObject({ sale_id: sale.body.data.id, balance: 800, motorcycle: { id: bike.id } });
    await shop.approveAll({});
    // Tax invoice for the motorcycle only
    expect((await prisma.taxInvoice.findMany()).map((i) => Number(i.totalAmount))).toEqual([50000]);

    const out = (body: object) => shop.staff.call("POST", `/deposits/${deposit.id}/payouts`, body);
    expect((await out({ kind: "kept", amount: 100, notes: "ค่าบริการ" })).status).toBe(409);
    expect((await out({ kind: "fee_paid", amount: 650, channel: "cash", notes: "ค่าโอน" })).status).toBe(201);
    const { body } = await out({ kind: "refund", amount: 150, channel: "cash" });
    expect(body.data).toMatchObject({ status: "closed", balance: 0, paid_out: 800 });
  });

  it("can be left later, for a sale of that customer", async () => {
    const sale = (await sell()).body.data;
    const leave = (customer_id: string) =>
      shop.staff.call("POST", "/deposits", { kind: "transfer_fee", customer_id, amount: 700, sale_id: sale.id });
    expect((await leave((await factories.createCustomer()).id)).status).toBe(409);
    const { status, body } = await leave(customer.id);
    expect(status).toBe(201);
    // Not for paying the motorcycle
    bike = await factories.createMotorcycle();
    expect((await sell({ deposits: [{ id: body.data.id }] })).status).toBe(409);
  });

  it("stays with the customer when the sale is cancelled after it was approved", async () => {
    const sale = (await sell({ transfer_fee: 800 })).body.data;
    const fee = await prisma.payment.findFirstOrThrow({ where: { purpose: "transfer_fee" } });
    await shop.manager.verify(fee.id);
    // Held money is no reason to need an admin
    const cancelled = await shop.staff.call("PATCH", `/sales/${sale.id}`, { status: "cancelled", cancel_reason: "เปลี่ยนใจ" });
    expect(cancelled.status).toBe(200);
    const { data } = await shop.staff.done("GET", "/deposits");
    expect(data[0]).toMatchObject({ status: "open", balance: 800 });
    // More for the same purpose has nothing to do with the cancelled sale
    const more = await shop.staff.pay({ deposit_id: data[0].id, amount: 200 });
    expect((await shop.manager.verify(more.body.data.id)).status).toBe(200);
    expect(await depositOf(data[0].id)).toMatchObject({ balance: 1000, pending: 0 });
  });
});

describe("Deposits and other screens", () => {
  it("keeps out who has no right, and a customer whose money the shop holds from being erased", async () => {
    await book();
    expect((await shop.viewer.call("GET", "/deposits")).status).toBe(403);
    await prisma.customer.update({ where: { id: customer.id }, data: { createdAt: new Date("2010-01-01") } });
    const erased = await shop.admin.call("POST", `/customers/${customer.id}/anonymize`);
    expect(erased.status).toBe(422);
    expect(erased.body.error).toContain("มัดจำ");
  });

  it("counts the money once: when it came in", async () => {
    const deposit = await book(2000);
    await approveIncoming(deposit);
    const sale = await sell({ deposits: [{ id: deposit.id }] });
    for (const p of await paymentsOf(sale.body.data.id)) await shop.manager.verify(p.id);
    const { data } = await shop.manager.done("GET", "/finance/daily-summary");
    expect(data).toMatchObject({ total_collected: 50000, cash_collected: 50000, transfer_collected: 0 });
    expect(data.received_payments.map((p: any) => p.amount).sort()).toEqual([2000, 48000]);
  });
});
