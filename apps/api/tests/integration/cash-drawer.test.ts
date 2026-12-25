import { beforeEach, describe, expect, it } from "vitest";
import { testPrisma as prisma } from "../setup";
import { factories } from "../factories";
import { generateToken, makeRequest, parallel, postPayment } from "../helpers";

const DAY = 86_400_000;
/** YYYY-MM-DD in Thailand, n days from today */
const day = (n = 0) => new Date(Date.now() + 7 * 3_600_000 + n * DAY).toISOString().slice(0, 10);

let admin: string;
let manager: string;
let staff: string;
let staffId: string;

async function call(method: string, path: string, body?: unknown, token = staff) {
  const res = await makeRequest(method, `/api/v1${path}`, token, body);
  return { status: res.status, body: (await res.json()) as { data: any; error?: string; details?: any } };
}
const drawer = async (date?: string) => (await call("GET", `/cash-drawer${date ? `?date=${date}` : ""}`)).body.data;

const noPayments = { included_payment_ids: [], left_out_payment_ids: [] };

async function start(counted = 1000, body = {}) {
  const { round } = await drawer();
  return call(
    "POST",
    "/cash-drawer/start",
    { counted, included_payment_ids: round.payments.map((p: any) => p.id), left_out_payment_ids: [], ...body },
    manager
  );
}

/** Move the start and everything in it into the past, as if the drawer had been in use for days. */
async function startedDaysAgo(n: number, counted = 1000) {
  expect((await start(counted)).status).toBe(201);
  await prisma.cashCount.updateMany({
    data: { businessDate: new Date(day(-n)), countedAt: new Date(Date.now() - n * DAY) },
  });
}

const out = (lines: any[], date = day(), more = {}) =>
  call("POST", "/cash-drawer/entries", {
    date,
    lines: lines.map(([category, amount, description]) => ({ category, amount, ...(description && { description }) })),
    ...more,
  });
const parts = (amount: number, transfer_amount = 0, date = day(), token = staff) =>
  call("POST", "/cash-drawer/entries", { date, lines: [{ category: "parts_sales", amount, transfer_amount }] }, token);

/** Count as the form does: what it ticks by default, unless told otherwise. */
async function count(options: { date?: string; counted?: number; untick?: string[]; tick?: string[]; body?: object; token?: string } = {}) {
  const date = options.date ?? day();
  const { round } = await drawer(date);
  const isIn = (p: any) =>
    options.untick?.includes(p.id) ? false : options.tick?.includes(p.id) ? true : p.included;
  const inIds = round.payments.filter(isIn).map((p: any) => p.id);
  const change = round.payments.reduce(
    (sum: number, p: any) => sum + (isIn(p) ? p.amount : 0) - (p.included ? p.amount : 0),
    0
  );
  const expected = Math.round((round.statement.expected + change) * 100) / 100;
  return call(
    "POST",
    "/cash-drawer/counts",
    {
      date,
      counted: options.counted ?? expected,
      expected,
      included_payment_ids: inIds,
      left_out_payment_ids: round.payments.map((p: any) => p.id).filter((id: string) => !inIds.includes(id)),
      ...options.body,
    },
    options.token ?? staff
  );
}
const approve = (c: { id: string; expected: number }, body = {}, token = manager) =>
  call("POST", `/cash-drawer/counts/${c.id}/decide`, { approved: true, expected: c.expected, ...body }, token);

async function cashSale(price = 20000) {
  const customer = await factories.createCustomer();
  const motorcycle = await factories.createMotorcycle();
  const sale = await call("POST", "/sales", {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: motorcycle.id,
    total_price: price,
    payment_method: "cash",
  });
  expect(sale.status).toBe(201);
  return prisma.payment.findFirstOrThrow({ where: { saleId: sale.body.data.id } });
}

describe("Cash drawer", () => {
  beforeEach(async () => {
    const a = await factories.createAdmin();
    admin = generateToken({ email: a.email, role: "admin" }, a.id);
    const works = ["cash_drawer.view", "cash_drawer.edit", "sales.view", "sales.edit", "payments.view", "payments.edit"];
    const staffRole = await factories.createRole(works);
    const s = await factories.createUser({ roleId: staffRole.id, name: "พนักงาน" });
    staffId = s.id;
    staff = generateToken({ email: s.email, role: "staff" }, s.id);
    const managerRole = await factories.createRole([
      ...works,
      "cash_drawer.approve_cash",
      "payments.approve_payment",
      "contracts.view",
      "contracts.edit",
      "contracts.late_fee",
    ]);
    const m = await factories.createUser({ roleId: managerRole.id, name: "ผู้จัดการ" });
    manager = generateToken({ email: m.email, role: "staff" }, m.id);
  });

  describe("rights", () => {
    it("shows nothing without the right to view, and lets only an approver start", async () => {
      const role = await factories.createRole(["payments.view"]);
      const user = await factories.createUser({ roleId: role.id });
      const other = generateToken({ email: user.email, role: "staff" }, user.id);
      expect((await call("GET", "/cash-drawer", undefined, other)).status).toBe(403);
      expect((await call("GET", "/cash-drawer/counts", undefined, other)).status).toBe(403);
      expect((await call("POST", "/cash-drawer/start", { counted: 1, ...noPayments })).status).toBe(403);
      expect((await call("GET", "/cash-drawer")).status).toBe(200);
    });

    it("needs a second person, unless the role may approve its own", async () => {
      await start();
      const mine = (await call("POST", "/cash-drawer/entries", { date: day(), lines: [{ category: "food", amount: 100 }] }, manager)).body.data;
      const ids = [mine.entries[0].id];
      const own = await call("POST", "/cash-drawer/entries/decide", { ids, approved: true, total: 100 }, manager);
      expect([own.status, own.body.error]).toEqual([403, "คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นที่มีสิทธิ์เป็นผู้อนุมัติ"]);

      const counted = await count({ token: manager });
      expect((await approve(counted.body.data, { approve_entries: true })).status).toBe(403);
      expect((await approve(counted.body.data, { approve_entries: true }, admin)).status).toBe(200);
      expect((await call("POST", "/cash-drawer/entries/decide", { ids, approved: true, total: 100 }, staff)).status).toBe(409);
    });
  });

  describe("money in and out", () => {
    it("is refused until the drawer has a starting amount", async () => {
      const early = await out([["food", 100]]);
      expect([early.status, early.body.error]).toEqual([409, "ต้องตั้งยอดเงินเริ่มต้นในเก๊ะก่อน"]);
      expect((await start()).status).toBe(201);
      expect((await start()).status).toBe(409);
      expect((await out([["food", 100]])).status).toBe(201);
      expect((await out([["food", 100]], day(-1))).status).toBe(409);
    });

    it("puts several lines on one document and numbers the documents", async () => {
      await start(5000);
      const first = await out([["food", 120.5], ["transport", 300], ["bank_deposit", 2000]]);
      expect(first.status).toBe(201);
      const yymm = `${String(Number(day().slice(0, 4)) + 543).slice(2)}${day().slice(5, 7)}`;
      expect(first.body.data.doc_number).toBe(`${yymm}P-0001`);
      expect(first.body.data.entries.map((e: any) => e.line_number)).toEqual([1, 2, 3]);
      expect((await parts(674, 80)).body.data.doc_number).toBe(`${yymm}R-0001`);
      expect((await out([["fuel", 50]])).body.data.doc_number).toBe(`${yymm}P-0002`);

      const { round } = await drawer();
      expect(round.statement).toMatchObject({ opening: 5000, total_in: 674, total_out: 2470.5, expected: 3203.5, parts_transfer: 80 });
    });

    it("gives every document its own number when saved at the same moment", async () => {
      await start(5000);
      const made = await parallel(8, (i) => out([["food", 10 + i]]));
      expect(made.map((m) => m.status)).toEqual(Array(8).fill(201));
      expect(new Set(made.map((m) => m.body.data.doc_number)).size).toBe(8);
    });

    it("refuses lines that make no sense", async () => {
      await start();
      for (const lines of [
        [],
        [{ category: "food", amount: 0 }],
        [{ category: "food", amount: -5 }],
        [{ category: "food", amount: 1.005 }],
        [{ category: "nothing", amount: 5 }],
        [{ category: "other_expense", amount: 5 }],
        [{ category: "food", amount: 5, transfer_amount: 5 }],
        [{ category: "food", amount: 5 }, { category: "cash_added", amount: 5 }],
        [{ category: "parts_sales", amount: 0, transfer_amount: 0 }],
      ]) {
        expect((await call("POST", "/cash-drawer/entries", { date: day(), lines })).status).toBe(400);
      }
      expect((await out([["food", 5]], day(1))).status).toBe(400);
      expect(await prisma.cashEntry.count()).toBe(0);
    });

    it("takes one parts total a day; a rejected one is corrected and waits again", async () => {
      await start();
      const first = await parts(500, 200);
      const twice = await parts(500);
      expect(twice.status).toBe(409);
      expect(twice.body.error).toContain(first.body.data.doc_number);
      // All of it transferred: nothing for the drawer, still recorded
      const { id } = first.body.data.entries[0];

      const reject = { ids: [id], approved: false };
      expect((await call("POST", "/cash-drawer/entries/decide", reject, manager)).status).toBe(400);
      expect((await call("POST", "/cash-drawer/entries/decide", { ...reject, reason: "ยอดไม่ตรงใบงาน" }, manager)).status).toBe(200);
      expect((await drawer()).round.statement.expected).toBe(1000);

      const line = { category: "parts_sales", amount: 450, transfer_amount: 250 };
      expect((await call("PATCH", `/cash-drawer/entries/${id}`, line, manager)).status).toBe(403);
      const fixed = await call("PATCH", `/cash-drawer/entries/${id}`, line);
      expect(fixed.body.data).toMatchObject({ status: "pending", amount: 450, transfer_amount: 250, reject_reason: null });
      expect((await drawer()).round.statement).toMatchObject({ expected: 1450, parts_transfer: 250 });
    });

    it("approves only the amount the manager saw", async () => {
      await start();
      const { id } = (await out([["food", 100]])).body.data.entries[0];
      await call("PATCH", `/cash-drawer/entries/${id}`, { category: "food", amount: 900 });
      const decide = (total: number) =>
        call("POST", "/cash-drawer/entries/decide", { ids: [id], approved: true, total }, manager);
      expect((await decide(100)).status).toBe(409);
      expect((await decide(900)).status).toBe(200);
      expect((await call("PATCH", `/cash-drawer/entries/${id}`, { category: "food", amount: 1 })).status).toBe(409);
    });

    it("lets staff take back their own waiting row, and nobody else's", async () => {
      await start();
      const mine = (await out([["food", 100]])).body.data.entries[0].id;
      const theirs = (await call("POST", "/cash-drawer/entries", { date: day(), lines: [{ category: "food", amount: 70 }] }, manager)).body.data.entries[0].id;
      const takeBack = (id: string) => call("POST", "/cash-drawer/entries/decide", { ids: [id], approved: false });
      expect((await takeBack(mine)).status).toBe(200);
      expect((await takeBack(mine)).status).toBe(409);
      expect((await takeBack(theirs)).status).toBe(403);
      expect((await drawer()).round.statement.total_out).toBe(70);
    });
  });

  describe("customers' cash", () => {
    it("ignores what was approved before the start and adds what comes after", async () => {
      await cashSale(11000);
      expect((await start(300)).status).toBe(201);
      expect((await drawer()).round.payments).toEqual([]);
      const payment = await cashSale(20000);
      const { round } = await drawer();
      expect(round.payments.map((p: any) => [p.id, p.included])).toEqual([[payment.id, true]]);
      expect(round.statement.money_in).toMatchObject([{ key: "motorcycle", amount: 20000 }]);
      expect(round.statement.expected).toBe(20300);
    });

    it("leaves transfers out, counts cash that waits for approval, and counts each payment once", async () => {
      await startedDaysAgo(2, 1000);
      const { contract } = await factories.createContractDeal(manager);
      expect((await postPayment(staff, { contract_id: contract.id, amount: 2500 })).status).toBe(201);
      expect((await postPayment(staff, { contract_id: contract.id, amount: 700, payment_channel: "bank_transfer" }, { slip: true })).status).toBe(201);
      const before = (await drawer()).round.statement;
      expect(before).toMatchObject({ expected: 3500 });
      expect(before.money_in).toMatchObject([{ key: "installment", amount: 2500, pending: 2500 }]);

      const counted = await count();
      expect(counted.status).toBe(201);
      expect((await approve(counted.body.data)).status).toBe(200);
      // Approving the payment later must not bring the money in a second time
      const cash = await prisma.payment.findFirstOrThrow({ where: { paymentChannel: "cash" } });
      expect((await call("PATCH", `/payments/${cash.id}/verify`, { verified: true }, manager)).status).toBe(200);
      expect((await drawer()).round.statement).toMatchObject({ opening: 3500, expected: 3500, money_in: [] });
    });

    it("takes the cash out again when a counted payment is rejected afterwards", async () => {
      await startedDaysAgo(2, 1000);
      const { contract } = await factories.createContractDeal(manager);
      await postPayment(staff, { contract_id: contract.id, amount: 2500 });
      const counted = await count({ date: day() });
      await approve(counted.body.data);
      const payment = await prisma.payment.findFirstOrThrow({ where: { contractId: contract.id } });
      expect((await call("PATCH", `/payments/${payment.id}/verify`, { verified: false, notes: "ผิดคน" }, manager)).status).toBe(200);
      const { round } = await drawer();
      expect(round.statement.money_out).toMatchObject([{ key: "payment_returned", amount: 2500 }]);
      expect(round.statement.expected).toBe(1000);
    });

    it("corrects a waiting count when a payment in it is rejected, and doesn't take it out twice", async () => {
      await startedDaysAgo(2, 1000);
      const { contract } = await factories.createContractDeal(manager);
      await postPayment(staff, { contract_id: contract.id, amount: 2500 });
      const counted = await count({ counted: 1000, body: { notes: "ไม่เจอเงินก้อนนี้" } });
      expect(counted.body.data.difference).toBe(-2500);
      const payment = await prisma.payment.findFirstOrThrow({ where: { contractId: contract.id } });
      await call("PATCH", `/payments/${payment.id}/verify`, { verified: false, notes: "บันทึกผิด" }, manager);

      expect((await approve(counted.body.data)).status).toBe(409);
      const fresh = (await call("GET", `/cash-drawer/counts/${counted.body.data.id}`)).body.data;
      expect(fresh).toMatchObject({ expected: 1000, difference: 0 });
      expect((await approve(fresh)).status).toBe(200);
      expect((await drawer()).round.statement).toMatchObject({ expected: 1000, money_out: [] });
      expect((await call("GET", `/cash-drawer/counts/${fresh.id}`)).body.data).toMatchObject({ expected: 1000, difference: 0 });
    });

    it("lets staff leave out cash the customer transferred, with a reason", async () => {
      await startedDaysAgo(1, 1000);
      const sale = await cashSale(20000);
      expect((await count({ untick: [sale.id] })).status).toBe(400);
      const counted = await count({ untick: [sale.id], body: { left_out_reason: "ลูกค้าโอนเข้าบัญชีร้าน" } });
      expect(counted.body.data).toMatchObject({ expected: 1000, difference: 0, left_out_count: 1 });
      await approve(counted.body.data);
      expect((await drawer()).round.payments).toEqual([]);
      const detail = (await call("GET", `/cash-drawer/counts/${counted.body.data.id}`)).body.data;
      expect(detail.payments).toMatchObject([{ kind: "left_out", amount: 20000, note: "ลูกค้าโอนเข้าบัญชีร้าน" }]);
    });

    it("keeps a down payment nobody has paid yet waiting, and counts it on the day it is approved", async () => {
      await startedDaysAgo(2, 1000);
      const { sale } = await factories.createContractDeal(manager, { sale: { down_payment: 5000 } });
      const down = await prisma.payment.findFirstOrThrow({ where: { saleId: sale.id } });
      await prisma.payment.update({ where: { id: down.id }, data: { paymentDate: new Date(day(-1)), createdAt: new Date(Date.now() - DAY) } });
      const yesterday = await count({ date: day(-1), untick: [down.id] });
      expect(yesterday.body.data).toMatchObject({ expected: 1000 });

      let { round } = await drawer();
      expect(round.payments).toMatchObject([{ id: down.id, included: false, verified: false }]);
      expect(round.statement.expected).toBe(1000);
      await call("PATCH", `/payments/${down.id}/verify`, { verified: true }, admin);
      ({ round } = await drawer());
      expect(round.payments).toMatchObject([{ id: down.id, included: true }]);
      expect(round.statement.expected).toBe(6000);
    });

    it("does not tick a payment entered late for a day already counted", async () => {
      await startedDaysAgo(3, 1000);
      const { contract } = await factories.createContractDeal(manager);
      const yesterday = await count({ date: day(-1) });
      await prisma.cashCount.update({ where: { id: yesterday.body.data.id }, data: { countedAt: new Date(Date.now() - 1000) } });
      await postPayment(staff, { contract_id: contract.id, amount: 2500, payment_date: day(-2) });
      const { round } = await drawer();
      expect(round.payments).toMatchObject([{ included: false, backdated: true }]);
      expect(round.statement.expected).toBe(1000);
    });

    it("never takes in history imported from the paper cards", async () => {
      await startedDaysAgo(1, 1000);
      const { contract } = await factories.createContractDeal(manager);
      await prisma.payment.create({
        data: { contractId: contract.id, amount: 900, paymentDate: new Date(day()), paymentChannel: "cash", verified: true, notes: "นำเข้าจากกระดาษ · x" },
      });
      expect((await drawer()).round.payments).toEqual([]);
    });
  });

  describe("counting", () => {
    it("runs a day from start to approval, and opens the next one with what was counted", async () => {
      await startedDaysAgo(1, 5000);
      await cashSale(20000);
      await parts(674, 80);
      await out([["food", 200], ["other_expense", 70, "ขนม"], ["bank_deposit", 18000]]);
      const today = (await drawer()).round.statement;
      expect(today.expected).toBe(5000 + 20000 + 674 - 200 - 70 - 18000);

      const pieces = { "1000": 7, "100": 4 };
      expect((await count({ counted: 7404, body: { denominations: pieces, notes: "เหรียญ" } })).status).toBe(400);
      const short = await count({ counted: 7400, body: { denominations: pieces } });
      expect([short.status, short.body.error]).toEqual([400, "เงินขาดหรือเกิน กรุณาระบุเหตุผลในหมายเหตุ"]);
      const counted = await count({ counted: 7400, body: { denominations: pieces, notes: "ทอนเงินผิด" } });
      expect(counted.body.data).toMatchObject({ status: "submitted", expected: 7404, counted: 7400, difference: -4, pending_entries: 4 });

      expect((await approve(counted.body.data, {}, staff)).status).toBe(403);
      expect((await approve(counted.body.data)).status).toBe(409);
      expect((await approve(counted.body.data, { approve_entries: true })).status).toBe(200);
      expect(await prisma.cashEntry.count({ where: { status: "approved" } })).toBe(4);
      expect((await approve(counted.body.data)).status).toBe(409);

      const next = await drawer();
      expect(next.round.statement).toMatchObject({ opening: 7400, expected: 7400 });
      expect(next.round.entries).toEqual([]);
      // Counted once a day
      expect((await count()).status).toBe(409);
    });

    it("refuses a count made on figures that changed meanwhile", async () => {
      await startedDaysAgo(1, 1000);
      const body = { date: day(), counted: 1000, expected: 1000, ...noPayments };
      await out([["food", 100]]);
      expect((await call("POST", "/cash-drawer/counts", body)).status).toBe(409);
      await cashSale(500);
      expect((await call("POST", "/cash-drawer/counts", { ...body, counted: 900, expected: 900 })).status).toBe(409);
      expect(await prisma.cashCount.count({ where: { isStart: false } })).toBe(0);
    });

    it("saves one count when two people send it at the same moment", async () => {
      await startedDaysAgo(1, 1000);
      const body = { date: day(), counted: 1000, expected: 1000, ...noPayments };
      const sent = await parallel(5, () => call("POST", "/cash-drawer/counts", body));
      expect(sent.map((s) => s.status).sort()).toEqual([201, 409, 409, 409, 409]);
    });

    it("adds a forgotten row to the waiting count, and one after the count to the next day", async () => {
      await startedDaysAgo(1, 1000);
      const counted = (await count({ counted: 940, body: { notes: "หาไม่เจอ" } })).body.data;
      expect(counted.difference).toBe(-60);
      expect((await out([["food", 60]], day(), { after_count: false })).status).toBe(201);
      expect((await out([["fuel", 40]])).status).toBe(201);
      const fresh = (await call("GET", `/cash-drawer/counts/${counted.id}`)).body.data;
      expect(fresh).toMatchObject({ expected: 940, difference: 0 });
      expect((await drawer()).round.statement).toMatchObject({ opening: 940, expected: 900 });

      await approve(fresh, { approve_entries: true });
      // The day is closed: even a "forgotten" row can only go to the next count
      expect((await out([["food", 10]], day(), { after_count: false })).status).toBe(201);
      expect((await drawer()).round.statement.expected).toBe(890);
      expect((await call("GET", `/cash-drawer/counts/${counted.id}`)).body.data.expected).toBe(940);
    });

    it("lets a skipped day fall into the next count, and closes days in order", async () => {
      await startedDaysAgo(5, 1000);
      await out([["food", 100]], day(-4));
      await out([["food", 50]], day(-2));
      const first = (await count({ date: day(-3) })).body.data;
      expect(first.expected).toBe(900);
      const second = (await count({ date: day(-1) })).body.data;
      expect(second).toMatchObject({ opening: 900, expected: 850 });

      const early = await approve(second, { approve_entries: true });
      expect(early.status).toBe(409);
      expect((await approve(first, { approve_entries: true })).status).toBe(200);
      expect((await approve(second, { approve_entries: true })).status).toBe(200);
      const closed = await out([["food", 5]], day(-2));
      expect(closed.status).toBe(409);
      expect(closed.body.error).toContain("ปิดยอดเงินในเก๊ะวันที่");
    });

    it("sends a count back to be counted again, newest first", async () => {
      await startedDaysAgo(3, 1000);
      await cashSale(500);
      await prisma.payment.updateMany({ data: { paymentDate: new Date(day(-1)) } });
      const back = (id: string, token = manager) =>
        call("POST", `/cash-drawer/counts/${id}/decide`, { approved: false, reason: "นับใหม่" }, token);
      const first = (await count({ date: day(-1), tick: (await drawer(day(-1))).round.payments.map((p: any) => p.id) })).body.data;
      await approve(first);
      const second = (await count()).body.data;
      expect((await back(first.id)).status).toBe(409);
      // Whoever counted may withdraw it while it waits, but not once it is approved
      expect((await back(second.id, staff)).status).toBe(200);
      expect((await back(first.id, staff)).status).toBe(403);
      expect((await back(first.id)).status).toBe(200);

      const now = await drawer();
      expect(now.returned).toMatchObject({ id: first.id, decision_note: "นับใหม่" });
      expect(now.round.statement).toMatchObject({ opening: 1000, expected: 1500 });
      const again = await count({ date: day(-1) });
      expect(again.status).toBe(201);
      expect(again.body.data).toMatchObject({ id: first.id, status: "submitted", decision_note: null });
    });

    it("sets the starting amount again only while nothing followed it", async () => {
      const made = (await start(500)).body.data;
      const back = () => call("POST", `/cash-drawer/counts/${made.id}/decide`, { approved: false, reason: "พิมพ์ผิด" }, manager);
      const { id } = (await out([["food", 10]])).body.data.entries[0];
      expect((await back()).status).toBe(409);
      await call("POST", "/cash-drawer/entries/decide", { ids: [id], approved: false });
      expect((await back()).status).toBe(200);
      expect((await drawer()).started).toBe(false);
      expect((await start(5000)).status).toBe(201);
      expect((await drawer()).round.statement.opening).toBe(5000);
    });

    it("lists a month with its differences and what was spent on what", async () => {
      await startedDaysAgo(0, 1000);
      await parts(300, 700);
      await out([["food", 100], ["food", 20]]);
      await count({ counted: 1190, body: { notes: "เกินมา" } });
      const month = (await call("GET", `/cash-drawer/counts?month=${day().slice(0, 7)}`)).body.data;
      expect(month.counts.map((c: any) => [c.is_start, c.difference])).toEqual([[false, 10], [true, 0]]);
      expect(month).toMatchObject({ difference: 10, entries: { total_in: 300, total_out: 120, parts_transfer: 700 } });
      expect((await call("GET", "/cash-drawer/counts?month=2026-13")).status).toBe(400);
    });

    it("answers one day for reports, counted or not", async () => {
      const { getDrawerDay } = await import("../../src/modules/cash-drawer/cash-drawer.service");
      const on = (n: number) => getDrawerDay(new Date(`${day(n)}T00:00:00.000Z`));
      await startedDaysAgo(4, 1000);
      await out([["food", 100]], day(-3));
      await count({ date: day(-2) });
      await out([["fuel", 50]]);
      expect(await on(-5)).toBeNull();
      expect(await on(-3)).toBeNull(); // nobody counted: part of the next count
      expect(await on(-2)).toMatchObject({ status: "submitted", since: day(-4), counted: 900, difference: 0, statement: { opening: 1000, expected: 900 } });
      expect(await on(0)).toMatchObject({ status: "open", since: day(-2), counted: null, statement: { opening: 900, expected: 850 } });
    });

    it("writes the audit log in words", async () => {
      await start();
      const { doc_number, entries } = (await out([["food", 100]])).body.data;
      await call("POST", "/cash-drawer/entries/decide", { ids: [entries[0].id], approved: true, total: 100 }, manager);
      await new Promise((r) => setTimeout(r, 200));
      const log = await prisma.auditLog.findMany({ where: { entity: "cash-drawer" }, orderBy: { createdAt: "desc" }, take: 2 });
      expect(log.map((l) => l.summary)).toEqual(["อนุมัติรายการเงินในเก๊ะ", `บันทึกเงินเข้าออกเก๊ะ · ${doc_number}`]);
      expect(staffId).toBe(log[1]!.userId);
    });
  });
});
