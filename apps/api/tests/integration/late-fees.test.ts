import { beforeEach, describe, expect, it } from "vitest";
import { testPrisma as prisma } from "../setup";
import { factories } from "../factories";
import { generateToken, makeRequest } from "../helpers";

const DAY = 86_400_000;
/** YYYY-MM-DD in Thailand, n days from today */
const dayFromNow = (n: number) => new Date(Date.now() + 7 * 3_600_000 + n * DAY).toISOString().slice(0, 10);

const PER_DAY = { type: "fixed", value: 2.5, period: "day", grace_days: 9, cap_rate: null, round_down: true };
const PER_YEAR = { type: "percent", value: 5, period: "year", grace_days: 0, cap_rate: 5, round_down: false };

let admin: string;
let staff: string;
let customerId: string;

async function call<T = any>(method: string, path: string, body?: unknown, token = admin) {
  const res = await makeRequest(method, `/api/v1${path}`, token, body);
  return { status: res.status, body: (await res.json()) as T & { data: any; error?: string } };
}

/** A contract of 1000-baht installments whose due dates are the given days from today. */
async function contractDue(days: number[], late_fee?: unknown) {
  const made = await call("POST", "/contracts", {
    customer_id: customerId,
    total_principal: 1000 * days.length,
    interest_method: "flat_monthly",
    interest_rate: 0,
    num_installments: days.length,
    start_date: dayFromNow(-400),
    ...(late_fee !== undefined && { late_fee }),
  });
  expect(made.status).toBe(201);
  const id = made.body.data.id as string;
  const installments = await prisma.installment.findMany({
    where: { contractId: id },
    orderBy: { installmentNumber: "asc" },
  });
  for (const [i, inst] of installments.entries()) {
    await prisma.installment.update({ where: { id: inst.id }, data: { dueDate: new Date(dayFromNow(days[i]!)) } });
  }
  return { id, installments };
}

const pay = (contract_id: string, amount: number, late_fee_amount?: number, payment_date = dayFromNow(0)) =>
  call("POST", "/payments", {
    contract_id,
    amount,
    payment_date,
    ...(late_fee_amount !== undefined && { late_fee_amount }),
  });
const fees = async (id: string, asOf?: string) =>
  (await call("GET", `/late-fees/contracts/${id}${asOf ? `?as_of=${asOf}` : ""}`)).body.data;
const statusOf = async (id: string) => (await prisma.contract.findUniqueOrThrow({ where: { id } })).status;

describe("Late fees", () => {
  beforeEach(async () => {
    await prisma.systemSetting.deleteMany({ where: { key: "late_fee_default" } });
    const a = await factories.createAdmin();
    const s = await factories.createUser({ email: `staff-${Date.now()}@test.local` });
    admin = generateToken({ email: a.email, role: "admin" }, a.id);
    staff = generateToken({ email: s.email, role: "staff" }, s.id);
    customerId = (await factories.createCustomer({ lineId: `U${Date.now()}` })).id;
  });

  it("charges nothing until the shop sets it up", async () => {
    const { id } = await contractDue([-60, -30]);
    expect(await fees(id)).toMatchObject({ terms: null, lines: [], outstanding: 0 });
    expect((await pay(id, 0, 10)).status).toBe(400);
    expect((await pay(id, 2000)).status).toBe(201);
    expect(await statusOf(id)).toBe("completed");
  });

  it("gives new contracts the default, and lets only permitted users choose otherwise", async () => {
    expect((await call("PUT", "/late-fees/default", { terms: PER_DAY }, staff)).status).toBe(403);
    expect((await call("PUT", "/late-fees/default", { terms: PER_DAY })).status).toBe(200);
    // A later default must not touch contracts already made
    const first = await contractDue([-20]);
    await call("PUT", "/late-fees/default", { terms: PER_YEAR });
    expect((await fees(first.id)).terms).toMatchObject(PER_DAY);
    expect((await fees((await contractDue([-20])).id)).terms).toMatchObject(PER_YEAR);
    expect((await fees((await contractDue([-20], null)).id)).terms).toBeNull();

    const body = {
      customer_id: customerId,
      total_principal: 1000,
      interest_method: "flat_monthly",
      interest_rate: 0,
      num_installments: 1,
      start_date: dayFromNow(0),
    };
    expect((await call("POST", "/contracts", { ...body, late_fee: null }, staff)).status).toBe(403);
    const byStaff = await call("POST", "/contracts", body, staff);
    expect(byStaff.status).toBe(201);
    expect((await fees(byStaff.body.data.id)).terms).toMatchObject(PER_YEAR);
  });

  it("refuses terms that make no sense", async () => {
    for (const bad of [
      { ...PER_DAY, value: 0 },
      { ...PER_DAY, value: 2.555 },
      { ...PER_DAY, period: "year" },
      { ...PER_YEAR, value: 50, period: "day" },
      { ...PER_DAY, grace_days: -1 },
    ]) {
      expect((await call("PUT", "/late-fees/default", { terms: bad })).status).toBe(400);
    }
  });

  it("takes a fee beside the installment without mixing the two", async () => {
    const { id, installments } = await contractDue([-60, -20, 10], PER_DAY);
    let owed = await fees(id);
    expect(owed.lines.map((l: any) => [l.installment_number, l.days_late, l.fee])).toEqual([
      [1, 60, 150],
      [2, 20, 50],
    ]);
    // As of an earlier payment date the fee is what it was that day
    expect((await fees(id, dayFromNow(-10))).outstanding).toBe(125 + 25);

    expect((await pay(id, 1000, 201)).body.error).toContain("200.00");
    expect(await prisma.payment.count()).toBe(0);

    expect((await pay(id, 1000, 160)).status).toBe(201);
    const first = await prisma.installment.findUniqueOrThrow({ where: { id: installments[0]!.id } });
    expect([Number(first.amountPaid), first.status]).toEqual([1000, "paid"]);
    owed = await fees(id);
    expect(owed.lines.map((l: any) => [l.paid, l.outstanding])).toEqual([
      [150, 0],
      [10, 40],
    ]);
  });

  it("approves a fee without a tax invoice or a customer message, and takes a rejected one back", async () => {
    const { id } = await contractDue([-60, -20], PER_DAY);
    await pay(id, 0, 150);
    const [fee] = await prisma.payment.findMany({ where: { contractId: id } });
    expect(fee!.isLateFee).toBe(true);
    expect((await call("PATCH", `/payments/${fee!.id}/verify`, { verified: true })).status).toBe(200);
    expect(await prisma.taxInvoice.count()).toBe(0);
    expect(await prisma.notificationLog.count()).toBe(0);

    await pay(id, 0, 50);
    const second = await prisma.payment.findFirstOrThrow({ where: { contractId: id, verified: false } });
    expect((await fees(id)).outstanding).toBe(0);
    await call("PATCH", `/payments/${second.id}/verify`, { verified: false });
    expect((await fees(id)).outstanding).toBe(50);
    const untouched = await prisma.installment.findMany({ where: { contractId: id } });
    expect(untouched.every((i) => Number(i.amountPaid) === 0)).toBe(true);
  });

  it("keeps a paid-up contract open until its fees are paid, and reopens it if that payment is rejected", async () => {
    const { id } = await contractDue([-20], PER_DAY);
    await pay(id, 1000);
    expect(await statusOf(id)).toBe("active");
    expect((await pay(id, 100)).status).toBe(422);
    expect((await pay(id, 0, 50)).status).toBe(201);
    expect(await statusOf(id)).toBe("completed");
    const fee = await prisma.payment.findFirstOrThrow({ where: { contractId: id, isLateFee: true } });
    await call("PATCH", `/payments/${fee.id}/verify`, { verified: false });
    expect(await statusOf(id)).toBe("active");
  });

  it("closes in one payment when installment and fee are both paid", async () => {
    const { id } = await contractDue([-20], PER_DAY);
    expect((await pay(id, 1000, 50)).status).toBe(201);
    expect(await statusOf(id)).toBe("completed");
  });

  it("waives with a reason, up to what is owed", async () => {
    const { id, installments } = await contractDue([-20], PER_DAY);
    const waive = (amount: number, reason = "ลูกค้าประจำ", token = admin) =>
      call("POST", `/late-fees/contracts/${id}/waive`, { installment_id: installments[0]!.id, amount, reason }, token);
    await pay(id, 1000);
    expect((await waive(50, "ลูกค้าประจำ", staff)).status).toBe(403);
    expect((await waive(50, "")).status).toBe(400);
    expect((await waive(51)).status).toBe(400);
    expect((await waive(20)).body.data.outstanding).toBe(30);
    expect(await statusOf(id)).toBe("active");
    expect((await waive(30)).body.data.outstanding).toBe(0);
    expect(await statusOf(id)).toBe("completed");
  });

  it("does not take the same fee twice when two people save at once", async () => {
    const { id } = await contractDue([-20, 10], PER_DAY);
    const results = await Promise.all([pay(id, 0, 50), pay(id, 0, 50)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await fees(id)).lines[0].paid).toBe(50);
  });

  it("gives existing contracts terms only from the chosen due date", async () => {
    const old = await contractDue([-60, -20]);
    const own = await contractDue([-20], PER_YEAR);
    expect((await call("POST", "/late-fees/apply-default", { from: dayFromNow(-30) })).status).toBe(409);
    await call("PUT", "/late-fees/default", { terms: PER_DAY });
    expect((await call("GET", "/late-fees/default")).body.data.contracts_without).toBe(1);
    expect((await call("POST", "/late-fees/apply-default", { from: dayFromNow(-30) })).body.data.updated).toBe(1);
    const owed = await fees(old.id);
    expect(owed.lines.map((l: any) => l.installment_number)).toEqual([2]);
    expect(owed.outstanding).toBe(50);
    expect((await fees(own.id)).terms).toMatchObject(PER_YEAR);
  });

  it("closes a paid-up contract when its terms are removed", async () => {
    const { id } = await contractDue([-20], PER_DAY);
    await pay(id, 1000);
    const res = await call("PUT", `/late-fees/contracts/${id}`, { terms: null, from: null });
    expect(res.body.data.terms).toBeNull();
    expect(await statusOf(id)).toBe("completed");
  });

  it("previews an example, and says when the ceiling applies", async () => {
    const q = "type=fixed&value=2.5&period=day&grace_days=0&round_down=false&amount=2500&days=30";
    expect((await call("GET", `/late-fees/preview?${q}&cap_rate=5`)).body.data).toMatchObject({
      fee: 10.27,
      capped: true,
      uncapped: 75,
    });
    expect((await call("GET", `/late-fees/preview?${q}`)).body.data).toMatchObject({ fee: 75, capped: false });
  });

  it("shows up in collections, the day's takings and the printed contract", async () => {
    const { id } = await contractDue([-20, 0], PER_DAY);
    const due = (await call("GET", "/finance/upcoming-due")).body.data.items;
    expect(due.map((i: any) => i.late_fee)).toEqual([50, 0]);

    await pay(id, 400, 50);
    const summary = (await call("GET", `/finance/daily-summary?date=${dayFromNow(0)}`)).body.data;
    expect(summary).toMatchObject({ total_collected: 450, late_fees_collected: 50, remaining_outstanding: 600 });

    const print = await makeRequest("GET", `/api/v1/contracts/${id}/print/full`, admin);
    expect(await print.text()).toContain("ค่าปรับ 2.5 บาทต่อวันต่องวด");
    const none = await contractDue([-20], null);
    const plain = await makeRequest("GET", `/api/v1/contracts/${none.id}/print/full`, admin);
    expect(await plain.text()).not.toContain("ค่าปรับ");
  });
});
