import { beforeEach, describe, expect, it } from "vitest";
import type { Contract, User } from "@prisma/client";
import { factories } from "../factories";
import { generateToken, makeRequest, postPayment, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";

/* eslint-disable @typescript-eslint/no-explicit-any */

const DAY_MS = 86_400_000;
/** A date-only value, n days from today in Thailand */
const day = (n: number) => new Date(new Date(`${todayIso()}T00:00:00.000Z`).getTime() + n * DAY_MS);

let user: User;
let admin: string;

beforeEach(async () => {
  user = await factories.createAdmin();
  admin = generateToken({ email: user.email, role: "admin" }, user.id);
});

async function get(path: string, token = admin): Promise<any> {
  const res = await makeRequest("GET", `/api/v1${path}`, token);
  expect(res.status).toBe(200);
  return ((await res.json()) as any).data;
}

const dashboard = () => get("/dashboard/summary?refresh=1");

const setDue = (contract: Contract, installmentNumber: number, dueDate: Date) =>
  prisma.installment.updateMany({ where: { contractId: contract.id, installmentNumber }, data: { dueDate } });

const installment = (contract: Contract, installmentNumber = 1) =>
  prisma.installment.findFirstOrThrow({ where: { contractId: contract.id, installmentNumber } });

async function pay(fields: Record<string, string | number>, approve = true): Promise<string> {
  const res = await postPayment(admin, fields);
  expect(res.status).toBe(201);
  const { data } = (await res.json()) as any;
  if (approve) {
    const done = await makeRequest("PATCH", `/api/v1/payments/${data.id}/verify`, admin, { verified: true });
    expect(done.status).toBe(200);
  }
  return data.id;
}

const cancel = (contract: Contract) =>
  prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });

describe("Finance: which contracts count", () => {
  it("leaves cancelled contracts out of every figure", async () => {
    const { contract } = await factories.createContractDeal(admin);
    await setDue(contract, 1, day(-3));
    expect((await get("/finance/overview")).total_overdue_amount).toBe(2500);
    expect((await get("/finance/upcoming-due")).summary.overdue_count).toBe(1);

    await cancel(contract);
    const overview = await get("/finance/overview");
    expect(overview).toMatchObject({
      contracts_count: 0,
      total_outstanding: 0,
      total_overdue_amount: 0,
      overdue_contracts_count: 0,
    });
    expect((await get("/finance/upcoming-due?days=60")).items).toEqual([]);
    expect(await get("/finance/contracts")).toEqual([]);
    expect((await get("/finance/contracts?status=cancelled"))[0]).toMatchObject({
      id: contract.id,
      status: "cancelled",
      total_outstanding: 0,
    });
    const month = day(-3).toISOString().slice(0, 7);
    expect((await get(`/finance/monthly-summary?month=${month}`)).total_expected).toBe(0);
    expect((await dashboard()).finance).toMatchObject({ overdue_count: 0, overdue_amount: 0, active_contracts: 0 });
  });

  it("keeps a defaulted contract", async () => {
    const { contract } = await factories.createContractDeal(admin);
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "defaulted" } });
    expect(await get("/finance/overview")).toMatchObject({ contracts_count: 1, total_outstanding: 25000 });
  });

  it("finds contracts by number or name, and refuses an unknown status", async () => {
    const { contract, customer } = await factories.createContractDeal(admin);
    expect(await get(`/finance/contracts?q=${contract.contractNumber}`)).toHaveLength(1);
    expect(await get(`/finance/contracts?q=${encodeURIComponent(customer.name)}`)).toHaveLength(1);
    expect(await get("/finance/contracts?q=nobody")).toHaveLength(0);
    expect((await makeRequest("GET", "/api/v1/finance/contracts?status=foo", admin)).status).toBe(400);
  });
});

describe("Finance: days", () => {
  it("does not call an installment due today overdue", async () => {
    const { contract, customer } = await factories.createContractDeal(admin);
    await setDue(contract, 1, day(0));

    expect((await get("/finance/contracts"))[0]).toMatchObject({ overdue_count: 0, next_due_amount: 2500 });
    expect((await get("/finance/upcoming-due")).summary).toMatchObject({ today_count: 1, overdue_count: 0 });
    expect((await get("/finance/overview")).overdue_contracts_count).toBe(0);
    expect((await dashboard()).finance).toMatchObject({ due_today_count: 1, overdue_count: 0 });
    expect((await get(`/customers/${customer.id}`)).overdue_count).toBe(0);

    await setDue(contract, 1, day(-1));
    const row = (await get("/finance/contracts"))[0];
    expect(row.overdue_count).toBe(1);
    // The overdue one is the next to be paid, not skipped
    expect(row.next_due_date.slice(0, 10)).toBe(day(-1).toISOString().slice(0, 10));
    const first = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id, installmentNumber: 1 } });
    expect(row.next_due_id).toBe(first.id);
    expect((await get(`/customers/${customer.id}`)).overdue_count).toBe(1);
  });

  it("includes the last day of the window and nothing after it", async () => {
    const { contract } = await factories.createContractDeal(admin);
    await setDue(contract, 1, day(7));
    await setDue(contract, 2, day(8));
    const { items } = await get("/finance/upcoming-due?days=7");
    expect(items.map((i: any) => i.installment_number)).toEqual([1]);
  });

  it.each([
    "/finance/daily-summary?date=2026-13-45",
    "/finance/daily-summary?date=foo",
    "/finance/monthly-summary?month=2026-13",
    "/finance/monthly-summary?month=x",
    "/finance/notification-batches?page=0",
  ])("answers 400 for %s", async (path) => {
    const res = await makeRequest("GET", `/api/v1${path}`, admin);
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/[ก-๙]/);
  });

  it("reads a Buddhist-era year", async () => {
    expect((await get("/finance/daily-summary?date=2569-12-23")).date).toBe("2026-12-23");
    expect((await get("/finance/monthly-summary?month=2569-12")).month).toBe("2026-12");
  });
});

describe("Finance: money that came in", () => {
  it("counts approved payments only, the same on finance and dashboard", async () => {
    const { contract } = await factories.createContractDeal(admin);
    await pay({ contract_id: contract.id, amount: 1000 });
    const waiting = await pay({ contract_id: contract.id, amount: 700 }, false);

    const daily = await get("/finance/daily-summary");
    expect(daily).toMatchObject({
      total_collected: 1000,
      cash_collected: 1000,
      transfer_collected: 0,
      pending_approval_amount: 700,
    });
    expect(daily.received_payments).toHaveLength(2);
    const monthly = await get("/finance/monthly-summary");
    expect(monthly.collected_month).toBe(1000);
    expect((await get("/finance/overview")).pending_approval_amount).toBe(700);
    expect((await dashboard()).finance).toMatchObject({
      collected_today: daily.total_collected,
      collected_month: monthly.collected_month,
      payments_today_count: 1,
      pending_approval_today: 700,
    });

    await makeRequest("PATCH", `/api/v1/payments/${waiting}/verify`, admin, { verified: false });
    const after = await get("/finance/daily-summary");
    expect(after.pending_approval_amount).toBe(0);
    expect(after.received_payments.map((p: any) => p.amount)).toEqual([1000]);
    const rejected = (await dashboard()).recent_payments.find((p: any) => p.id === waiting);
    expect(rejected.rejected_at).not.toBeNull();
  });

  it("names the customer and the purpose of money that belongs to a sale", async () => {
    const { customer } = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
    const [row] = (await get("/finance/daily-summary")).received_payments;
    expect(row).toMatchObject({ customer_name: customer.name, purpose: "down_payment", amount: 5000 });
  });
});

describe("Finance: contracts that owe only a late fee", () => {
  /** Everything paid, the first installment two days late with a fee of 100 a day */
  async function feeOnlyDeal() {
    const deal = await factories.createContractDeal(admin, {
      contract: { late_fee: { type: "fixed", value: 100, period: "day", grace_days: 0, cap_rate: null, round_down: true } },
    });
    const { contract } = deal;
    await prisma.contract.update({ where: { id: contract.id }, data: { lateFeeFrom: null } });
    await setDue(contract, 1, day(-2));
    const paidUp = await prisma.installment.findMany({ where: { contractId: contract.id } });
    for (const inst of paidUp) {
      await prisma.installment.update({ where: { id: inst.id }, data: { amountPaid: inst.amountDue, status: "paid" } });
      await prisma.payment.create({
        data: { installmentId: inst.id, contractId: contract.id, amount: inst.amountDue, paymentDate: day(0), verified: true, purpose: "installment" },
      });
    }
    return deal;
  }

  it("shows it on the due list, the register, the overview and the customer page", async () => {
    const { contract, customer } = await feeOnlyDeal();

    const due = await get("/finance/upcoming-due");
    expect(due.items).toEqual([]);
    expect(due.late_fee_only).toMatchObject([
      { contract_id: contract.id, contract_number: contract.contractNumber, late_fee: 200, customer: { id: customer.id } },
    ]);
    expect((await get("/finance/contracts"))[0]).toMatchObject({ total_outstanding: 0, late_fee_outstanding: 200 });
    expect((await get("/finance/overview")).late_fee_outstanding).toBe(200);
    expect(await get(`/customers/${customer.id}`)).toMatchObject({
      total_debt: 0,
      late_fee_debt: 200,
      contracts: [{ id: contract.id, balance: 0, late_fee_outstanding: 200 }],
    });
  });

  it("drops it once the fee is waived, or counts it as late fees when it is paid", async () => {
    const { contract, customer } = await feeOnlyDeal();
    const inst = await installment(contract);
    await prisma.lateFeeWaiver.create({
      data: { installmentId: inst.id, amount: 150, reason: "test", createdByUserId: user.id },
    });
    expect((await get("/finance/upcoming-due")).late_fee_only[0].late_fee).toBe(50);

    const before = await get("/finance/daily-summary");
    await prisma.payment.create({
      data: { installmentId: inst.id, contractId: contract.id, amount: 50, paymentDate: day(0), verified: true, isLateFee: true, purpose: "late_fee" },
    });
    expect((await get("/finance/upcoming-due")).late_fee_only).toEqual([]);
    expect((await get(`/customers/${customer.id}`)).late_fee_debt).toBe(0);
    const after = await get("/finance/daily-summary");
    expect(after.late_fees_collected).toBe(50);
    expect(after.total_collected).toBe(before.total_collected + 50);
    expect((await get("/finance/monthly-summary")).late_fees_collected_month).toBe(50);
  });

  it("shows the fee of a paid installment even when another one of the contract is on the list", async () => {
    const { contract } = await feeOnlyDeal();
    await prisma.installment.updateMany({
      where: { contractId: contract.id, installmentNumber: 2 },
      data: { status: "pending", amountPaid: 0, dueDate: day(0) },
    });
    const due = await get("/finance/upcoming-due");
    expect(due.items).toHaveLength(1);
    expect(due.items[0].late_fee).toBe(0);
    expect(due.late_fee_only[0].late_fee).toBe(200);
  });
});

describe("Reminders", () => {
  const LINE_ID = `U${"a".repeat(32)}`;

  async function remind(id: string, channel?: string) {
    const res = await makeRequest("POST", `/api/v1/finance/reminders/${id}`, admin, { channel });
    return { status: res.status, body: (await res.json()) as any };
  }

  const lastMessage = async () =>
    (await prisma.notificationLog.findFirstOrThrow({ orderBy: { createdAt: "desc" } })).message;

  it("words a reminder by the due date, with its day and what is left to pay", async () => {
    const customer = await factories.createCustomer({ lineId: LINE_ID, isLineLinked: true });
    const { contract } = await factories.createContractDeal(admin, { customer });
    await pay({ contract_id: contract.id, amount: 500 });
    const inst = await installment(contract);

    const future = await remind(inst.id, "line");
    expect(future.body).toMatchObject({ success: true, channels: ["line"], error: null });
    const early = await lastMessage();
    expect(early).toContain("แจ้งเตือนค่างวดที่จะถึงกำหนด");
    expect(early).not.toContain("ค้างชำระ");
    expect(early).toContain("2,000.00 บาท");
    expect(early).toMatch(/วันที่ \d\d\/\d\d\/20\d\d /);

    await setDue(contract, 1, day(-1));
    await remind(inst.id, "line");
    expect(await lastMessage()).toContain("แจ้งยอดค้างชำระ");
  });

  it("refuses a paid installment and a contract that is not live", async () => {
    const { contract } = await factories.createContractDeal(admin);
    await pay({ contract_id: contract.id, amount: 2500 });
    const paid = await remind((await installment(contract)).id, "line");
    expect(paid).toMatchObject({ status: 409, body: { error: "งวดนี้ชำระครบแล้ว" } });

    await cancel(contract);
    const cancelled = await remind((await installment(contract, 2)).id, "line");
    expect(cancelled).toMatchObject({ status: 409, body: { error: "สัญญานี้ไม่อยู่ระหว่างผ่อน" } });
    expect(await prisma.notificationLog.count({ where: { installmentId: { not: null } } })).toBe(0);
  });

  it("never pushes to a typed LINE handle, and says that SMS and email are not connected", async () => {
    // Typed in the form, even one that looks like a real LINE user id
    for (const lineId of ["@somchai", LINE_ID]) {
      const customer = await factories.createCustomer({ lineId });
      const { contract } = await factories.createContractDeal(admin, { customer });
      const inst = await installment(contract);
      for (const channel of ["line", "sms", "email"]) {
        const { status, body } = await remind(inst.id, channel);
        expect(status).toBe(200);
        expect(body).toMatchObject({ success: false, channels: [] });
        expect(body.error).toContain("ยังไม่ได้เชื่อมต่อผู้ให้บริการ");
      }
    }
    const logs = await prisma.notificationLog.findMany();
    expect(logs.every((l) => l.status === "failed" && l.channel !== "line" && l.sentAt === null)).toBe(true);
  });

  it("answers 400 for an unknown channel", async () => {
    const { contract } = await factories.createContractDeal(admin);
    expect((await remind((await installment(contract)).id, "fax")).status).toBe(400);
  });

  it("records why each one of a bulk send failed", async () => {
    const linked = await factories.createCustomer({ lineId: LINE_ID, isLineLinked: true });
    const { contract } = await factories.createContractDeal(admin, { customer: linked });
    await pay({ contract_id: contract.id, amount: 2500 });
    const other = await factories.createContractDeal(admin);
    const ids = [
      (await installment(contract, 1)).id,
      (await installment(contract, 2)).id,
      (await installment(other.contract)).id,
    ];

    const res = await makeRequest("POST", "/api/v1/finance/reminders/bulk", admin, { installment_ids: ids, channel: "line" });
    expect(res.status).toBe(200);
    const { data } = (await res.json()) as any;
    expect(data).toMatchObject({ sent: 1, failed: 2 });
    const errorOf = (id: string) => data.items.find((i: any) => i.installmentId === id).error;
    expect(errorOf(ids[0]!)).toBe("งวดนี้ชำระครบแล้ว");
    expect(errorOf(ids[1]!)).toBeNull();
    expect(errorOf(ids[2]!)).toContain("SMS");
  });

  it("reminds every overdue installment, with or without a sale, and no others", async () => {
    const customer = await factories.createCustomer({ lineId: LINE_ID, isLineLinked: true });
    const overdue = await factories.createContractDeal(admin, { customer });
    const cancelled = await factories.createContractDeal(admin, { customer });
    await setDue(overdue.contract, 1, day(-5));
    await setDue(overdue.contract, 2, day(0));
    await setDue(cancelled.contract, 1, day(-5));
    await cancel(cancelled.contract);
    // As on imported contracts
    await prisma.installment.updateMany({ where: { contractId: overdue.contract.id }, data: { saleId: null } });

    const res = await makeRequest("POST", "/api/v1/notifications/send-reminders", admin, { channel: "line" });
    expect(((await res.json()) as any).data).toEqual({ sent: 1, failed: 0, failures: [] });
    expect(await lastMessage()).toContain(overdue.contract.contractNumber);
  });

  it("puts the tax invoice number on the receipt", async () => {
    const customer = await factories.createCustomer({ lineId: LINE_ID, isLineLinked: true });
    const { contract } = await factories.createContractDeal(admin, { customer });
    const paymentId = await pay({ contract_id: contract.id, amount: 100 });
    const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { paymentId } });
    expect(await lastMessage()).toContain(invoice.invoiceNumber);
  });
});

describe("Printable pages", () => {
  it("load their script from where the page came from, also over plain http", async () => {
    const { contract } = await factories.createContractDeal(admin);
    const res = await makeRequest("GET", `/api/v1/contracts/${contract.id}/print/cover`, admin);
    expect(res.status).toBe(200);
    const policy = res.headers.get("content-security-policy") ?? "";
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain("upgrade-insecure-requests");
  });
});
