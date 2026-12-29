import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { asRead, parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { bikes, openShop, worker, type Shop, type Worker } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

const today = todayIso();
const thisMonth = today.slice(0, 7);
const month = `from=${thisMonth}-01&to=${today}`;
const oneDay = `from=${today}&to=${today}`;

let shop: Shop;
let accounts: Worker;
let company: { id: string; name: string };
beforeEach(async () => {
  shop = await openShop();
  accounts = await worker(["finance.view", "finance.adjust_invoice"], "บัญชี");
  company = await factories.createCustomer({ name: "บริษัท ไฟแนนซ์สมมติ จำกัด", type: "finance", idCardNumber: "0100000000009", taxBranch: "สำนักงานใหญ่", address: "1 ถนนสมมติ" });
});
afterEach(async () => {
  await prisma.taxInvoiceAdjustment.deleteMany();
});

const typed = (fields: Record<string, unknown> = {}) => ({
  customer_id: company.id,
  month: thisMonth,
  description: "ค่าส่งเสริมการขาย ประจำเดือนทดสอบ",
  amount: 10000,
  vat_amount: 700,
  ...fields,
});
const create = (fields: Record<string, unknown> = {}, by: Worker = shop.manager) => by.call("POST", "/promotion-fees", typed(fields));
const created = async (...args: Parameters<typeof create>) => {
  const { status, body } = await create(...args);
  if (status !== 201) throw new Error(`create ${status}: ${JSON.stringify(body)}`);
  return body.data;
};
const feeOf = async (id: string) => (await shop.staff.done("GET", `/promotion-fees/${id}`)).data;
const money = (id: string, fields: Record<string, unknown> = {}, by: Worker = shop.staff) =>
  by.call("POST", `/promotion-fees/${id}/money`, { received_on: today, amount: 10700, ...fields });
/** Money recorded by staff, and approved by the manager unless `approve` is false */
const paid = async (id: string, fields: Record<string, unknown> = {}, approve = true) => {
  const { status, body } = await money(id, fields);
  if (status !== 201) throw new Error(`money ${status}: ${JSON.stringify(body)}`);
  const payment = body.data.payments.at(-1);
  if (approve) {
    const answer = await shop.manager.verify(payment.id);
    if (answer.status >= 400) throw new Error(`approve ${answer.status}: ${JSON.stringify(answer.body)}`);
  }
  return payment;
};
const issue = (id: string, by: Worker = shop.manager) => by.call("POST", `/promotion-fees/${id}/tax-invoice`);
const cancel = (id: string, by: Worker, reason = "ไฟแนนซ์ไม่จ่าย") => by.call("POST", `/promotion-fees/${id}/cancel`, { reason });
const text = (html: string) => html.replace(/<style>[\s\S]*?<\/style>/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const cells = (sheet: any): string[][] => sheet.rows.filter((r: any) => r.kind === "line").map((r: any) => r.cells);
const adjust = async (invoiceId: string, amount: number, vat: number) => {
  const { data } = await accounts.done("GET", `/tax-invoices/${invoiceId}`);
  const category = await prisma.invoiceAdjustmentCategory.findFirstOrThrow({ where: { isDefault: true } });
  return (
    await accounts.done("POST", `/tax-invoices/${invoiceId}/adjustments`, {
      category_id: category.id,
      reason: "ไฟแนนซ์แจ้งยอดใหม่",
      amount,
      vat_amount: vat,
      seen: { amount: data.current.amount, vat_amount: data.current.vat },
    })
  ).data;
};

describe("A promotion fee of a finance company", () => {
  it("has a tax invoice for the month before any money, naming no motorcycle", async () => {
    const fee = await created({ issue_invoice: true, vat_amount: 699.99, notes: "ตามอีเมล" });
    expect(fee).toMatchObject({
      fee_number: expect.stringMatching(/^\d{4}P-\d{4}$/),
      company: { id: company.id, name: company.name, missing: [] },
      month: thisMonth,
      status: "open",
      amount: 10000,
      vat: 699.99,
      total: 10699.99,
      approved: 0,
      pending: 0,
      outstanding: 10699.99,
      created_by: { id: shop.manager.id },
      invoice: { date: today, adjusted: false },
      payments: [],
    });
    const invoice = await prisma.taxInvoice.findUniqueOrThrow({ where: { promotionFeeId: fee.id } });
    expect(invoice).toMatchObject({ type: "promotion_fee", customerId: company.id, saleId: null, paymentId: null });
    expect([invoice.amount, invoice.vatAmount, invoice.totalAmount].map(Number)).toEqual([10000, 699.99, 10699.99]);

    const paper = text((await shop.manager.page(`/payments/invoices/${invoice.id}/print`)).html);
    for (const part of [invoice.invoiceNumber, company.name, "0100000000009", "สำนักงานใหญ่", fee.description, "10,000.00", "699.99", "10,699.99", asRead(today).slice(0, 5)]) {
      expect(paper).toContain(part);
    }
    // No receipt, as nothing was paid, and nothing about a motorcycle
    expect(paper).not.toMatch(/ใบเสร็จรับเงิน|เลขตัวถัง|หมายเลขตัวถัง|หมายเลขเครื่อง/);
    expect(paper).toContain("สำเนา");
  });

  it("gets its tax invoice when the first money is approved, if it had none", async () => {
    const fee = await created();
    expect(fee.invoice).toBeNull();
    // A part of it: the invoice is for all
    const payment = await paid(fee.id, { amount: 5000 }, false);
    expect((await feeOf(fee.id)).invoice).toBeNull();
    // Whoever recorded it doesn't approve it
    expect((await shop.staff.verify(payment.id)).status).toBe(403);
    expect((await shop.manager.verify(payment.id)).status).toBe(200);

    const after = await feeOf(fee.id);
    expect(after).toMatchObject({ status: "open", approved: 5000, outstanding: 5700, invoice: { date: today } });
    await paid(fee.id, { amount: 5700 });
    expect(await feeOf(fee.id)).toMatchObject({ status: "paid", approved: 10700, outstanding: 0 });
    const invoices = await prisma.taxInvoice.findMany();
    expect(invoices).toHaveLength(1);
    expect(Number(invoices[0]!.totalAmount)).toBe(10700);
  });

  it("never has two tax invoices, however it is asked for", async () => {
    const fee = await created();
    const payment = await paid(fee.id, {}, false);
    const answers = await Promise.all([issue(fee.id), issue(fee.id), shop.manager.verify(payment.id), issue(fee.id)]);
    expect(answers.filter((a) => a.status < 300).length).toBeGreaterThanOrEqual(1);
    expect(answers.filter((a) => a.status >= 300).every((a) => a.status === 409)).toBe(true);
    expect(await prisma.taxInvoice.count({ where: { promotionFeeId: fee.id } })).toBe(1);
    expect((await issue(fee.id)).status).toBe(409);
  });

  it("asks before the same company gets a second one for a month", async () => {
    const answers = await parallel(4, () => create());
    expect(answers.map((a) => a.status).sort()).toEqual([201, 409, 409, 409]);
    expect(answers.find((a) => a.status === 409)!.body.error).toContain("ของเดือนนี้แล้ว");
    const second = await created({ same_month_ok: true, amount: 500, vat_amount: 35 });
    // Another company, or one that was cancelled, is no reason to ask
    const other = await factories.createCustomer({ name: "ไฟแนนซ์อื่น", type: "finance" });
    await created({ customer_id: other.id });
    const numbers = (await prisma.promotionFee.findMany({ orderBy: { feeNumber: "asc" } })).map((f) => Number(f.feeNumber.slice(-4)));
    expect(numbers).toEqual([numbers[0], numbers[0]! + 1, numbers[0]! + 2]);
    expect(second.fee_number).not.toBe(answers.find((a) => a.status === 201)!.body.data.fee_number);
  });

  it("takes tax that the company withheld as paid, and shows both on the receipt", async () => {
    const fee = await created({ issue_invoice: true });
    const payment = await paid(fee.id, { amount: 10400, withheld_tax: 300 });
    expect(payment).toMatchObject({ amount: 10400, withheld_tax: 300, state: "pending" });
    const after = await feeOf(fee.id);
    expect(after).toMatchObject({ status: "paid", approved: 10700, outstanding: 0 });

    const { data: receipt } = await shop.staff.done("POST", "/receipts", { payment_ids: [payment.id] });
    const paper = text((await shop.staff.page(`/receipts/${receipt.id}/print`)).html);
    for (const part of [company.name, fee.description, fee.fee_number, after.invoice.invoice_number, "10,700.00", "300.00", "10,400.00"]) {
      expect(paper).toContain(part);
    }
    expect((await feeOf(fee.id)).payments[0].receipt).toMatchObject({ receipt_number: receipt.receipt_number });
  });

  it("refuses more money than is owed, and money for a cancelled one", async () => {
    const fee = await created();
    const { status, body } = await money(fee.id, { amount: 10700.01 });
    expect(status).toBe(400);
    expect(body.error).toContain("มากกว่าที่ค้าง 10700.00");
    // Two at once can't both take what is left
    const answers = await parallel(3, () => money(fee.id, { amount: 6000 }));
    expect(answers.map((a) => a.status).sort()).toEqual([201, 400, 400]);
    await paid(fee.id, { amount: 4700 }, false);
    expect((await money(fee.id, { amount: 1 })).status).toBe(409);
    for (const wrong of [{ received_on: "2999-01-01" }, { amount: 0 }, { withheld_tax: 10700 }, { received_on: undefined }]) {
      expect((await money(fee.id, wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    expect((await cancel(fee.id, shop.staff)).status).toBe(200);
    expect((await money(fee.id)).status).toBe(409);
    expect((await issue(fee.id)).status).toBe(409);
    expect((await cancel(fee.id, shop.staff)).status).toBe(409);
  });

  it("says when the same transfer seems to be entered twice", async () => {
    const fee = await created();
    expect((await money(fee.id, { amount: 1000 })).body.warnings).toBeUndefined();
    expect((await money(fee.id, { amount: 1000 })).body.warnings[0]).toContain("บันทึกซ้ำ");
  });

  it("waits for its money again when that is rejected", async () => {
    const fee = await created({ issue_invoice: true });
    const payment = await paid(fee.id, {}, false);
    expect(await feeOf(fee.id)).toMatchObject({ pending: 10700, outstanding: 0, status: "open" });
    expect((await shop.manager.verify(payment.id, false, { reason: "ยังไม่เห็นในบัญชี" })).status).toBe(200);
    expect(await feeOf(fee.id)).toMatchObject({ pending: 0, outstanding: 10700, status: "open", payments: [{ state: "rejected" }] });
    await paid(fee.id);
    expect(await prisma.taxInvoice.count()).toBe(1);
  });

  it("can be corrected until it has a tax invoice", async () => {
    const fee = await created();
    const put = (fields = {}, by = shop.staff) => by.call("PUT", `/promotion-fees/${fee.id}`, typed(fields));
    expect((await put({ amount: 20000, vat_amount: 1400, description: "ข้อความใหม่" })).body.data).toMatchObject({ total: 21400, description: "ข้อความใหม่" });
    await paid(fee.id, { amount: 15000 }, false);
    // Not below what was recorded, nor to another company
    expect((await put()).status).toBe(409);
    const other = await factories.createCustomer({ type: "finance" });
    expect((await put({ amount: 20000, vat_amount: 1400, customer_id: other.id })).status).toBe(409);
    expect((await issue(fee.id)).status).toBe(201);
    const { status, body } = await put({ amount: 30000, vat_amount: 2100 });
    expect(status).toBe(409);
    expect(body.error).toContain("ปรับยอด");
  });

  it("is owed as its tax invoice says after an adjustment", async () => {
    const fee = await created({ issue_invoice: true });
    await adjust(fee.invoice.id, 12000, 840);
    expect(await feeOf(fee.id)).toMatchObject({ amount: 12000, vat: 840, total: 12840, outstanding: 12840, invoice: { adjusted: true } });
    await paid(fee.id, { amount: 12840 });
    expect((await feeOf(fee.id)).status).toBe("paid");
    // The paper says so too, and what was asked for first is still on record
    expect(text((await shop.manager.page(`/payments/invoices/${fee.invoice.id}/print`)).html)).toContain("12,840.00");
    expect(Number((await prisma.taxInvoice.findFirstOrThrow()).totalAmount)).toBe(10700);
  });

  it("is cancelled by staff only while nothing has gone out or come in", async () => {
    const free = await created();
    const waiting = await paid(free.id, {}, false);
    expect((await cancel(free.id, shop.staff, "x")).status).toBe(400);
    expect((await cancel(free.id, shop.staff)).body.data).toMatchObject({ status: "cancelled", cancel_reason: "ไฟแนนซ์ไม่จ่าย" });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: waiting.id } })).rejectedAt).not.toBeNull();
    // The month is free again
    const fee = await created({ issue_invoice: true });
    expect((await cancel(fee.id, shop.manager)).status).toBe(403);
    expect((await cancel(fee.id, shop.admin)).status).toBe(200);
    // Its invoice stays, marked on the report and on the paper
    const report = await accounts.done("GET", `/reports/sales_vat?${month}`);
    expect(cells(report.data.sheets[0]).map((r) => r.at(-1))).toEqual(["ค่าส่งเสริมการขาย, ยกเลิกแล้ว"]);
    expect(text((await shop.manager.page(`/payments/invoices/${fee.invoice.id}/print`)).html)).toContain("ยกเลิก");
  });

  it("asks for rights and for data that makes sense", async () => {
    expect((await create({}, shop.viewer)).status).toBe(403);
    expect((await shop.viewer.call("GET", "/promotion-fees")).status).toBe(403);
    // Staff record it, and need someone else to make the invoice
    expect((await create({ issue_invoice: true }, shop.staff)).status).toBe(403);
    const fee = await created({}, shop.staff);
    expect((await issue(fee.id, shop.staff)).status).toBe(403);
    expect((await money(fee.id, {}, shop.viewer)).status).toBe(403);

    const person = await factories.createCustomer();
    const wrong: Array<[Record<string, unknown>, string]> = [
      [{ customer_id: person.id }, "เฉพาะบริษัทไฟแนนซ์"],
      [{ customer_id: "" }, "กรุณาเลือกบริษัทไฟแนนซ์"],
      [{ month: "2099-01" }, "ล่วงหน้า"],
      [{ month: "2026-13" }, "เดือน"],
      [{ description: "  " }, "ข้อความ"],
      [{ amount: 0 }, ""],
      [{ amount: 100, vat_amount: 101 }, "VAT"],
      [{ amount: 100.001 }, ""],
    ];
    for (const [fields, message] of wrong) {
      const { status, body } = await create({ same_month_ok: true, ...fields });
      expect(status, JSON.stringify(fields)).toBe(400);
      expect(JSON.stringify(body)).toContain(message);
    }
    expect((await shop.staff.call("GET", `/promotion-fees/${company.id}`)).status).toBe(404);
  });

  it("tells what is missing on a company added while selling", async () => {
    await factories.createCustomer({ name: "ก ไฟแนนซ์ใหม่", type: "finance", idCardNumber: "FI-abc", address: "—" });
    const { data } = await shop.staff.done("GET", "/promotion-fees/options");
    expect(data.companies.map((c: any) => [c.name, c.missing.length])).toEqual([["ก ไฟแนนซ์ใหม่", 3], [company.name, 0]]);
    expect([0, 543]).toContain(data.years_added);
  });
});

describe("The motorcycles whose commission is in a monthly sum", () => {
  /** Sold through the company, with a commission that nobody knows yet */
  async function financed(extra: Record<string, unknown> = {}) {
    const [bike] = await bikes(1);
    const buyer = await factories.createCustomer({ name: "ผู้ซื้อ ทดสอบ" });
    const { data } = await shop.staff.done("POST", "/sales", {
      invoice_customer_id: company.id,
      buyer_customer_id: buyer.id,
      motorcycle_id: bike!.id,
      total_price: 50000,
      down_payment: 5000,
      payment_method: "finance_company",
      finance_company_name: company.name,
      commission_awaited: true,
      ...extra,
    });
    return data.id as string;
  }
  const waiting = async (): Promise<string[]> =>
    (await shop.staff.done("GET", "/sales/commissions-waiting")).data.flatMap((g: any) => g.sales.map((s: any) => s.id));
  const setSales = (id: string, sale_ids: string[], by: Worker = shop.staff) => by.call("PUT", `/promotion-fees/${id}/sales`, { sale_ids });
  const stored = async (id: string) => {
    const { promotionFeeId, commissionAwaited, commissionAmount } = await prisma.sale.findUniqueOrThrow({ where: { id } });
    return { fee: promotionFeeId, awaited: commissionAwaited, amount: commissionAmount === null ? null : Number(commissionAmount) };
  };

  it("leave the list of those that wait, whether an amount was stated or not, and no money is made of it", async () => {
    const [unknown, stated, other] = [await financed(), await financed({ commission_awaited: false, commission_amount: 1500 }), await financed()];
    const { data } = await shop.staff.done("GET", "/promotion-fees/options");
    expect(data.companies[0].waiting.map((s: any) => [s.id, s.commission])).toEqual([[unknown, null], [stated, 1500], [other, null]]);

    const fee = await created({ sale_ids: [unknown, stated], issue_invoice: true });
    expect(fee.sales).toMatchObject([
      { id: unknown, cancelled: false, customer: { name: "ผู้ซื้อ ทดสอบ" }, motorcycle: { chassisNumber: expect.any(String) } },
      { id: stated, cancelled: false },
    ]);
    expect(await waiting()).toEqual([other]);
    expect(await stored(stated)).toEqual({ fee: fee.id, awaited: false, amount: null });
    // What was expected for the one is gone; the price of both still comes
    expect((await prisma.payment.findMany({ where: { saleId: { in: [unknown, stated] }, purpose: "commission" } }))).toHaveLength(0);
    expect(await prisma.payment.count({ where: { saleId: stated, purpose: "finance_payout" } })).toBe(1);

    // The sale says where its commission is
    const { data: sale } = await shop.staff.done("GET", `/sales/${unknown}`);
    expect(sale.promotionFee).toMatchObject({ id: fee.id, feeNumber: fee.fee_number, taxInvoice: { invoiceNumber: fee.invoice.invoice_number } });
    expect(sale.receivables.map((r: any) => r.purpose)).not.toContain("commission");
    // The paper names none of them
    const paper = text((await shop.manager.page(`/payments/invoices/${fee.invoice.id}/print`)).html);
    expect(paper).not.toContain(sale.motorcycle.chassisNumber);
  });

  it("get no commission and no invoice of their own beside it", async () => {
    const sale = await financed();
    const fee = await created({ sale_ids: [sale], issue_invoice: true });
    const alone = [
      await shop.staff.call("PUT", `/sales/${sale}/commission`, { state: "known", amount: 1000 }),
      await shop.staff.call("PUT", `/sales/${sale}/commission`, { state: "awaited" }),
      await shop.staff.call("POST", `/sales/${sale}/finance-money`, { received_on: today, commission: 1000 }),
      await shop.staff.call("POST", `/sales/${sale}/finance-money`, { received_on: today, payout: 45000, commission: 1000 }),
      await shop.staff.call("POST", "/sales/commission-transfers", { received_on: today, received_total: 1000, withheld_tax: 0, sales: [{ id: sale, commission: 1000 }] }),
    ];
    for (const { status, body } of alone) {
      expect(status).toBe(409);
      expect(body.error).toContain(fee.fee_number);
    }
    expect((await shop.staff.pay({ sale_id: sale, purpose: "commission", amount: 1000 })).status).toBe(400);
    expect(await prisma.payment.count({ where: { purpose: "commission" } })).toBe(0);
    // The rest of the price comes as before
    expect((await shop.staff.call("POST", `/sales/${sale}/finance-money`, { received_on: today, payout: 45000 })).status).toBe(201);

    // Taken out it has its own again, also after the invoice, which stays as it is
    const { status, body } = await setSales(fee.id, []);
    expect([status, body.data.sales, body.data.total]).toEqual([200, [], 10700]);
    expect(await waiting()).toEqual([sale]);
    expect((await shop.staff.call("POST", `/sales/${sale}/finance-money`, { received_on: today, commission: 1000 })).status).toBe(201);
    // And with that it can't go back in
    expect((await setSales(fee.id, [sale])).status).toBe(409);
  });

  it("are in one sum only, however many people work at it", async () => {
    const [a, b] = [await financed(), await financed()];
    const answers = await Promise.all([
      create({ sale_ids: [a, b] }),
      create({ sale_ids: [b, a], same_month_ok: true }),
      shop.staff.call("POST", "/sales/commission-transfers", { received_on: today, received_total: 1000, withheld_tax: 0, sales: [{ id: a, commission: 1000 }] }),
    ]);
    expect(answers.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    const { fee: ofA } = await stored(a);
    const isInSum = ofA !== null;
    expect((await stored(b)).fee).toBe(ofA);
    expect(await prisma.payment.count({ where: { purpose: "commission", rejectedAt: null } })).toBe(isInSum ? 0 : 1);
    expect(await prisma.promotionFee.count()).toBe(isInSum ? 1 : 0);
  });

  it("must wait for a commission of this company", async () => {
    const none = await financed({ commission_awaited: false });
    const other = await factories.createCustomer({ name: "ไฟแนนซ์อื่น", type: "finance", idCardNumber: "0100000000017" });
    const foreign = await financed({ invoice_customer_id: other.id, finance_company_name: other.name });
    const [bike] = await bikes(1);
    const buyer = await factories.createCustomer();
    const cash = (await shop.staff.done("POST", "/sales", { invoice_customer_id: buyer.id, buyer_customer_id: buyer.id, motorcycle_id: bike!.id, total_price: 50000, payment_method: "cash" })).data.id;
    expect((await create({ sale_ids: [none] })).status).toBe(409);
    expect((await create({ sale_ids: [foreign] })).body.error).toContain("ไม่ได้ขายผ่านไฟแนนซ์นี้");
    expect((await create({ sale_ids: [cash] })).status).toBe(400);
    expect((await create({ sale_ids: [company.id] })).status).toBe(404);
    // Nothing is left of what was refused, and a month without any is fine
    expect(await prisma.promotionFee.count()).toBe(0);
    expect((await created()).sales).toEqual([]);
  });

  it("wait again when the sum is called off, but not when only its money is refused", async () => {
    const [a, b] = [await financed(), await financed()];
    const fee = await created({ sale_ids: [a, b] });
    const payment = await paid(fee.id, {}, false);
    await shop.manager.verify(payment.id, false, { notes: "ยังไม่เห็นในบัญชี" });
    expect(await waiting()).toEqual([]);
    expect((await feeOf(fee.id)).sales).toHaveLength(2);

    // One of the sales is called off: the sum stays, and says so
    await shop.admin.done("PATCH", `/sales/${a}`, { status: "cancelled", cancel_reason: "ลูกค้าเปลี่ยนใจ" });
    expect((await feeOf(fee.id)).sales.map((s: any) => [s.id, s.cancelled])).toEqual([[a, true], [b, false]]);

    expect((await cancel(fee.id, shop.staff)).status).toBe(200);
    expect(await waiting()).toEqual([b]);
    expect(await stored(b)).toEqual({ fee: null, awaited: true, amount: null });
    expect((await stored(a)).awaited).toBe(false);
    expect((await setSales(fee.id, [b])).status).toBe(409);
  });

  it("keep the sum with their company, and change only by who may record it", async () => {
    const sale = await financed();
    const fee = await created({ sale_ids: [sale] });
    const other = await factories.createCustomer({ type: "finance" });
    const { status, body } = await shop.staff.call("PUT", `/promotion-fees/${fee.id}`, typed({ customer_id: other.id }));
    expect(status).toBe(409);
    expect(body.error).toContain("เอารถออกก่อน");
    expect((await setSales(fee.id, [], shop.viewer)).status).toBe(403);
    expect((await setSales(fee.id, ["x"])).status).toBe(400);
  });

  it("call it ค่าส่งเสริมการขาย on the invoice of a single one too", async () => {
    const sale = await financed();
    await shop.staff.done("POST", `/sales/${sale}/finance-money`, { received_on: today, commission: 1070 });
    const payment = await prisma.payment.findFirstOrThrow({ where: { saleId: sale, purpose: "commission" } });
    expect((await shop.manager.verify(payment.id)).status).toBe(200);
    const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { paymentId: payment.id } });
    const paper = text((await shop.manager.page(`/payments/invoices/${invoice.id}/print`)).html);
    expect(paper).toContain("ค่าส่งเสริมการขาย");
    expect(paper).not.toMatch(/Commission|ค่าคอม/);
    const { data } = await accounts.done("GET", `/reports/sales_vat?${month}`);
    expect(cells(data.sheets[0]).map((r) => r.at(-1))).toEqual(["ค่าส่งเสริมการขาย"]);
  });
});

describe("Promotion fees elsewhere", () => {
  it("are listed by what they wait for", async () => {
    const open = await created({ issue_invoice: true });
    const done = await created({ same_month_ok: true, amount: 100, vat_amount: 7 });
    await paid(done.id, { amount: 107 });
    const bare = await created({ same_month_ok: true, amount: 200, vat_amount: 14, description: "ยอดพิเศษ" });
    const gone = await created({ same_month_ok: true });
    await cancel(gone.id, shop.staff);
    const list = async (query: string) => {
      const { data, summary, total } = await shop.staff.done("GET", `/promotion-fees?${query}`);
      expect(total).toBe(data.length);
      return { ids: data.map((f: any) => f.id), summary };
    };
    expect((await list("state=open")).ids).toEqual([bare.id, open.id]);
    expect((await list("state=uninvoiced")).ids).toEqual([bare.id]);
    expect((await list("state=paid")).ids).toEqual([done.id]);
    const { ids, summary } = await list("q=");
    expect(ids).toEqual([gone.id, bare.id, done.id, open.id]);
    expect(summary).toEqual({ open: { count: 2, amount: 10914, pending: 0 }, uninvoiced: { count: 1, amount: 214 } });
    expect((await list(`q=${encodeURIComponent("ยอดพิเศษ")}`)).ids).toEqual([bare.id]);
    expect((await list(`q=${open.invoice.invoice_number}`)).ids).toEqual([open.id]);
    expect((await list("month=2025-01")).ids).toEqual([]);
    expect((await shop.staff.done("GET", "/promotion-fees?limit=2&page=2")).data.map((f: any) => f.id)).toEqual([done.id, open.id]);
  });

  it("stand on the payments screen as a bill of their own", async () => {
    const fee = await created();
    await paid(fee.id, { amount: 4000 }, false);
    const { data, counts } = await shop.manager.done("GET", "/payments/bills?kind=promotion");
    expect(counts).toMatchObject({ promotion: 1, sale: 0 });
    expect(data).toMatchObject([
      {
        kind: "promotion",
        promotion: { id: fee.id, feeNumber: fee.fee_number, customer: { name: company.name }, total: 10700, outstanding: 6700, invoiceNumber: null },
        payments: [{ purpose: "promotion_fee" }],
      },
    ]);
    expect((await shop.manager.done("GET", `/payments/bills?q=${fee.fee_number}`)).data).toHaveLength(1);
  });

  it("are among the sales tax invoices and in the month's set", async () => {
    const fee = await created({ issue_invoice: true });
    const list = async (query = "") => (await accounts.done("GET", `/tax-invoices?${oneDay}${query}`)).data;
    expect(await list()).toMatchObject([{ id: fee.invoice.id, customer: { name: company.name }, promotion: { id: fee.id, fee_number: fee.fee_number, description: fee.description }, differs: false }]);
    expect(await list(`&q=${fee.fee_number}`)).toHaveLength(1);
    // Not paid yet is no difference; less than the invoice says after adjusting it is
    await paid(fee.id);
    expect(await list("&state=differs")).toHaveLength(0);
    await adjust(fee.invoice.id, 5000, 350);
    expect(await list("&state=differs")).toHaveLength(1);
    const { data } = await accounts.done("GET", `/tax-invoices/${fee.invoice.id}`);
    expect(data).toMatchObject({ real_amount: 10700, received: { amount: 10700 }, bikes: [] });

    const set = await accounts.page(`/reports/sales-invoices/print?${month}`);
    expect(set.status).toBe(200);
    expect(text(set.html)).toContain(fee.description);
  });

  it("are in the VAT report from the invoice on, and in the cash report from the approval on", async () => {
    const fee = await created({ issue_invoice: true });
    const vat = async () => (await accounts.done("GET", `/reports/sales_vat?${month}`)).data;
    const line = cells((await vat()).sheets[0])[0]!;
    for (const part of [fee.invoice.invoice_number, company.name, "0100000000009", "10,000.00", "700.00", "10,700.00", "ค่าส่งเสริมการขาย"]) {
      expect(line).toContain(part);
    }
    const { approved_before } = (await shop.admin.done("GET", "/cash-drawer")).data;
    await shop.admin.done("POST", "/cash-drawer/start", { counted: 0, approved_before: approved_before ?? "", payments: [] });
    const flow = async () => JSON.stringify((await shop.admin.done("GET", `/reports/daily_cash_flow?${oneDay}`)).data);
    const payment = await paid(fee.id, { amount: 5200, withheld_tax: 150 }, false);
    expect(await flow()).not.toContain("5,200.00");
    await shop.manager.verify(payment.id);
    const report = await flow();
    expect(report).toContain("5,200.00");
    // One income with the commissions of single motorcycles
    expect(report).toContain("รวมค่าคอมมิชชันที่ได้รับ");
    expect(report).toContain("5,350.00");

    // The withheld tax, with the VAT of the part that came: half of the fee
    const withheld = (await vat()).sheets.find((s: any) => JSON.stringify(s).includes("ผู้หักภาษี"));
    const row = cells(withheld)[0]!;
    for (const part of [company.name, fee.description, fee.invoice.invoice_number, "5,000.00", "350.00", "150.00", "5,200.00"]) {
      expect(row).toContain(part);
    }
  });

  it("are written in the audit log", async () => {
    const fee = await created({ issue_invoice: true });
    await new Promise((r) => setTimeout(r, 300));
    const { data } = await shop.admin.done("GET", "/audit-logs?limit=20");
    expect(JSON.stringify(data)).toContain("promotion-fees");
    expect(JSON.stringify(data)).toContain(fee.fee_number);
  });
});
