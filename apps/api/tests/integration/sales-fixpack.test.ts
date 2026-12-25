import { describe, it, expect, beforeEach } from "vitest";
import type { Addon, Customer, Motorcycle } from "@prisma/client";
import { factories } from "../factories";
import { generateToken, makeRequest, parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";

type Body = Record<string, any>;

let admin: string;
let staff: string;
let staffId: string;
/** Staff whose role may approve what they recorded themselves */
let trusted: string;
let trustedId: string;

beforeEach(async () => {
  const adminUser = await factories.createAdmin();
  const staffUser = await factories.createUser({ name: "พนักงาน ทดสอบ" });
  staffId = staffUser.id;
  admin = generateToken({ email: adminUser.email, role: "admin" }, adminUser.id);
  staff = generateToken({ email: staffUser.email, role: "staff" }, staffUser.id);
  const role = await factories.createRole(["sales.view", "sales.edit", "payments.approve_payment", "payments.approve_own"]);
  const trustedUser = await factories.createUser({ roleId: role.id });
  trustedId = trustedUser.id;
  trusted = generateToken({ email: trustedUser.email, role: "staff" }, trustedUser.id);
});

async function call(method: string, path: string, token: string, body?: Body) {
  const res = await makeRequest(method, `/api/v1${path}`, token, body);
  return { status: res.status, body: (await res.json()) as Body };
}

async function sell(
  token: string,
  body: Body = {},
  parts: { customer?: Customer; motorcycle?: Motorcycle } = {}
) {
  const customer = parts.customer ?? (await factories.createCustomer());
  const motorcycle = parts.motorcycle ?? (await factories.createMotorcycle());
  const res = await call("POST", "/sales", token, {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: motorcycle.id,
    total_price: 25000,
    payment_method: "installment",
    ...(body.payment_method !== "cash" && { down_payment: 0 }),
    ...body,
  });
  return { ...res, sale: res.body.data as Body, customer, motorcycle };
}

const cancel = (token: string, id: string, reason: string | undefined = "ลูกค้าเปลี่ยนใจ") =>
  call("PATCH", `/sales/${id}`, token, { status: "cancelled", cancel_reason: reason });
const helmet = (data: Partial<Addon> = {}) =>
  factories.createAddon({ name: "หมวกกันน็อก", type: "accessory", price: 1200 as never, stockQty: 5, ...data });
const stockOf = async (id: string) => (await prisma.addon.findUniqueOrThrow({ where: { id } })).stockQty;
const paymentsOf = (saleId: string) => prisma.payment.findMany({ where: { saleId }, orderBy: { purpose: "asc" } });

describe("Creating a sale", () => {
  it("gives simultaneous cash sales their own invoice numbers", async () => {
    const pairs = await Promise.all(
      [1, 2, 3].map(async () => ({
        customer: await factories.createCustomer(),
        motorcycle: await factories.createMotorcycle(),
      }))
    );
    const results = await parallel(3, (i) => sell(trusted, { payment_method: "cash" }, pairs[i]));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const invoices = await prisma.taxInvoice.findMany();
    expect(new Set(invoices.map((i) => i.invoiceNumber)).size).toBe(3);
  });

  it("takes the net price for a cash sale, whatever down payment is sent", async () => {
    const r = await sell(trusted, { payment_method: "cash", discount_amount: 1670.5, down_payment: 25000 });
    expect(r.status).toBe(201);
    expect(Number(r.sale.downPayment)).toBe(23329.5);
    expect(Number(r.sale.financeAmount)).toBe(0);
    expect(r.sale.saleDate.slice(0, 10)).toBe(todayIso());

    const [payment, ...others] = await paymentsOf(r.sale.id);
    expect(others).toEqual([]);
    expect(payment).toMatchObject({ purpose: "motorcycle", verified: true, recordedByUserId: trustedId, verifiedByUserId: trustedId });
    expect(Number(payment!.amount)).toBe(23329.5);
    const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { saleId: r.sale.id } });
    expect(Number(invoice.totalAmount)).toBe(23329.5);
    expect(r.sale.cashApproved).toBe(true);
  });

  it("leaves the cash of a seller who may not approve their own entries to someone else", async () => {
    const r = await sell(staff, { payment_method: "cash" });
    expect([r.status, r.sale.cashApproved, r.sale.status]).toEqual([201, false, "completed"]);
    const [payment] = await paymentsOf(r.sale.id);
    expect(payment).toMatchObject({ purpose: "motorcycle", verified: false, verifiedByUserId: null, recordedByUserId: staffId });
    expect(await prisma.taxInvoice.count()).toBe(0);
    expect((await prisma.motorcycle.findUniqueOrThrow({ where: { id: r.motorcycle.id } })).status).toBe("sold");

    const verify = (token: string) => call("PATCH", `/payments/${payment!.id}/verify`, token, { verified: true });
    expect((await verify(staff)).status).toBe(403);
    expect((await verify(trusted)).status).toBe(200);
    const invoices = await prisma.taxInvoice.findMany({ where: { saleId: r.sale.id } });
    expect(invoices.map((i) => [i.type, Number(i.totalAmount)])).toEqual([["motorcycle", 25000]]);
    const { body } = await call("GET", `/sales/${r.sale.id}`, staff);
    expect(body.data.receivables).toMatchObject([{ purpose: "motorcycle", approved: 25000, outstanding: 0 }]);
    // approve_own alone, without approve_payment, approves nothing
    const half = await factories.createRole(["sales.edit", "payments.approve_own"]);
    const user = await factories.createUser({ roleId: half.id });
    const other = await sell(generateToken({ email: user.email, role: "staff" }, user.id), { payment_method: "cash" });
    expect(other.sale.cashApproved).toBe(false);
  });

  it("refuses a financed add-on on a cash sale and leaves the stock alone", async () => {
    const addon = await helmet();
    const r = await sell(staff, {
      payment_method: "cash",
      addons: [{ id: addon.id, billing_option: "included_in_finance" }],
    });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("รวมในยอดจัด");
    expect(await stockOf(addon.id)).toBe(5);
    expect((await prisma.motorcycle.findUniqueOrThrow({ where: { id: r.motorcycle.id } })).status).toBe("in_stock");
  });

  it("takes a second new finance company, and reuses one with the same name", async () => {
    const names = ["ลิสซิ่ง เอ", "ลิสซิ่ง บี", "ลิสซิ่ง บี"];
    const results = [];
    for (const name of names) {
      results.push(await sell(staff, { payment_method: "finance_company", finance_company_name: name }));
    }
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    const companies = await prisma.customer.findMany({ where: { type: "finance" } });
    expect(companies.map((c) => c.name).sort()).toEqual(["ลิสซิ่ง บี", "ลิสซิ่ง เอ"].sort());
    for (const c of companies) expect(c.idCardNumber).toMatch(/^FI-[A-Z0-9]{10}$/);
  });

  it("writes down what each payment is for, also when the amounts are equal", async () => {
    const addon = await helmet();
    const financed = await helmet({ name: "กล่องท้าย", price: 900.25 as never });
    const r = await sell(staff, {
      payment_method: "finance_company",
      finance_company_name: "ลิสซิ่ง ซี",
      down_payment: 5000,
      commission_amount: 5000,
      addons: [
        { id: addon.id, billing_option: "pay_separately" },
        { id: financed.id, billing_option: "included_in_finance" },
      ],
    });
    expect(r.status).toBe(201);
    const rows = await paymentsOf(r.sale.id);
    expect(rows.map((p) => [p.purpose, Number(p.amount)])).toEqual([
      ["addon", 1200],
      ["commission", 5000],
      ["down_payment", 5000],
      ["finance_payout", 20900.25],
    ]);
    expect(rows.every((p) => !p.verified && p.recordedByUserId === staffId)).toBe(true);
  });

  it("answers in Thai: bike already sold, add-on out of stock, down payment too high, price too large", async () => {
    const first = await sell(staff);
    const again = await sell(staff, {}, { motorcycle: first.motorcycle });
    expect([again.status, again.body.error]).toEqual([409, "รถคันนี้ถูกขายไปแล้ว"]);

    const none = await helmet({ stockQty: 0 });
    const out = await sell(staff, { addons: [{ id: none.id, billing_option: "free_gift" }] });
    expect([out.status, out.body.error]).toEqual([400, `"หมวกกันน็อก" หมดสต็อก`]);
    expect((await prisma.motorcycle.findUniqueOrThrow({ where: { id: out.motorcycle.id } })).status).toBe("in_stock");

    const down = await sell(staff, { discount_amount: 500, down_payment: 25000 });
    expect([down.status, down.body.error]).toEqual([400, "เงินดาวน์ต้องไม่เกินราคาหลังหักส่วนลด"]);

    const huge = await sell(staff, { total_price: 1e13 });
    expect(huge.status).toBe(400);
    expect(huge.body.details.fieldErrors.total_price[0]).toContain("มากเกินกำหนด");
  });
});

describe("Cancelling a sale", () => {
  it("happens once when three people cancel together", async () => {
    const addon = await helmet();
    const r = await sell(staff, { addons: [{ id: addon.id, billing_option: "pay_separately" }], down_payment: 3000 });
    expect(await stockOf(addon.id)).toBe(4);

    const results = await parallel(3, () => cancel(staff, r.sale.id));
    expect(results.map((x) => x.status).sort()).toEqual([200, 409, 409]);
    expect(await stockOf(addon.id)).toBe(5);

    const ok = results.find((x) => x.status === 200)!;
    expect(ok.body.approved_amount).toBe(0);
    expect(ok.body.data.notes).toBe("[ยกเลิก] ลูกค้าเปลี่ยนใจ");
    expect((await prisma.motorcycle.findUniqueOrThrow({ where: { id: r.motorcycle.id } })).status).toBe("in_stock");
    const rows = await paymentsOf(r.sale.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((p) => p.rejectedAt && p.rejectedByUserId === staffId)).toBe(true);
  });

  it("writes the reason on the payments it rejects, not on the approved ones", async () => {
    const addon = await helmet();
    const strap = await helmet({ name: "สายรัด", price: 300 as never });
    const { sale } = await sell(staff, {
      down_payment: 3000,
      addons: [
        { id: addon.id, billing_option: "pay_separately" },
        { id: strap.id, billing_option: "pay_separately" },
      ],
    });
    const before = await paymentsOf(sale.id);
    const down = before.find((p) => p.purpose === "down_payment")!;
    const paid = before.find((p) => p.addonId === strap.id)!;
    const waiting = before.find((p) => p.addonId === addon.id)!;
    await prisma.payment.update({ where: { id: waiting.id }, data: { notes: null } });
    expect((await call("PATCH", `/payments/${paid.id}/verify`, admin, { verified: true })).status).toBe(200);

    expect((await cancel(admin, sale.id, "จองผิดคัน")).status).toBe(200);
    const after = new Map((await paymentsOf(sale.id)).map((p) => [p.id, p]));
    expect(down.notes).toBeTruthy();
    expect(after.get(down.id)!.notes).toBe(`${down.notes}\n[Rejected] ยกเลิกรายการขาย: จองผิดคัน`);
    expect(after.get(waiting.id)!.notes).toBe("[Rejected] ยกเลิกรายการขาย: จองผิดคัน");
    for (const id of [down.id, waiting.id]) expect(after.get(id)!.rejectedAt).not.toBeNull();
    expect(after.get(paid.id)).toMatchObject({ verified: true, rejectedAt: null, notes: paid.notes });
  });

  it("needs a reason", async () => {
    const r = await sell(staff);
    for (const reason of [undefined, "  ", "ab", "ก".repeat(501)]) {
      const res = await call("PATCH", `/sales/${r.sale.id}`, staff, { status: "cancelled", cancel_reason: reason });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain("เหตุผล");
    }
    expect((await prisma.sale.findUniqueOrThrow({ where: { id: r.sale.id } })).status).toBe("active");
  });

  it("is refused while a contract of it is not cancelled", async () => {
    const { sale, contract, motorcycle } = await factories.createContractDeal(admin);
    for (const status of ["active", "defaulted", "completed"] as const) {
      await prisma.contract.update({ where: { id: contract.id }, data: { status } });
      const res = await cancel(admin, sale.id);
      expect(res.status).toBe(409);
      expect(res.body.error).toContain(contract.contractNumber);
    }
    expect((await prisma.motorcycle.findUniqueOrThrow({ where: { id: motorcycle.id } })).status).toBe("sold");
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
    expect((await cancel(admin, sale.id)).status).toBe(200);
  });

  it("is for the admin only once money was approved, and keeps that money", async () => {
    const r = await sell(trusted, { payment_method: "cash" });
    const refused = await cancel(staff, r.sale.id);
    expect([refused.status, refused.body.error]).toEqual([403, "รายการขายนี้รับเงินแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ"]);

    const done = await cancel(admin, r.sale.id);
    expect(done.status).toBe(200);
    expect(done.body.approved_amount).toBe(25000);
    expect((await paymentsOf(r.sale.id))[0]).toMatchObject({ verified: true, rejectedAt: null });

    const reopen = await call("PATCH", `/sales/${r.sale.id}`, admin, { status: "active" });
    expect(reopen.status).toBe(409);
  });

  it("settles with an approval made at the same moment", async () => {
    for (let i = 0; i < 5; i++) {
      const { sale } = await sell(staff, { down_payment: 3000 });
      const [payment] = await paymentsOf(sale.id);
      const [, done] = await Promise.all([
        call("PATCH", `/payments/${payment!.id}/verify`, admin, { verified: true }),
        cancel(admin, sale.id),
      ]);
      expect(done.status).toBe(200);
      const after = (await paymentsOf(sale.id))[0]!;
      // Either it was approved and reported, or it was rejected with the sale
      expect(after.verified).toBe(after.rejectedAt === null);
      expect(done.body.approved_amount).toBe(after.verified ? 3000 : 0);
    }
  });

  it("counts money approved on a contract that was cancelled", async () => {
    const { sale, contract } = await factories.createContractDeal(admin);
    const installment = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id } });
    await prisma.payment.create({
      data: {
        contractId: contract.id,
        installmentId: installment.id,
        amount: 2500,
        paymentDate: new Date(),
        verified: true,
        purpose: "installment",
      },
    });
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
    expect((await cancel(staff, sale.id)).status).toBe(403);
    expect((await cancel(admin, sale.id)).body.approved_amount).toBe(2500);
  });
});

describe("Other changes to a sale", () => {
  it("clears the note, and completes only without open installments", async () => {
    const { sale, contract } = await factories.createContractDeal(admin, { sale: { notes: "ฝากไว้ก่อน" } });
    const cleared = await call("PATCH", `/sales/${sale.id}`, admin, { notes: "" });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.notes).toBeNull();

    expect((await call("PATCH", `/sales/${sale.id}`, admin, { status: "completed" })).status).toBe(409);
    // Installments of a cancelled contract are no longer owed
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
    expect((await call("PATCH", `/sales/${sale.id}`, admin, { status: "completed" })).status).toBe(200);
  });
});

describe("A sale and its down payment", () => {
  it("is not completed by hand before the down payment is approved", async () => {
    const { sale, contract } = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
    const complete = () => call("PATCH", `/sales/${sale.id}`, admin, { status: "completed" });
    const refused = await complete();
    expect([refused.status, refused.body.error]).toEqual([
      409,
      "ยังไม่ได้รับเงินดาวน์ครบ (รวมที่รออนุมัติ) ปิดรายการขายไม่ได้",
    ]);
    const [down] = await paymentsOf(sale.id);
    await call("PATCH", `/payments/${down!.id}/verify`, admin, { verified: true });
    expect((await complete()).status).toBe(200);
  });
});

describe("Reading sales", () => {
  it("says what was received on a cancelled contract", async () => {
    const { sale, contract } = await factories.createContractDeal(admin);
    const inst = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id } });
    const row = { amount: 700, paymentDate: new Date(), installmentId: inst.id, purpose: "installment" };
    await prisma.payment.createMany({
      data: [
        { ...row, contractId: contract.id, verified: true },
        { ...row, verified: true }, // hangs only on the installment
        { ...row, contractId: contract.id, verified: false },
      ],
    });
    expect((await call("PATCH", `/contracts/${contract.id}`, admin, { status: "cancelled" })).status).toBe(200);
    const { body } = await call("GET", `/sales/${sale.id}`, staff);
    expect(body.data.cancelledContracts).toEqual([
      { id: contract.id, contractNumber: contract.contractNumber, approvedAmount: 1400 },
    ]);
  });

  it("shows only the schedule of the contract in force", async () => {
    const { sale, contract, customer } = await factories.createContractDeal(admin);
    const before = await call("GET", `/sales/${sale.id}`, admin);
    expect(before.body.data.linkedContract.id).toBe(contract.id);
    expect(before.body.data.installments).toHaveLength(10);

    await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
    const without = await call("GET", `/sales/${sale.id}`, admin);
    expect(without.body.data.linkedContract).toBeNull();
    expect(without.body.data.installments).toEqual([]);
    expect(without.body.data.cancelledContracts).toEqual([
      { id: contract.id, contractNumber: contract.contractNumber, approvedAmount: 0 },
    ]);

    const next = await call("POST", "/contracts", admin, {
      customer_id: customer.id,
      interest_method: "flat_monthly",
      interest_rate: 0,
      installment_rounding: 0,
      num_installments: 6,
      start_date: todayIso(),
      sale_ids: [sale.id],
      late_fee: null,
    });
    expect(next.status).toBe(201);
    const replaced = await call("GET", `/sales/${sale.id}`, admin);
    expect(replaced.body.data.linkedContract.id).toBe(next.body.data.id);
    expect(replaced.body.data.installments).toHaveLength(6);
  });

  it("says what is received, waiting, rejected and still to collect", async () => {
    const addon = await helmet();
    const { sale } = await sell(staff, {
      down_payment: 3000,
      addons: [{ id: addon.id, billing_option: "pay_separately" }],
    });
    const down = await prisma.payment.findFirstOrThrow({ where: { saleId: sale.id, purpose: "down_payment" } });
    await prisma.payment.update({ where: { id: down.id }, data: { rejectedAt: new Date(), notes: "[Rejected] สลิปไม่ชัด" } });

    const { body } = await call("GET", `/sales/${sale.id}`, staff);
    const zero = { approved: 0, pending: 0, rejected: 0, outstanding: 0 };
    expect(body.data.receivables).toEqual([
      { ...zero, purpose: "down_payment", addon_id: null, label: "เงินดาวน์", expected: 3000, rejected: 3000, outstanding: 3000 },
      { ...zero, purpose: "addon", addon_id: addon.id, label: "หมวกกันน็อก", expected: 1200, pending: 1200 },
    ]);
    expect(body.data.payments).toHaveLength(2);
    expect(body.data.payments.find((p: Body) => p.id === down.id)).toMatchObject({
      purpose: "down_payment",
      verified: false,
      notes: "[Rejected] สลิปไม่ชัด",
      recordedBy: { id: staffId, name: "พนักงาน ทดสอบ" },
      taxInvoices: [],
    });
    expect(body.data.soldBy).toEqual({ id: staffId, name: "พนักงาน ทดสอบ" });
    expect(body.data.approvedAmount).toBe(0);
    expect(JSON.stringify(body)).not.toMatch(/costPrice|costVat/);
  });

  it("finds sales by customer, phone, chassis and engine number", async () => {
    const customer = await factories.createCustomer({ name: "สมมุติ ใจดี", phone: "0800000123" });
    const target = await sell(staff, {}, { customer });
    await sell(staff);
    const { chassisNumber, engineNumber } = target.motorcycle;
    for (const q of [" สมมุติ ", "0800000123", chassisNumber.slice(-10), engineNumber.toLowerCase()]) {
      const { status, body } = await call("GET", `/sales?q=${encodeURIComponent(q)}`, staff);
      expect(status).toBe(200);
      expect(body.data.map((s: Body) => s.id)).toEqual([target.sale.id]);
      expect(body.total).toBe(1);
    }
    expect((await call("GET", "/sales?q=", staff)).body.total).toBe(2);
    expect((await call("GET", "/sales?q=ไม่มีจริง", staff)).body.total).toBe(0);
  });

  it("refuses filters and pages that do not exist", async () => {
    for (const query of ["status=foo", "payment_method=foo", "page=-1", "page=x", "limit=101"]) {
      const { status, body } = await call("GET", `/sales?${query}`, staff);
      expect([query, status]).toEqual([query, 400]);
      expect(body.error).toMatch(/[ก-๙]/);
    }
  });

  it("answers 404 in Thai for a sale that does not exist", async () => {
    const res = await call("GET", "/sales/00000000-0000-0000-0000-000000000000", staff);
    expect([res.status, res.body.error]).toEqual([404, "ไม่พบรายการขาย"]);
    expect((await cancel(staff, "00000000-0000-0000-0000-000000000000")).status).toBe(404);
  });
});
