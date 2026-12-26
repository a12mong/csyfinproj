import { beforeEach, describe, expect, it } from "vitest";
import type { Customer } from "@prisma/client";
import { testPrisma as prisma } from "../setup";
import { factories } from "../factories";
import { asRead, generateToken, makeRequest, parallel, postPayment, todayIso } from "../helpers";
import { DEFAULT_SHOP } from "../../src/lib/shop";

const API = "/api/v1/contracts";

let admin: string;
let staff: string;
let viewer: string;

/** A signed-in user with exactly these rights. */
async function tokenWith(...permissions: string[]) {
  const role = await factories.createRole(permissions);
  const user = await factories.createUser({ roleId: role.id });
  return generateToken({ email: user.email, role: "staff" }, user.id);
}

async function call(method: string, path: string, token: string, body?: unknown) {
  const res = await makeRequest(method, path, token, body);
  return { status: res.status, body: (await res.json()) as any };
}

async function newSale(customer: Customer, extra: Record<string, unknown> = {}) {
  const bike = await factories.createMotorcycle();
  const { status, body } = await call("POST", "/api/v1/sales", admin, {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: bike.id,
    total_price: 60000,
    down_payment: 0,
    payment_method: "installment",
    ...extra,
  });
  expect(status).toBe(201);
  return { id: body.data.id as string, bike };
}

const terms = (customer: Customer, saleIds: string[], extra: Record<string, unknown> = {}) => ({
  customer_id: customer.id,
  interest_method: "flat_monthly",
  interest_rate: 1,
  installment_rounding: 0,
  num_installments: 12,
  start_date: todayIso(),
  sale_ids: saleIds,
  late_fee: null,
  ...extra,
});

const html = async (id: string, page: "cover" | "full", token: string) => {
  const res = await makeRequest("GET", `${API}/${id}/print/${page}`, token);
  expect(res.status).toBe(200);
  return res.text();
};

const statusOf = async (saleId: string) =>
  (await prisma.sale.findUniqueOrThrow({ where: { id: saleId } })).status;

beforeEach(async () => {
  const adminUser = await factories.createAdmin();
  admin = generateToken({ email: adminUser.email, role: "admin" }, adminUser.id);
  staff = await tokenWith("contracts.view", "contracts.edit", "payments.view", "payments.edit");
  viewer = await tokenWith("contracts.view");
});

describe("POST /contracts", () => {
  it("puts a sale on one contract only, however many people confirm together", async () => {
    const customer = await factories.createCustomer();
    const sale = await newSale(customer);
    const results = await parallel(4, () => call("POST", API, admin, terms(customer, [sale.id])));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    const made = results.find((r) => r.status === 201)!.body.data;
    for (const r of results.filter((r) => r.status === 409)) {
      expect(r.body.error).toBe(`รายการขายนี้มีสัญญา ${made.contractNumber} อยู่แล้ว`);
    }
    expect(await prisma.contract.count()).toBe(1);
    expect(await prisma.installment.count()).toBe(12);

    // Once that contract is cancelled the sale is free again
    await call("PATCH", `${API}/${made.id}`, admin, { status: "cancelled" });
    expect((await call("POST", API, admin, terms(customer, [sale.id]))).status).toBe(201);
  });

  it("refuses a cancelled sale, another customer's sale and an unknown sale", async () => {
    const customer = await factories.createCustomer();
    const sale = await newSale(customer);
    const other = await factories.createCustomer();
    expect((await call("POST", API, admin, terms(other, [sale.id]))).status).toBe(400);
    await prisma.sale.update({ where: { id: sale.id }, data: { status: "cancelled" } });
    const cancelled = await call("POST", API, admin, terms(customer, [sale.id]));
    expect(cancelled.status).toBe(409);
    expect(cancelled.body.error).toContain("ทำสัญญาไม่ได้");
    const unknown = await call("POST", API, admin, terms(customer, ["11111111-1111-4111-8111-111111111111"]));
    expect(unknown.status).toBe(404);
  });

  it("reads a Buddhist-era start date and refuses dates out of range", async () => {
    const customer = await factories.createCustomer();
    const make = (start_date: string) =>
      call("POST", API, admin, terms(customer, [], { total_principal: 1000, start_date }));
    const buddhist = todayIso().replace(/^\d{4}/, (y) => String(Number(y) + 543));
    const ok = await make(buddhist);
    expect(ok.status).toBe(201);
    expect(ok.body.data.startDate.slice(0, 10)).toBe(todayIso());

    for (const bad of ["1999-12-31", "2099-01-01", "2026-02-30", "23/12/2026"]) {
      const res = await make(bad);
      expect(res.status, bad).toBe(400);
      expect(res.body.details.fieldErrors.start_date[0]).toMatch(/วันที่/);
    }
  });

  it("accepts a principal that differs from the sales, with a warning", async () => {
    const customer = await factories.createCustomer();
    const [a, b] = [await newSale(customer), await newSale(customer)];
    const same = await call("POST", API, admin, terms(customer, [a.id], { total_principal: 60000.5 }));
    expect(same.status).toBe(201);
    expect(same.body.warnings).toBeUndefined();
    const more = await call("POST", API, admin, terms(customer, [b.id], { total_principal: 70000 }));
    expect(more.status).toBe(201);
    expect(more.body.warnings).toHaveLength(1);
    expect(more.body.warnings[0]).toContain("ยอดจัดไม่ตรงกับยอดจัดของรายการขาย");
  });

  it("tells a contract with no late fee on purpose from one never set", async () => {
    const customer = await factories.createCustomer();
    const make = (late_fee?: null) =>
      call("POST", API, admin, terms(customer, [], { total_principal: 1000, late_fee }));
    const [none, unset] = [await make(null), await make(undefined)];
    const stored = (id: string) =>
      prisma.contract.findUniqueOrThrow({ where: { id }, select: { lateFeeType: true, lateFeeValue: true } });
    const decided = await stored(none.body.data.id);
    expect(decided.lateFeeType).toBeNull();
    expect(Number(decided.lateFeeValue)).toBe(0);
    expect(decided.lateFeeValue).not.toBeNull();
    expect(await stored(unset.body.data.id)).toEqual({ lateFeeType: null, lateFeeValue: null });
  });
});

describe("PATCH /contracts/:id", () => {
  it("refuses to close a contract that still owes, for staff and admin", async () => {
    const { contract, sale } = await factories.createContractDeal(admin);
    for (const token of [staff, admin]) {
      const res = await call("PATCH", `${API}/${contract.id}`, token, { status: "completed" });
      expect(res.status).toBe(409);
      expect(res.body.error).toMatch(/^ยังปิดสัญญาไม่ได้: ค้างค่างวด 25,000/);
    }
    // Paid in full but not approved yet
    await prisma.installment.updateMany({
      where: { contractId: contract.id },
      data: { status: "paid", amountPaid: 2500 },
    });
    const payment = await prisma.payment.create({
      data: { contractId: contract.id, amount: 25000, paymentDate: new Date(todayIso()), paymentChannel: "cash" },
    });
    const waiting = await call("PATCH", `${API}/${contract.id}`, staff, { status: "completed" });
    expect(waiting.status).toBe(409);
    expect(waiting.body.error).toContain("รออนุมัติ 1 รายการ");

    await prisma.payment.update({ where: { id: payment.id }, data: { verified: true } });
    expect((await call("PATCH", `${API}/${contract.id}`, staff, { status: "completed" })).status).toBe(200);
    expect(await statusOf(sale.id)).toBe("completed");
  });

  it("refuses to close while only a late fee is owed, also without the late fee right", async () => {
    const { contract } = await factories.createContractDeal(admin, {
      contract: {
        num_installments: 1,
        late_fee: { type: "fixed", value: 260, period: "once", grace_days: 0, cap_rate: null, round_down: true },
      },
    });
    const day = 86_400_000;
    const today = new Date(todayIso()).getTime();
    await prisma.installment.updateMany({
      where: { contractId: contract.id },
      data: { status: "paid", amountPaid: 25000, dueDate: new Date(today - 40 * day) },
    });
    const inst = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id } });
    await prisma.payment.create({
      data: {
        contractId: contract.id, installmentId: inst.id, amount: 25000, verified: true,
        paymentDate: new Date(today - 10 * day), paymentChannel: "cash",
      },
    });
    const res = await call("PATCH", `${API}/${contract.id}`, staff, { status: "completed" });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("ค่าปรับ 260");
  });

  it("does not reopen a contract whose sale was cancelled", async () => {
    const { contract, sale } = await factories.createContractDeal(admin);
    for (const from of ["completed", "defaulted"] as const) {
      await prisma.contract.update({ where: { id: contract.id }, data: { status: from } });
      await prisma.sale.update({ where: { id: sale.id }, data: { status: "cancelled" } });
      const res = await call("PATCH", `${API}/${contract.id}`, admin, { status: "active" });
      expect(res.status).toBe(409);
      expect(res.body.error).toContain("ถูกยกเลิกแล้ว");
      expect(await statusOf(sale.id)).toBe("cancelled");
    }
  });

  it("moves between active and defaulted together with the sale", async () => {
    const { contract, sale } = await factories.createContractDeal(admin);
    const set = async (status: string) => (await call("PATCH", `${API}/${contract.id}`, staff, { status })).status;
    expect(await set("defaulted")).toBe(200);
    expect(await statusOf(sale.id)).toBe("defaulted");
    expect(await set("active")).toBe(200);
    expect(await statusOf(sale.id)).toBe("active");
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "completed" } });
    expect(await set("defaulted")).toBe(409);
    expect(await set("cancelled")).toBe(200);
    expect(await set("active")).toBe(409);
  });

  it("says what money is left when a contract is cancelled", async () => {
    const { contract } = await factories.createContractDeal(admin);
    const [first] = [await postPayment(admin, { contract_id: contract.id, amount: 300 })];
    expect((await postPayment(admin, { contract_id: contract.id, amount: 200 })).status).toBe(201);
    const { data } = (await first.json()) as any;
    expect((await call("PATCH", `/api/v1/payments/${data.id}/verify`, admin, { verified: true })).status).toBe(200);
    const res = await call("PATCH", `${API}/${contract.id}`, admin, { status: "cancelled" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ pending_payments: 1, approved_amount: 300 });
  });

  it("lets only the admin cancel a contract that received money", async () => {
    const cancel = (id: string, token: string) => call("PATCH", `${API}/${id}`, token, { status: "cancelled" });
    const paid = await factories.createContractDeal(admin);
    const payment = ((await (await postPayment(admin, { contract_id: paid.contract.id, amount: 300 })).json()) as any).data;
    await call("PATCH", `/api/v1/payments/${payment.id}/verify`, admin, { verified: true });
    const refused = await cancel(paid.contract.id, staff);
    expect([refused.status, refused.body.error]).toEqual([403, "สัญญานี้รับเงินแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ"]);
    expect((await call("PATCH", `${API}/${paid.contract.id}`, staff, { notes: "โทรแล้ว" })).status).toBe(200);
    expect((await cancel(paid.contract.id, admin)).status).toBe(200);

    // Recorded but not approved: staff may
    const waiting = await factories.createContractDeal(admin);
    await postPayment(admin, { contract_id: waiting.contract.id, amount: 300 });
    expect((await cancel(waiting.contract.id, staff)).status).toBe(200);
  });

  it("closed by hand, leaves a sale open whose down payment is not approved", async () => {
    const { contract, sale } = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
    await prisma.installment.updateMany({ where: { contractId: contract.id }, data: { status: "paid", amountPaid: 2000 } });
    expect((await call("PATCH", `${API}/${contract.id}`, staff, { status: "completed" })).status).toBe(200);
    expect(await statusOf(sale.id)).toBe("active");
  });

  it("clears the note when it is emptied", async () => {
    const { contract } = await factories.createContractDeal(admin, { contract: { notes: "เดิม" } });
    const note = async () => (await prisma.contract.findUniqueOrThrow({ where: { id: contract.id } })).notes;
    expect(await note()).toBe("เดิม");
    const res = await call("PATCH", `${API}/${contract.id}`, staff, { notes: "" });
    expect(res.status).toBe(200);
    expect(await note()).toBeNull();
  });
});

describe("POST /contracts/:id/generate-installments", () => {
  it("writes the schedule once, however many people ask together", async () => {
    const { contract } = await factories.createContractDeal(admin, { contract: { generate_installments: false } });
    const generate = () => call("POST", `${API}/${contract.id}/generate-installments`, staff);
    const results = await parallel(4, generate);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect(await prisma.installment.count({ where: { contractId: contract.id } })).toBe(10);
  });

  it("refuses a cancelled contract", async () => {
    const { contract } = await factories.createContractDeal(admin, { contract: { generate_installments: false } });
    await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
    const res = await call("POST", `${API}/${contract.id}/generate-installments`, staff);
    expect([res.status, res.body.error]).toEqual([409, "สร้างตารางค่างวดได้เฉพาะสัญญาที่กำลังผ่อน"]);
    expect(await prisma.installment.count({ where: { contractId: contract.id } })).toBe(0);
  });
});

describe("GET /contracts", () => {
  it("finds a phone number however it was typed or saved", async () => {
    const dashed = await factories.createContractDeal(admin, {
      customer: await factories.createCustomer({ phone: "080-000-0456" }),
    });
    const plain = await factories.createContractDeal(admin, {
      customer: await factories.createCustomer({ phone: "0800000789" }),
    });
    const find = async (q: string) =>
      (await call("GET", `${API}?q=${encodeURIComponent(q)}`, admin)).body.data.map((c: any) => c.id);
    for (const q of ["0800000456", "080 000 0456", "080-000-0456"]) expect(await find(q)).toEqual([dashed.contract.id]);
    expect(await find("080-000-0789")).toEqual([plain.contract.id]);
  });

  it("finds by number, customer name and phone, and takes several statuses", async () => {
    const customer = await factories.createCustomer({ name: "ทดสอบ ค้นหา", phone: "0800000123" });
    const a = await factories.createContractDeal(admin, { customer });
    const b = await factories.createContractDeal(admin);
    await prisma.contract.update({ where: { id: b.contract.id }, data: { status: "defaulted" } });
    const find = async (query: string) => {
      const res = await call("GET", `${API}?${query}`, admin);
      expect(res.status).toBe(200);
      return res.body.data.map((c: any) => c.id).sort();
    };
    const q = (text: string) => find(`q=${encodeURIComponent(text)}`);
    expect(await q("  ค้นหา ")).toEqual([a.contract.id]);
    expect(await q("0800000123")).toEqual([a.contract.id]);
    expect(await q(` ${b.contract.contractNumber} `)).toEqual([b.contract.id]);
    expect(await find("status=active,defaulted")).toEqual([a.contract.id, b.contract.id].sort());
    expect(await find("status=defaulted")).toEqual([b.contract.id]);
    expect((await call("GET", `${API}?status=foo`, admin)).status).toBe(400);
    expect((await call("GET", `${API}?limit=1000`, admin)).status).toBe(400);
  });
});

describe("PUT /contracts/:id/schedule", () => {
  it("refuses a form opened before someone else saved", async () => {
    const { contract } = await factories.createContractDeal(admin, { contract: { interest_rate: 1 } });
    const detail = async () => (await call("GET", `${API}/${contract.id}`, admin)).body.data;
    const opened = await detail();
    const firstDue = new Date(new Date(opened.installments[0].dueDate).getTime() + 3 * 86_400_000);
    const save = (expected_updated_at: string, date: Date) =>
      call("PUT", `${API}/${contract.id}/schedule`, admin, {
        num_installments: 10,
        first_due_date: date.toISOString().slice(0, 10),
        monthly_amount: Number(opened.installments[0].amountDue),
        reason: "ลูกค้าขอเลื่อนวัน",
        expected_updated_at,
      });
    // Only the dates move: the contract's own figures stay the same
    expect((await save(opened.updatedAt, firstDue)).status).toBe(200);
    const stale = await save(opened.updatedAt, new Date(firstDue.getTime() + 86_400_000));
    expect(stale.status).toBe(409);
    expect(stale.body.error).toBe("ตารางนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาเปิดใหม่");
    const now = await detail();
    expect(now.installments[0].dueDate).toBe(firstDue.toISOString());
    expect((await save(now.updatedAt, new Date(firstDue.getTime() + 86_400_000))).status).toBe(200);
  });
});

describe("printed contracts", () => {
  it("lists every motorcycle and adds up prices and down payments", async () => {
    const customer = await factories.createCustomer();
    const a = await newSale(customer, { down_payment: 10000, discount_amount: 1500 });
    const b = await newSale(customer, { down_payment: 5000 });
    const { body } = await call("POST", API, admin, terms(customer, [a.id, b.id]));
    // 58,500 + 60,000 cash, 15,000 down, 103,500 financed at 1% x 12
    for (const page of ["cover", "full"] as const) {
      const text = await html(body.data.id, page, admin);
      for (const { bike } of [a, b]) {
        expect(text).toContain(bike.chassisNumber);
        expect(text).toContain(bike.engineNumber);
      }
      expect(text).toContain("15,000.00 บาท");
      expect(text).toContain("103,500.00 บาท");
      expect(text).toContain("130,920.00 บาท");
      expect(text).toContain(asRead(todayIso()));
      expect(text).toContain("data-print");
      expect(text).toContain('src="/api/v1/static/print.js"');
      expect(text).not.toContain("onclick");
    }
    expect(await html(body.data.id, "cover", admin)).toContain("118,500.00 บาท");

    // The paper itself carries its number and where the shop is, not only the browser title
    const full = await html(body.data.id, "full", admin);
    const paper = full.slice(full.indexOf("<body>"));
    expect(paper).toContain(`เลขที่สัญญา: ${body.data.contractNumber}`);
    expect(paper).toContain(`สำนักงานตั้งอยู่เลขที่ ${DEFAULT_SHOP.address} ซึ่งต่อไป`);
    expect(paper).not.toContain("เลขที่...");
  });

  it("says how much of the down payment is really received", async () => {
    const { contract, sale } = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
    const down = await prisma.payment.findFirstOrThrow({ where: { saleId: sale.id } });
    expect(await html(contract.id, "cover", admin)).toMatch(/เงินดาวน์ตามสัญญา:.*5,000\.00 บาท \(ชำระแล้ว 0\.00 บาท\)/);
    const before = await html(contract.id, "full", admin);
    expect(before).toContain("ตกลงชำระเงินดาวน์จำนวน <strong>5,000.00 บาท");
    expect(before).not.toContain("ได้ชำระเงินดาวน์ไว้");

    await call("PATCH", `/api/v1/payments/${down.id}/verify`, admin, { verified: true });
    expect(await html(contract.id, "cover", admin)).toMatch(/เงินดาวน์ชำระแล้ว:.*5,000\.00 บาท/);
    expect(await html(contract.id, "full", admin)).toContain("ได้ชำระเงินดาวน์ไว้ในวันทำสัญญานี้จำนวน <strong>5,000.00 บาท");
  });

  it("marks a cancelled contract, on its pages and on the invoices of its payments", async () => {
    const { contract } = await factories.createContractDeal(admin);
    const payment = ((await (await postPayment(admin, { contract_id: contract.id, amount: 300 })).json()) as any).data;
    await call("PATCH", `/api/v1/payments/${payment.id}/verify`, admin, { verified: true });
    const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { paymentId: payment.id } });
    const printed = async () => [
      await html(contract.id, "cover", admin),
      await html(contract.id, "full", admin),
      await (await makeRequest("GET", `/api/v1/payments/invoices/${invoice.id}/print`, admin)).text(),
    ];
    for (const page of await printed()) expect(page).not.toContain("ถูกยกเลิกแล้ว");
    await call("PATCH", `${API}/${contract.id}`, admin, { status: "cancelled" });
    const [cover, full, receipt] = await printed();
    expect(cover).toContain("สัญญานี้ถูกยกเลิกแล้ว");
    expect(full).toContain("สัญญานี้ถูกยกเลิกแล้ว");
    expect(receipt).toContain("สัญญาของใบกำกับนี้ถูกยกเลิกแล้ว");
  });

  it("includes the down payment in the price of a declining-balance contract", async () => {
    const { contract } = await factories.createContractDeal(admin, {
      sale: { down_payment: 5000 },
      contract: { interest_method: "declining_balance", interest_rate: 18 },
    });
    const price = (Number(contract.totalAmount) + 5000).toLocaleString("en-US", { minimumFractionDigits: 2 });
    for (const page of ["cover", "full"] as const) {
      expect(await html(contract.id, page, admin)).toContain(`${price} บาท`);
    }
  });

  it("masks the ID card for people who only look, and escapes names", async () => {
    const idCardNumber = "1234567890123";
    const customer = await factories.createCustomer({ name: '<img src=x onerror="alert(1)">', idCardNumber });
    const { contract } = await factories.createContractDeal(admin, { customer });
    for (const page of ["cover", "full"] as const) {
      const masked = await html(contract.id, page, viewer);
      expect(masked).not.toContain(idCardNumber);
      expect(masked).toContain("12********123");
      expect(masked).not.toContain("<img");
      expect(masked).toContain("&lt;img src=x");
      // Staff who make contracts have no view_pii but need the number on the paper
      expect(await html(contract.id, page, staff)).toContain(idCardNumber);
    }
    const missing = await makeRequest("GET", `${API}/unknown/print/full`, viewer);
    expect(missing.status).toBe(404);
  });
});

describe("completing an imported contract", () => {
  it("does not take another motorcycle that has the typed chassis number", async () => {
    const customer = await factories.createCustomer({ idCardNumber: "OLD-0000000A1" });
    const contract = await prisma.contract.create({
      data: {
        contractNumber: "OLD-1", customerId: customer.id, totalPrincipal: 9000, totalInterest: 0, totalAmount: 9000,
        numInstallments: 1, interestMethod: "flat_monthly", interestRate: 0, startDate: new Date("2024-01-15"),
        createdByUserId: (await factories.createUser()).id,
        installments: { create: { installmentNumber: 1, dueDate: new Date("2024-02-15"), amountDue: 9000 } },
      },
    });
    const bike = await factories.createMotorcycle({ chassisNumber: "STOCKCHASSIS1", engineNumber: "STOCK-E1" });
    const complete = (engine_number: string, chassis_number = "stock-chassis-1") =>
      call("PATCH", `/api/v1/contract-imports/incomplete/${contract.id}`, admin, {
        motorcycle: { model: "รุ่นเก่า", color: "ดำ", year: 2567, chassis_number, engine_number, down_payment: 0 },
      });
    const other = await complete("OLD-E9");
    expect(other.status).toBe(409);
    expect(other.body.error).toBe("รถเลขตัวถังนี้ในระบบมีเลขเครื่อง STOCK-E1 ไม่ตรงกับที่กรอก");
    expect((await complete("stock e1")).status).toBe(409);
    expect((await prisma.motorcycle.findUniqueOrThrow({ where: { id: bike.id } })).status).toBe("in_stock");
    expect(await prisma.sale.count()).toBe(0);
    expect((await complete("OLD-E9", "OLDCHASSIS1")).status).toBe(200);
  });
});
