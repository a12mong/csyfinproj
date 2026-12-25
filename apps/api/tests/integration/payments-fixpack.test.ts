import crypto from "crypto";
import { beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";
import { lockSales } from "../../src/lib/locks";
import { DEFAULT_SHOP } from "../../src/lib/shop";
import { createTaxInvoice } from "../../src/modules/payments/invoices.service";
import { testPrisma as prisma } from "../setup";
import { factories } from "../factories";
import { TEST_API_URL, generateToken, makeRequest, parallel, postPayment, todayIso } from "../helpers";

const tokenOf = (user: User) => generateToken({ email: user.email, role: user.role }, user.id);
const DAY = 86_400_000;
const dayFromNow = (n: number) => new Date(Date.parse(todayIso()) + n * DAY).toISOString().slice(0, 10);

let adminUser: User;
let admin: string;

async function call(method: string, path: string, body?: unknown, token = admin) {
  const res = await makeRequest(method, `/api/v1${path}`, token, body);
  return { status: res.status, body: (await res.json()) as any };
}
async function pay(fields: Record<string, string | number | undefined>, token = admin) {
  const res = await postPayment(token, fields);
  return { status: res.status, body: (await res.json()) as any };
}
const verify = (id: string, body: unknown, token = admin) => call("PATCH", `/payments/${id}/verify`, body, token);
const statusOf = async (id: string) => (await prisma.contract.findUniqueOrThrow({ where: { id } })).status;
const paidOf = async (contractId: string) =>
  Number((await prisma.installment.aggregate({ where: { contractId }, _sum: { amountPaid: true } }))._sum.amountPaid);

/** A sale made through the API, with the payment rows it creates by itself taken away */
async function saleWithoutPayments(body: Record<string, unknown>) {
  const customer = await factories.createCustomer({ name: "ผู้ซื้อ ทดสอบ" });
  const motorcycle = await factories.createMotorcycle();
  const made = await call("POST", "/sales", {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: motorcycle.id,
    total_price: 25000,
    down_payment: 5000,
    ...body,
  });
  expect(made.status).toBe(201);
  await prisma.payment.deleteMany({ where: { saleId: made.body.data.id } });
  return { id: made.body.data.id as string, customer };
}

const lineSlip = (contractId: string, installmentId: string) =>
  prisma.payment.create({
    data: {
      contractId,
      installmentId,
      amount: 0,
      purpose: "installment",
      paymentDate: new Date(todayIso()),
      paymentChannel: "line",
      lineMessageId: String(Date.now()) + Math.floor(Math.random() * 1e6),
    },
  });

function lineEvent(userId: string, messageId: string) {
  const body = JSON.stringify({
    destination: "x",
    events: [{ type: "message", source: { type: "user", userId }, message: { type: "image", id: messageId }, timestamp: 1 }],
  });
  const secret = process.env.LINE_CHANNEL_SECRET;
  return fetch(`${TEST_API_URL}/api/v1/webhooks/line`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(secret && { "x-line-signature": crypto.createHmac("sha256", secret).update(body).digest("base64") }),
    },
    body,
  });
}

describe("Payments fix pack", () => {
  beforeEach(async () => {
    adminUser = await factories.createAdmin();
    admin = tokenOf(adminUser);
  });

  describe("two people at once", () => {
    it("keeps the balance equal to the payment that survives two rejections", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const [a, b] = [await pay({ contract_id: contract.id, amount: 300 }), await pay({ contract_id: contract.id, amount: 400 })];
      const results = await Promise.all([
        verify(a.body.data.id, { verified: false }),
        verify(b.body.data.id, { verified: false }),
        pay({ contract_id: contract.id, amount: 500 }),
      ]);
      expect(results.map((r) => r.status)).toEqual([200, 200, 201]);
      expect(await paidOf(contract.id)).toBe(500);
    });

    it("keeps a payment recorded while the one before it is rejected", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const first = await pay({ contract_id: contract.id, amount: 400 });
      const [, second] = await Promise.all([
        verify(first.body.data.id, { verified: false }),
        pay({ contract_id: contract.id, amount: 600 }),
      ]);
      expect(second.status).toBe(201);
      expect(await paidOf(contract.id)).toBe(600);
    });

    it("never lets LINE slips approved together exceed the balance", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const inst = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id, installmentNumber: 1 } });
      const slips = await parallel(3, () => lineSlip(contract.id, inst.id));
      const results = await parallel(3, (i) => verify(slips[i]!.id, { verified: true, amount: 1500 }));
      // 2,500 is owed: one slip fits, the others are told what is left
      expect(results.map((r) => r.status).sort()).toEqual([200, 400, 400]);
      expect(results.find((r) => r.status === 400)!.body.error).toContain("1000.00");
      expect(await paidOf(contract.id)).toBe(1500);
    });

    it("approves an installment while another approval holds the same sale, without a deadlock", async () => {
      const { contract, sale, customer } = await factories.createContractDeal(admin);
      const inst = await pay({ contract_id: contract.id, amount: 100 });
      const approval = await prisma.$transaction(
        async (tx) => {
          // As approving the down payment does: lock the sale, then number the invoice
          await lockSales(tx, [sale.id]);
          const pending = verify(inst.body.data.id, { verified: true });
          await new Promise((r) => setTimeout(r, 700));
          await createTaxInvoice(tx, { saleId: sale.id, customerId: customer.id, type: "down_payment", totalAmount: 1 });
          return { pending };
        },
        { timeout: 20_000 }
      );
      expect((await approval.pending).status).toBe(200);
      expect(await prisma.taxInvoice.count()).toBe(2);
    });

    it("does not take a sale item twice", async () => {
      const sale = await saleWithoutPayments({ payment_method: "installment" });
      const results = await parallel(3, () => pay({ sale_id: sale.id, purpose: "down_payment", amount: 5000 }));
      expect(results.map((r) => r.status).sort()).toEqual([201, 400, 400]);
    });

    it("saves one payment for a LINE message delivered four times at once", async () => {
      const lineId = `U${"0".repeat(20)}${Date.now().toString().slice(-12)}`;
      const customer = await factories.createCustomer({ lineId, isLineLinked: true });
      const { contract } = await factories.createContractDeal(admin, { customer });
      await prisma.contract.update({ where: { id: contract.id }, data: { status: "defaulted" } });
      const answers = await parallel(4, () => lineEvent(lineId, "1234567890"));
      expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const [slip, ...rest] = await prisma.payment.findMany({ where: { lineMessageId: "1234567890" } });
      expect(rest).toEqual([]);
      expect(slip).toMatchObject({ contractId: contract.id, purpose: "installment", paymentDate: new Date(todayIso()) });
    });
  });

  describe("slips from LINE", () => {
    const slipsOf = (contractId: string) => prisma.payment.count({ where: { contractId, paymentChannel: "line" } });

    it("keeps every slip that arrives while another payment of the customer is approved", async () => {
      const customer = await factories.createCustomer({ lineId: "U-e1-deadlock", isLineLinked: true });
      const { contract } = await factories.createContractDeal(admin, { customer });
      for (let round = 1; round <= 6; round++) {
        // Each locks what the other needs next: the customer and the contract
        const waiting = await pay({ contract_id: contract.id, amount: 100 + round });
        const [slip, approval] = await Promise.all([
          lineEvent("U-e1-deadlock", `77000${round}`),
          verify(waiting.body.data.id, { verified: true }),
        ]);
        expect([slip.status, approval.status]).toEqual([200, 200]);
        expect(await slipsOf(contract.id)).toBe(round);
      }
      expect(await prisma.taxInvoice.count()).toBe(6);
    });

    it("answers 200 for a sender nobody linked, and saves nothing", async () => {
      const customer = await factories.createCustomer({ lineId: "U-e1-linked", isLineLinked: true });
      const { contract } = await factories.createContractDeal(admin, { customer });
      expect((await lineEvent("U-e1-stranger", "880001")).status).toBe(200);
      expect(await prisma.payment.count({ where: { paymentChannel: "line" } })).toBe(0);
      expect((await lineEvent("U-e1-linked", "880002")).status).toBe(200);
      expect(await slipsOf(contract.id)).toBe(1);
    });
  });

  describe("closing a sale", () => {
    const saleStatus = async (id: string) => (await prisma.sale.findUniqueOrThrow({ where: { id } })).status;
    const downOf = (saleId: string) => prisma.payment.findFirstOrThrow({ where: { saleId, purpose: "down_payment" } });

    /** Every installment approved while the down payment still waits */
    async function paidExceptDown() {
      const deal = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
      await pay({ contract_id: deal.contract.id, amount: 20000 });
      for (const p of await prisma.payment.findMany({ where: { contractId: deal.contract.id } })) {
        expect((await verify(p.id, { verified: true })).status).toBe(200);
      }
      expect([await statusOf(deal.contract.id), await saleStatus(deal.sale.id)]).toEqual(["completed", "active"]);
      return deal;
    }

    it("waits for the down payment, and closes when it is approved", async () => {
      const { sale } = await paidExceptDown();
      expect((await verify((await downOf(sale.id)).id, { verified: true })).status).toBe(200);
      expect(await saleStatus(sale.id)).toBe("completed");
    });

    it("stays open when the down payment is rejected, until it is received again", async () => {
      const { sale } = await paidExceptDown();
      await verify((await downOf(sale.id)).id, { verified: false });
      expect(await saleStatus(sale.id)).toBe("active");
      for (const amount of [2000, 3000]) {
        expect(await saleStatus(sale.id)).toBe("active");
        const again = await pay({ sale_id: sale.id, purpose: "down_payment", amount });
        await verify(again.body.data.id, { verified: true });
      }
      expect(await saleStatus(sale.id)).toBe("completed");
    });

    it("closes a sale paid in full by its down payment, which never gets a contract", async () => {
      const customer = await factories.createCustomer();
      const made = await call("POST", "/sales", {
        invoice_customer_id: customer.id,
        buyer_customer_id: customer.id,
        motorcycle_id: (await factories.createMotorcycle()).id,
        total_price: 25000,
        down_payment: 25000,
        payment_method: "installment",
      });
      expect([made.status, made.body.data.status]).toEqual([201, "active"]);
      await verify((await downOf(made.body.data.id)).id, { verified: true });
      expect(await saleStatus(made.body.data.id)).toBe("completed");
    });
  });

  describe("the same money recorded twice", () => {
    const TWICE = /วันที่เดียวกันของรายการนี้อยู่แล้ว/;

    it("is saved with a warning on a contract, also when it covers two installments", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const record = (amount: number, date = todayIso()) => pay({ contract_id: contract.id, amount, payment_date: date });
      const first = await record(3000);
      expect([first.status, first.body.warnings]).toEqual([201, undefined]);
      const second = await record(3000);
      expect(second.status).toBe(201);
      expect(second.body.warnings).toEqual([
        "มีรายการรับชำระยอด 3000.00 บาท วันที่เดียวกันของรายการนี้อยู่แล้ว โปรดตรวจว่าไม่ได้บันทึกซ้ำ",
      ]);
      // Another amount (one row of the first slip was 2,500), or another day
      expect((await record(2500)).body.warnings).toBeUndefined();
      expect((await record(3000, dayFromNow(-1))).body.warnings).toBeUndefined();
    });

    it("counts no rejected payment, and compares one item of a sale", async () => {
      const sale = await saleWithoutPayments({ payment_method: "installment" });
      const down = () => pay({ sale_id: sale.id, purpose: "down_payment", amount: 1000 });
      const first = await down();
      expect(first.body.warnings).toBeUndefined();
      await verify(first.body.data.id, { verified: false });
      expect((await down()).body.warnings).toBeUndefined();
      const third = await down();
      expect(third.status).toBe(201);
      expect(third.body.warnings[0]).toMatch(TWICE);
    });
  });

  describe("recording on a contract", () => {
    it("refuses more than the contract owes, and says so when nothing is open", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const over = await pay({ contract_id: contract.id, amount: 25000.01 });
      expect([over.status, over.body.error]).toEqual([400, "รับเงินเกินยอดค้างทั้งสัญญา (ค้าง 25000.00 บาท)"]);
      expect((await pay({ contract_id: contract.id, amount: 25000 })).status).toBe(201);
      const none = await pay({ contract_id: contract.id, amount: 1 });
      expect([none.status, none.body.error]).toEqual([422, "ทุกงวดมีรายการรับชำระครบแล้ว (รวมที่รออนุมัติ)"]);
    });

    it("keeps a paid-off contract open until its last payment is approved", async () => {
      const { contract, sale } = await factories.createContractDeal(admin, { contract: { num_installments: 3 } });
      await pay({ contract_id: contract.id, amount: 25000 });
      const rows = await prisma.payment.findMany({ where: { contractId: contract.id } });
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(await statusOf(contract.id)).toBe("active");
        expect((await verify(row.id, { verified: true })).status).toBe(200);
      }
      expect(await statusOf(contract.id)).toBe("completed");
      expect((await prisma.sale.findUniqueOrThrow({ where: { id: sale.id } })).status).toBe("completed");
      const closed = await pay({ contract_id: contract.id, amount: 1 });
      expect([closed.status, closed.body.error]).toEqual([409, "สัญญานี้ปิดแล้ว รับชำระไม่ได้"]);
    });

    it("closes a paid-up contract when the slip that kept it open is rejected", async () => {
      const { contract } = await factories.createContractDeal(admin, { contract: { num_installments: 1 } });
      const inst = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id } });
      const slip = await lineSlip(contract.id, inst.id);
      const paid = await pay({ contract_id: contract.id, amount: 25000 });
      await verify(paid.body.data.id, { verified: true });
      expect(await statusOf(contract.id)).toBe("active");
      const nothingLeft = await verify(slip.id, { verified: true, amount: 100 });
      expect([nothingLeft.status, nothingLeft.body.error]).toEqual([400, expect.stringContaining("ไม่มียอดค้าง")]);
      await verify(slip.id, { verified: false, notes: "สลิปซ้ำ" });
      expect(await statusOf(contract.id)).toBe("completed");
    });

    it("takes money on a defaulted contract, not on a cancelled one", async () => {
      const { contract } = await factories.createContractDeal(admin);
      await prisma.contract.update({ where: { id: contract.id }, data: { status: "defaulted" } });
      const waiting = await pay({ contract_id: contract.id, amount: 100 });
      expect(waiting.status).toBe(201);

      await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
      const refused = await pay({ contract_id: contract.id, amount: 100 });
      expect([refused.status, refused.body.error]).toEqual([409, "สัญญานี้ถูกยกเลิกแล้ว รับชำระไม่ได้"]);
      expect((await verify(waiting.body.data.id, { verified: true })).status).toBe(409);
      // Rejecting still works, takes the amount back and does not reopen anything
      expect((await verify(waiting.body.data.id, { verified: false, notes: "ยกเลิกสัญญา" })).status).toBe(200);
      expect(await paidOf(contract.id)).toBe(0);
      expect(await statusOf(contract.id)).toBe("cancelled");
      expect(await prisma.taxInvoice.count()).toBe(0);
    });

    it("checks the date and the amount", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const on = (payment_date: string, amount: number | string = 10) => pay({ contract_id: contract.id, amount, payment_date });
      const [year, rest] = [Number(todayIso().slice(0, 4)), todayIso().slice(4)];
      const buddhist = await on(`${year + 543}${rest}`);
      expect(buddhist.status).toBe(201);
      expect(buddhist.body.data.paymentDate).toBe(`${todayIso()}T00:00:00.000Z`);
      expect((await on(dayFromNow(-365))).status).toBe(201);

      const refused = async (date: string, amount: number | string, field: string, text: string) => {
        const res = await on(date, amount);
        expect([res.status, res.body.details?.fieldErrors[field]?.[0]]).toEqual([400, text]);
      };
      await refused(dayFromNow(1), 10, "payment_date", "วันที่ต้องไม่เกินวันนี้");
      await refused(dayFromNow(-366), 10, "payment_date", "วันที่ย้อนหลังเกินกำหนด");
      await refused("2026-02-30", 10, "payment_date", "วันที่ไม่ถูกต้อง");
      for (const bad of ["1e12", "10.001", "-1", "abc"]) await refused(todayIso(), bad, "amount", "จำนวนเงินไม่ถูกต้อง");
      await refused(todayIso(), 0, "amount", "กรุณาระบุจำนวนเงินมากกว่า 0");
    });

    it("refuses an installment of another contract", async () => {
      const one = await factories.createContractDeal(admin);
      const two = await factories.createContractDeal(admin);
      const inst = await prisma.installment.findFirstOrThrow({ where: { contractId: two.contract.id } });
      expect((await pay({ contract_id: one.contract.id, installment_id: inst.id, amount: 10 })).status).toBe(400);
    });
  });

  describe("approving one's own entries", () => {
    const userWith = async (...rights: string[]) => {
      const role = await factories.createRole(["payments.view", "payments.edit", ...rights]);
      return tokenOf(await factories.createUser({ roleId: role.id }));
    };

    it("needs its own right, which a role gives", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const clerk = await userWith("payments.approve_payment");
      const record = async (token: string) => (await pay({ contract_id: contract.id, amount: 2500 }, token)).body.data.id;

      const own = await record(clerk);
      const refused = await verify(own, { verified: true }, clerk);
      expect([refused.status, refused.body.error]).toEqual([
        403,
        "คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นที่มีสิทธิ์เป็นผู้อนุมัติ",
      ]);
      expect(await prisma.taxInvoice.count()).toBe(0);
      expect((await prisma.payment.findUniqueOrThrow({ where: { id: own } })).verified).toBe(false);

      // Someone else with the same rights may; so may the recorder once the role allows it
      expect((await verify(own, { verified: true }, await userWith("payments.approve_payment"))).status).toBe(200);
      const trusted = await userWith("payments.approve_payment", "payments.approve_own");
      expect((await verify(await record(trusted), { verified: true }, trusted)).status).toBe(200);
      expect((await verify(await record(admin), { verified: true })).status).toBe(200);
      // The right adds to approve_payment, it does not replace it
      const half = await userWith("payments.approve_own");
      expect((await verify(await record(half), { verified: true }, half)).status).toBe(403);
    });

    it("still lets the recorder reject their entry, and approve a slip the customer sent", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const clerk = await userWith("payments.approve_payment");
      const own = (await pay({ contract_id: contract.id, amount: 2500 }, clerk)).body.data.id;
      expect((await verify(own, { verified: false, notes: "กรอกผิด" }, clerk)).status).toBe(200);
      const first = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id }, orderBy: { installmentNumber: "asc" } });
      const slip = await lineSlip(contract.id, first.id);
      expect((await verify(slip.id, { verified: true, amount: 2500 }, clerk)).status).toBe(200);
    });

    it("is off for staff without a role, and listed for the role screen", async () => {
      const staff = tokenOf(await factories.createUser());
      const { body } = await call("GET", "/me", undefined, staff);
      expect([body.data.actions["payments.approve_payment"], body.data.actions["payments.approve_own"] ?? false]).toEqual([true, false]);
      expect((await call("GET", "/me")).body.data.actions["payments.approve_own"]).toBe(true);
    });
  });

  describe("recording on a sale", () => {
    const finance = { payment_method: "finance_company", finance_company_name: "ไฟแนนซ์ ทดสอบ", commission_amount: 5000 };

    it("invoices each item by its purpose, also when two amounts are the same", async () => {
      const sale = await saleWithoutPayments(finance);
      for (const [purpose, amount] of [["down_payment", 5000], ["commission", 5000], ["finance_payout", 20000]] as const) {
        const made = await pay({ sale_id: sale.id, purpose, amount });
        expect(made.status).toBe(201);
        expect((await verify(made.body.data.id, { verified: true })).status).toBe(200);
      }
      const invoices = await prisma.taxInvoice.findMany({ include: { customer: true }, orderBy: { invoiceNumber: "asc" } });
      expect(invoices.map((i) => [i.type, i.customer.name])).toEqual([
        ["down_payment", "ผู้ซื้อ ทดสอบ"],
        ["commission", "ไฟแนนซ์ ทดสอบ"],
        ["motorcycle", "ไฟแนนซ์ ทดสอบ"],
      ]);
      const print = await makeRequest("GET", `/api/v1/payments/invoices/${invoices[2]!.id}/print`, admin);
      const html = await print.text();
      expect(html).toContain("ยอดจัดไฟแนนซ์จาก ไฟแนนซ์ ทดสอบ");
      expect(html).not.toContain("เงินสดเต็มจำนวน");
      for (const text of Object.values(DEFAULT_SHOP)) expect(html).toContain(text);
    });

    it("lets a rejected down payment be received again, up to what is owed", async () => {
      const sale = await saleWithoutPayments({ payment_method: "installment" });
      const down = (amount: number) => pay({ sale_id: sale.id, purpose: "down_payment", amount });
      const first = await down(5000);
      const full = await down(1);
      expect([full.status, full.body.error]).toEqual([400, "ยอดเกินกว่าที่ค้างของรายการนี้ (ค้าง 0.00 บาท)"]);
      await verify(first.body.data.id, { verified: false, notes: "ยอดไม่เข้าบัญชี" });
      expect((await down(5000.01)).status).toBe(400);
      expect((await down(5000)).status).toBe(201);
      const rejected = await prisma.payment.findUniqueOrThrow({ where: { id: first.body.data.id } });
      expect(rejected).toMatchObject({ recordedByUserId: adminUser.id, rejectedByUserId: adminUser.id, notes: "[Rejected] ยอดไม่เข้าบัญชี" });
    });

    it("needs to know the item, and refuses one the sale does not have", async () => {
      const addon = await factories.createAddon({ name: "หมวก", price: 700 as never, stockQty: 5 });
      const sale = await saleWithoutPayments({
        payment_method: "installment",
        addons: [{ id: addon.id, billing_option: "pay_separately" }],
      });
      const none = await pay({ sale_id: sale.id, amount: 10 });
      expect([none.status, none.body.error]).toEqual([400, "กรุณาเลือกรายการที่รับชำระ"]);
      expect((await pay({ sale_id: sale.id, purpose: "commission", amount: 10 })).status).toBe(400);
      expect((await pay({ sale_id: sale.id, purpose: "addon", amount: 10 })).status).toBe(400);
      const made = await pay({ sale_id: sale.id, purpose: "addon", addon_id: addon.id, amount: 700 });
      expect(made.status).toBe(201);
      await verify(made.body.data.id, { verified: true });
      const invoice = await prisma.taxInvoice.findFirstOrThrow();
      expect(invoice.type).toBe("addon");
      const html = await (await makeRequest("GET", `/api/v1/payments/invoices/${invoice.id}/print`, admin)).text();
      expect(html).toContain("สินค้า/บริการเสริม: หมวก");
    });

    it("refuses to record or approve once the sale is cancelled", async () => {
      const sale = await saleWithoutPayments({ payment_method: "installment" });
      const waiting = await pay({ sale_id: sale.id, purpose: "down_payment", amount: 1000 });
      await prisma.sale.update({ where: { id: sale.id }, data: { status: "cancelled" } });
      expect((await pay({ sale_id: sale.id, purpose: "down_payment", amount: 1000 })).status).toBe(409);
      expect((await verify(waiting.body.data.id, { verified: true })).status).toBe(409);
      expect((await verify(waiting.body.data.id, { verified: false })).status).toBe(200);
    });
  });

  describe("the list", () => {
    it("says who, what, by whom and which rows share a slip", async () => {
      const { contract, customer, sale } = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
      await prisma.payment.deleteMany({ where: { saleId: sale.id } });
      await pay({ contract_id: contract.id, amount: 3000 }); // installments of 2,000
      await pay({ sale_id: sale.id, purpose: "down_payment", amount: 5000 });

      const { data, total } = (await call("GET", "/payments?verified=false")).body;
      expect(total).toBe(3);
      const slip = data.filter((p: any) => p.contract);
      expect(slip.map((p: any) => [p.installment.installmentNumber, Number(p.amount), p.batchTotal, p.batchCount]).sort()).toEqual([
        [1, 2000, 3000, 2],
        [2, 1000, 3000, 2],
      ]);
      const down = data.find((p: any) => p.purpose === "down_payment");
      expect(down).toMatchObject({
        batchCount: 1,
        recordedBy: { name: "Test Admin" },
        sale: { customer: { name: customer.name }, motorcycle: { model: "YZF-R15" } },
      });
    });

    it("pages in a stable order, and separates pending, approved and rejected", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const ids: string[] = [];
      for (let i = 0; i < 5; i++) ids.push((await pay({ contract_id: contract.id, amount: 1 + i })).body.data.id);
      await verify(ids[0]!, { verified: false });
      await verify(ids[1]!, { verified: true });
      const list = async (q: string) => (await call("GET", `/payments?${q}`)).body;
      const pages = await Promise.all([1, 2, 3].map((p) => list(`page=${p}&limit=2`)));
      expect(pages.map((p) => p.total)).toEqual([5, 5, 5]);
      expect(new Set(pages.flatMap((p) => p.data.map((d: any) => d.id))).size).toBe(5);
      expect((await list("verified=false")).total).toBe(3);
      expect((await list("verified=true")).data.map((d: any) => d.id)).toEqual([ids[1]]);
      expect((await list("rejected=true")).data.map((d: any) => d.id)).toEqual([ids[0]]);
      expect((await list(`date=${todayIso()}`)).total).toBe(5);
      expect((await list(`date=${dayFromNow(-1)}`)).total).toBe(0);
      for (const bad of ["page=0", "limit=101", "verified=x", "date=2026-13-45"]) {
        expect((await call("GET", `/payments?${bad}`)).status).toBe(400);
      }
    });
  });

  describe("the list by bill", () => {
    const bills = async (q = "", token = admin) => (await call("GET", `/payments/bills?${q}`, undefined, token)).body;
    /** What a sale records by itself: a down payment and two add-ons, or the finance company's part as well */
    async function sell(body: Record<string, unknown> = {}, customerName = "ผู้ซื้อ ทดสอบ") {
      const customer = await factories.createCustomer({ name: customerName });
      const motorcycle = await factories.createMotorcycle();
      const helmet = await factories.createAddon({ name: "หมวกกันน็อก", price: 350 as never });
      const basket = await factories.createAddon({ name: "ตะกร้า", price: 450 as never });
      const made = await call("POST", "/sales", {
        invoice_customer_id: customer.id,
        buyer_customer_id: customer.id,
        motorcycle_id: motorcycle.id,
        total_price: 25000,
        down_payment: 5000,
        payment_method: "installment",
        addons: [helmet, basket].map(({ id }) => ({ id, billing_option: "pay_separately" })),
        ...body,
      });
      expect(made.status).toBe(201);
      return { id: made.body.data.id as string, customer, motorcycle };
    }
    const purposes = (bill: any) => bill.payments.map((p: any) => p.purpose);

    it("puts what one sale brought in together, and says how the rest of the bill stands", async () => {
      const sale = await sell();
      let list = await bills("verified=false");
      expect(list).toMatchObject({ total: 1, counts: { all: 1, sale: 1, contract: 0 } });
      const [bill] = list.data;
      expect(bill).toMatchObject({
        kind: "sale",
        id: sale.id,
        contract: null,
        sale: { customer: { name: sale.customer.name }, motorcycle: { chassisNumber: sale.motorcycle.chassisNumber } },
        others: { approved: { count: 0 }, pending: { count: 0 }, rejected: { count: 0 } },
      });
      expect(purposes(bill)).toEqual(["down_payment", "addon", "addon"]);
      expect(bill.payments[1].addon.name).toBeTruthy();

      await verify(bill.payments[0].id, { verified: true });
      await verify(bill.payments[1].id, { verified: false, notes: "ยังไม่ได้จ่าย" });
      list = await bills("verified=false");
      expect(list.data[0].payments.map((p: any) => p.id)).toEqual([bill.payments[2].id]);
      expect(list.data[0].others).toMatchObject({
        approved: { count: 1, amount: 5000 },
        pending: { count: 0, amount: 0 },
        rejected: { count: 1, amount: Number(bill.payments[1].amount) },
      });
      const approved = (await bills("verified=true")).data[0];
      expect(approved.payments).toHaveLength(1);
      expect(approved.payments[0].taxInvoices).toHaveLength(1);
      expect((await bills()).data[0].payments).toHaveLength(3);
    });

    it("lists what the buyer pays before what the finance company pays", async () => {
      await sell({ payment_method: "finance_company", finance_company_name: "ทดสอบลีสซิ่ง", commission_amount: 1000 });
      expect(purposes((await bills("verified=false")).data[0])).toEqual([
        "down_payment",
        "addon",
        "addon",
        "finance_payout",
        "commission",
      ]);
    });

    it("keeps the money of a contract apart from its sale, one slip after the other", async () => {
      const { contract, sale } = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
      await pay({ contract_id: contract.id, amount: 2000, payment_date: dayFromNow(-1) }); // installments of 2,000
      await pay({ contract_id: contract.id, amount: 3000 });
      const list = await bills("verified=false");
      expect(list.counts).toMatchObject({ all: 2, sale: 1, contract: 1 });
      const [ofContract] = (await bills("verified=false&kind=contract")).data;
      expect(ofContract).toMatchObject({
        kind: "contract",
        sale: null,
        others: null,
        contract: { contractNumber: contract.contractNumber, contractSales: [{ sale: { id: sale.id } }] },
      });
      expect(ofContract.payments.map((p: any) => [p.installment.installmentNumber, Number(p.amount), p.batchTotal])).toEqual([
        [2, 2000, 3000],
        [3, 1000, 3000],
        [1, 2000, 2000],
      ]);
      const ofSale = await bills("verified=false&kind=sale");
      expect(ofSale).toMatchObject({ total: 1, counts: { all: 2 } });
      expect(ofSale.data[0].id).toBe(sale.id);
    });

    it("finds the bill of rows from before contracts and slips were kept on the payment", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const installment = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id } });
      const old = { amount: 100, paymentDate: new Date(todayIso()), verified: true };
      await prisma.payment.create({ data: { ...old, installmentId: installment.id } });

      // A sale whose installments never had a contract
      const customer = await factories.createCustomer();
      const loose = await factories.createSale(customer.id, (await factories.createMotorcycle()).id, adminUser.id);
      const own = await prisma.installment.create({
        data: { saleId: loose.id, installmentNumber: 1, dueDate: new Date(todayIso()), amountDue: 100 },
      });
      await prisma.payment.create({ data: { ...old, installmentId: own.id } });
      await prisma.payment.create({ data: { ...old, saleId: loose.id } });
      // And a row that belongs to nothing still shows
      const lost = await prisma.payment.create({ data: old });

      const { data, counts } = await bills("verified=true");
      expect(counts).toMatchObject({ all: 3, sale: 1, contract: 1 });
      expect(data.find((b: any) => b.kind === "contract")).toMatchObject({ id: contract.id, payments: [{ purpose: "installment" }] });
      expect(purposes(data.find((b: any) => b.kind === "sale"))).toEqual(["down_payment", "installment"]);
      expect(data.find((b: any) => b.kind === "other")).toMatchObject({ id: lost.id, sale: null, contract: null });
    });

    it("pages by bill, never splits one, and has the newest bill first", async () => {
      const made = [];
      for (let i = 0; i < 3; i++) made.push((await sell()).id);
      const pages = await Promise.all([1, 2].map((page) => bills(`verified=false&limit=2&page=${page}`)));
      expect(pages.map((p) => p.total)).toEqual([3, 3]);
      expect(pages.flatMap((p) => p.data.map((b: any) => b.id))).toEqual(made.reverse());
      expect(pages.flatMap((p) => p.data.map((b: any) => b.payments.length))).toEqual([3, 3, 3]);
    });

    it("holds the same payments as the plain list, whatever the filter", async () => {
      const { contract } = await factories.createContractDeal(admin, { sale: { down_payment: 5000 } });
      const slip = (await pay({ contract_id: contract.id, amount: 3000 })).body.data.id;
      await verify(slip, { verified: true });
      await sell();
      const today = todayIso();
      for (const q of ["", "verified=false", "verified=true", "rejected=true", `date=${today}`, `verified=true&decided_on=${today}`]) {
        const plain = (await call("GET", `/payments?limit=100&${q}`)).body.data.map((p: any) => p.id);
        const grouped = (await bills(q)).data.flatMap((b: any) => b.payments.map((p: any) => p.id));
        expect(grouped.sort()).toEqual(plain.sort());
      }
    });

    it("searches by customer, contract number and frame number", async () => {
      const { contract, customer, motorcycle } = await factories.createContractDeal(admin, {
        customer: await factories.createCustomer({ name: "สมหญิง ค้นหา", phone: "0800000001" }),
      });
      await pay({ contract_id: contract.id, amount: 2000 });
      const other = await sell({}, "สมชาย อื่น");
      const found = async (q: string) =>
        (await bills(`verified=false&q=${encodeURIComponent(q)}`)).data.map((b: any) => b.id);
      for (const q of [customer.name, "0800000001", contract.contractNumber, motorcycle.chassisNumber]) {
        expect(await found(q)).toEqual([contract.id]);
      }
      expect(await found(other.motorcycle.chassisNumber)).toEqual([other.id]);
      expect(await found("ไม่มีใครชื่อนี้")).toEqual([]);
      expect(await found("  ")).toHaveLength(2);
    });

    it("needs the right to see payments, and a filter that makes sense", async () => {
      const token = tokenOf(await factories.createUser({ roleId: (await factories.createRole(["sales.view"])).id }));
      expect((await call("GET", "/payments/bills", undefined, token)).status).toBe(403);
      for (const bad of ["kind=other", "page=0", "limit=101", `decided_on=${todayIso()}`]) {
        expect((await call("GET", `/payments/bills?${bad}`)).status).toBe(400);
      }
    });
  });

  describe("the list by day of decision", () => {
    it("shows a back-dated payment on the day it was rejected or approved", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const record = async (amount: number, daysAgo: number) =>
        (await pay({ contract_id: contract.id, amount, payment_date: dayFromNow(-daysAgo) })).body.data.id as string;
      const rejected = await record(100, 60);
      const rejectedBefore = await record(101, 0);
      const approved = await record(102, 60);
      await verify(rejectedBefore, { verified: false });
      await verify(rejected, { verified: false });
      await verify(approved, { verified: true });
      const ids = async (q: string) => (await call("GET", `/payments?${q}`)).body.data.map((p: any) => p.id);

      const today = todayIso();
      expect(await ids(`rejected=true&decided_on=${today}`)).toEqual([rejected, rejectedBefore]);
      expect(await ids(`rejected=true&decided_on=${dayFromNow(-60)}`)).toEqual([]);
      expect(await ids(`verified=true&decided_on=${today}`)).toEqual([approved]);
      expect(await ids(`verified=true&decided_on=${dayFromNow(-60)}`)).toEqual([approved]);
      expect(await ids(`verified=true&decided_on=${dayFromNow(-1)}`)).toEqual([]);
      // The day of payment still filters for other callers
      expect(await ids(`rejected=true&date=${today}`)).toEqual([rejectedBefore]);
      expect((await call("GET", `/payments?decided_on=${today}`)).status).toBe(400);

      // 23:30 of the day before in Thailand
      await prisma.payment.update({ where: { id: rejected }, data: { rejectedAt: new Date(`${dayFromNow(-1)}T23:30:00+07:00`) } });
      expect(await ids(`rejected=true&decided_on=${today}`)).toEqual([rejectedBefore]);
    });
  });

  describe("who may see what", () => {
    it("shows installments only to those who work with payments, contracts or finance", async () => {
      const as = async (...perms: string[]) =>
        tokenOf(await factories.createUser({ roleId: (await factories.createRole(perms)).id }));
      const { contract } = await factories.createContractDeal(admin);
      const id = (await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id } })).id;
      const receiving = await as("receiving.view");
      expect((await call("GET", "/installments", undefined, receiving)).status).toBe(403);
      expect((await call("GET", `/installments/${id}`, undefined, receiving)).status).toBe(403);
      expect((await call("GET", "/installments", undefined, await as("finance.view"))).status).toBe(200);
    });

    it("does not offer installments of a cancelled contract, or call one due today overdue", async () => {
      const { contract } = await factories.createContractDeal(admin);
      const first = await prisma.installment.findFirstOrThrow({ where: { contractId: contract.id, installmentNumber: 1 } });
      const count = async (q: string) => (await call("GET", `/installments?${q}`)).body.total;
      await prisma.installment.update({ where: { id: first.id }, data: { dueDate: new Date(todayIso()) } });
      expect(await count("overdue=true")).toBe(0);
      await prisma.installment.update({ where: { id: first.id }, data: { dueDate: new Date(dayFromNow(-1)) } });
      expect(await count("overdue=true")).toBe(1);
      expect(await count("open=true")).toBe(10);
      await prisma.contract.update({ where: { id: contract.id }, data: { status: "cancelled" } });
      expect(await count("open=true")).toBe(0);
      expect(await count("overdue=true")).toBe(0);
    });

    it("prints names as text, and the full ID number only for those who take money", async () => {
      const as = async (...perms: string[]) =>
        tokenOf(await factories.createUser({ roleId: (await factories.createRole(perms)).id }));
      const customer = await factories.createCustomer({ name: "<img src=x onerror=alert(1)>", idCardNumber: "1234567890123" });
      const { contract, sale } = await factories.createContractDeal(admin, { customer });
      const paid = await pay({ contract_id: contract.id, amount: 2500 });
      await verify(paid.body.data.id, { verified: true });
      const invoice = await prisma.taxInvoice.findFirstOrThrow();
      const print = async (token: string) =>
        (await makeRequest("GET", `/api/v1/payments/invoices/${invoice.id}/print`, token)).text();

      const looksOnly = await print(await as("payments.view"));
      expect(looksOnly).not.toContain("1234567890123");
      expect(looksOnly).toContain("12********123");
      expect(looksOnly).not.toContain("<img src=x");
      expect(looksOnly).toContain("&lt;img src=x");
      expect(looksOnly).toContain(`ชำระค่างวดที่ 1 สัญญาเลขที่ ${contract.contractNumber}`);
      expect(looksOnly).toContain("ช่องทาง: เงินสด");
      expect(looksOnly).toContain("data-print");
      expect(looksOnly).not.toContain("onclick");
      expect(looksOnly).not.toContain("ถูกยกเลิกแล้ว");
      for (const right of ["payments.edit", "payments.approve_payment", "customers.view_pii"]) {
        expect(await print(await as("payments.view", right))).toContain("1234567890123");
      }
      await prisma.sale.update({ where: { id: sale.id }, data: { status: "cancelled" } });
      expect(await print(admin)).toContain("รายการขายนี้ถูกยกเลิกแล้ว");
    });
  });
});
