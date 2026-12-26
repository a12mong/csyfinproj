import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { asRead, parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { bikes, openShop, type Shop, type Worker } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

let shop: Shop;
let customer: { id: string };
beforeEach(async () => {
  shop = await openShop();
  customer = await factories.createCustomer({ name: "สมชาย รับใบเสร็จ" });
});
afterEach(() => prisma.systemSetting.deleteMany({ where: { key: "receipt_next_number" } }));

const year = String(Number(todayIso().slice(0, 4)) + 543).slice(-2);

async function sell(extra: Record<string, unknown> = {}, who: Worker = shop.staff) {
  const [bike] = await bikes(1);
  return (
    await who.done("POST", "/sales", {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: bike!.id,
      total_price: 50000,
      payment_method: "cash",
      ...extra,
    })
  ).data;
}
const issue = (payment_ids: string[], who: Worker = shop.staff) => who.call("POST", "/receipts", { payment_ids });
const receiptOf = async (id: string) => (await shop.staff.done("GET", `/receipts/${id}`)).data;
const paymentIds = async (where: object) =>
  (await prisma.payment.findMany({ where, orderBy: [{ createdAt: "asc" }, { id: "asc" }] })).map((p) => p.id);

describe("Receipts", () => {
  it("writes one with the sale, for everything the customer paid", async () => {
    const helmet = await factories.createAddon({ name: "หมวกกันน็อก", type: "accessory", price: 500 as never, stockQty: 3 });
    const gift = await factories.createAddon({ name: "เสื้อ", type: "accessory", price: 300 as never, stockQty: 3 });
    const sale = await sell({
      issue_receipt: true,
      transfer_fee: 800,
      addons: [
        { id: helmet.id, billing_option: "pay_separately" },
        { id: gift.id, billing_option: "free_gift" },
      ],
    });
    expect(sale.receipt).toMatchObject({ receipt_number: `${year}W-0001`, total_amount: 51300 });
    const receipt = await receiptOf(sale.receipt.id);
    expect(receipt.lines.map((l: any) => [l.text.split(" ")[0], l.amount])).toEqual([
      ["หมวกกันน็อก", 500],
      ["รับฝากค่าโอนเล่มทะเบียน", 800],
      ["ค่ารถจักรยานยนต์", 50000],
    ]);
    // Written before anyone approved: the money was handed over
    expect(receipt).toMatchObject({ approved: false, voided_at: null, customer: { name: "สมชาย รับใบเสร็จ" } });

    const { html } = await shop.staff.page(`/receipts/${sale.receipt.id}/print`);
    for (const text of [`${year}W-0001`, "51,300.00", "ห้าหมื่นหนึ่งพันสามร้อยบาทถ้วน", "ต้นฉบับ", "สำเนา", "เงินสด 51,300.00", `วันที่ ${asRead(todayIso())}`]) {
      expect(html).toContain(text);
    }
    expect((await shop.staff.page(`/receipts/${customer.id}/print`)).status).toBe(404);
    const { data } = await shop.staff.done("GET", `/sales/${sale.id}`);
    expect(new Set(data.payments.map((p: any) => p.receipt?.receipt_number))).toEqual(new Set([`${year}W-0001`]));
  });

  it("goes on from the shop's receipt book", async () => {
    const set = (value: string) => shop.admin.call("PUT", "/settings/receipt_next_number", { value });
    for (const wrong of ["1456", "69-1456", "69W-12", "WW-1234"]) expect((await set(wrong)).status, wrong).toBe(400);
    expect((await set(`${year}w-1456`)).body.data.value).toBe(`${year}W-1456`);
    expect((await sell({ issue_receipt: true })).receipt.receipt_number).toBe(`${year}W-1456`);
    expect((await sell({ issue_receipt: true })).receipt.receipt_number).toBe(`${year}W-1457`);
    // A number of another year starts nothing
    await set("01W-9000");
    expect((await sell({ issue_receipt: true })).receipt.receipt_number).toBe(`${year}W-1458`);
  });

  it("gives every receipt its own number, and a payment one receipt", async () => {
    const sales = [await sell(), await sell(), await sell()];
    const all = await Promise.all(sales.map((s) => paymentIds({ saleId: s.id })));
    const results = await parallel(3, (i) => issue(all[i]!));
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(new Set(results.map((r) => r.body.data.receipt_number)).size).toBe(3);

    const ids = await paymentIds({ saleId: (await sell()).id });
    const same = await parallel(4, () => issue(ids));
    expect(same.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
  });

  it("shows a deposit as already received, and only the new money as the total", async () => {
    const [bike] = await bikes(1);
    const { data: deposit } = await shop.staff.done("POST", "/deposits", {
      kind: "booking",
      customer_id: customer.id,
      amount: 2000,
      motorcycle_id: bike!.id,
    });
    const first = await issue([deposit.movements[0].id]);
    expect(first.body.data.total_amount).toBe(2000);
    expect((await receiptOf(first.body.data.id)).lines[0].text).toContain("มัดจำจองรถ");

    const sale = await sell({ motorcycle_id: bike!.id, deposits: [{ id: deposit.id }], issue_receipt: true });
    const receipt = await receiptOf(sale.receipt.id);
    expect(receipt.total_amount).toBe(48000);
    expect(receipt.lines.map((l: any) => l.amount)).toEqual([50000, -2000]);
    expect(receipt.lines[1].details[0]).toContain(first.body.data.receipt_number);

    // Paid in two parts: neither of its tax invoices is for the full price
    await shop.manager.verify(deposit.movements[0].id);
    await shop.approveAll({});
    for (const { id } of await prisma.taxInvoice.findMany()) {
      expect((await shop.staff.page(`/payments/invoices/${id}/print`)).html).not.toContain("เต็มจำนวน");
    }
  });

  it("has nothing to say when a deposit pays all of it", async () => {
    const { data: deposit } = await shop.staff.done("POST", "/deposits", {
      kind: "booking",
      customer_id: customer.id,
      amount: 5000,
      wanted: "รุ่นไหนก็ได้",
    });
    const sale = await sell({ payment_method: "installment", down_payment: 5000, deposits: [{ id: deposit.id }], issue_receipt: true });
    expect(sale.receipt).toBeNull();
    const refused = await issue(await paymentIds({ saleId: sale.id }));
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("ตอนรับมัดจำ");
  });

  it("is made out to who paid: the customer or the finance company, never both on one", async () => {
    const sale = await sell({
      payment_method: "finance_company",
      finance_company_name: "ไฟแนนซ์ทดสอบ",
      down_payment: 5000,
      commission_amount: 1500,
    });
    const [down] = await paymentIds({ saleId: sale.id, purpose: "down_payment" });
    const theirs = await paymentIds({ saleId: sale.id, purpose: { in: ["finance_payout", "commission"] } });
    expect((await issue([down!, ...theirs])).status).toBe(409);
    const toCustomer = await receiptOf((await issue([down!])).body.data.id);
    expect(toCustomer.customer.name).toBe("สมชาย รับใบเสร็จ");
    const page = await shop.staff.page(`/receipts/${toCustomer.id}/print`);
    expect(page.html).toContain("ส่วนที่เหลือรับจาก ไฟแนนซ์ทดสอบ 45,000.00");
    const toCompany = await receiptOf((await issue(theirs)).body.data.id);
    expect(toCompany).toMatchObject({ total_amount: 46500, customer: { name: "ไฟแนนซ์ทดสอบ" } });
  });

  it("covers a slip over several installments and says what is left", async () => {
    const { contract } = await factories.createContractDeal(shop.admin.token, { customer: customer as never });
    await shop.staff.pay({ contract_id: contract.id, amount: 6000 });
    const ids = await paymentIds({ contractId: contract.id });
    expect(ids).toHaveLength(3);
    const { batchId } = await prisma.payment.findUniqueOrThrow({ where: { id: ids[0] } });
    const receipt = await receiptOf((await shop.staff.done("POST", "/receipts", { batch_id: batchId })).data.id);
    expect(receipt.lines.map((l: any) => l.amount)).toEqual([2500, 2500, 1000]);
    expect((await shop.staff.call("POST", "/receipts", {})).status).toBe(400);
    expect(receipt.lines[0].text).toContain(`งวดที่ 1/10 สัญญา ${contract.contractNumber}`);
    expect((await shop.staff.page(`/receipts/${receipt.id}/print`)).html).toContain("คงเหลือตามสัญญา 19,000.00");
  });

  it("is void when its payment is rejected, and the rest can have a new one", async () => {
    const helmet = await factories.createAddon({ name: "หมวก", type: "accessory", price: 500 as never, stockQty: 3 });
    const sale = await sell({ issue_receipt: true, addons: [{ id: helmet.id, billing_option: "pay_separately" }] });
    const [addon] = await paymentIds({ saleId: sale.id, purpose: "addon" });
    const [price] = await paymentIds({ saleId: sale.id, purpose: "motorcycle" });
    expect((await shop.manager.verify(addon!, false, { notes: "ลูกค้าไม่เอาหมวก" })).status).toBe(200);
    expect(await receiptOf(sale.receipt.id)).toMatchObject({ void_reason: "ลูกค้าไม่เอาหมวก", voided_by: { name: "ผู้จัดการ" } });
    expect((await shop.staff.page(`/receipts/${sale.receipt.id}/print`)).html).toContain("<span>ยกเลิก</span>");
    expect((await issue([addon!])).status).toBe(409);
    expect((await issue([price!])).body.data).toMatchObject({ receipt_number: `${year}W-0002`, total_amount: 50000 });
  });

  it("is voided by hand by who may approve, with a reason", async () => {
    const sale = await sell({ issue_receipt: true });
    const voidIt = (who: Worker, reason?: string) => who.call("POST", `/receipts/${sale.receipt.id}/void`, { reason });
    expect((await voidIt(shop.staff, "พิมพ์ชื่อผิด")).status).toBe(403);
    expect((await voidIt(shop.manager)).status).toBe(400);
    expect((await voidIt(shop.manager, "พิมพ์ชื่อผิด")).status).toBe(200);
    expect((await voidIt(shop.manager, "พิมพ์ชื่อผิด")).status).toBe(409);
    // The payment itself is untouched and gets a new receipt
    expect((await issue(await paymentIds({ saleId: sale.id }))).status).toBe(201);
    const count = async (query: string) => (await shop.staff.done("GET", `/receipts?${query}`)).total;
    expect([await count("state=valid"), await count("state=void"), await count(`q=${year}W-0002`), await count("q=สมชาย")]).toEqual([1, 1, 1, 2]);
    expect((await shop.viewer.call("GET", "/receipts")).status).toBe(403);
  });

  it("isn't written for a LINE slip without an amount, nor on a tax invoice a second time", async () => {
    const { contract } = await factories.createContractDeal(shop.admin.token);
    const slip = await prisma.payment.create({
      data: { contractId: contract.id, amount: 0, paymentDate: new Date(todayIso()), paymentChannel: "line", purpose: "installment" },
    });
    expect((await issue([slip.id])).status).toBe(409);

    const printed = async (saleId: string) => {
      const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { saleId } });
      return (await shop.manager.page(`/payments/invoices/${invoice.id}/print`)).html;
    };
    const plain = await sell({}, shop.admin);
    expect(await printed(plain.id)).toContain("ใบกำกับภาษี / ใบเสร็จรับเงิน");
    const withReceipt = await sell({ issue_receipt: true }, shop.admin);
    const html = await printed(withReceipt.id);
    expect(html).not.toContain("ใบกำกับภาษี / ใบเสร็จรับเงิน");
    // On the original and on the copy, which always share a sheet
    expect(html.split(`ใบเสร็จรับเงินเลขที่ ${withReceipt.receipt.receipt_number}`)).toHaveLength(3);
    for (const text of [">ต้นฉบับ<", ">สำเนา<", "(ห้าหมื่นบาทถ้วน)"]) expect(html).toContain(text);
    expect(html).not.toContain("copies=separate");
  });
});

describe("Paying for a sale by transfer", () => {
  it("needs the slip, and puts it on everything the customer paid", async () => {
    const [bike] = await bikes(1);
    const body = {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: bike!.id,
      total_price: 50000,
      payment_method: "cash",
      payment_channel: "bank_transfer",
      transfer_fee: 800,
    };
    expect((await shop.staff.call("POST", "/sales", body)).status).toBe(400);
    const { status, body: json } = await shop.staff.withSlip("/sales", body);
    expect(status).toBe(201);
    const payments = await prisma.payment.findMany({ where: { saleId: json.data.id } });
    expect(payments).toHaveLength(2);
    expect(payments.every((p) => p.paymentChannel === "bank_transfer" && p.slipImageUrl && p.batchId === payments[0]!.batchId)).toBe(true);
  });
});

describe("Money from a finance company", () => {
  const financed = (extra = {}) =>
    sell({ payment_method: "finance_company", finance_company_name: "ไฟแนนซ์ทดสอบ", down_payment: 5000, commission_amount: 1500, ...extra });
  const receive = (id: string, body: object, who = shop.staff) =>
    who.call("POST", `/sales/${id}/finance-money`, { received_on: todayIso(), ...body });
  const yesterday = new Date(Date.parse(todayIso()) - 86_400_000).toISOString().slice(0, 10);
  const rows = async (id: string) =>
    (await prisma.payment.findMany({ where: { saleId: id, purpose: { in: ["finance_payout", "commission"] } }, orderBy: { amount: "desc" } })).map(
      (p) => ({ purpose: p.purpose, amount: Number(p.amount), day: p.paymentDate.toISOString().slice(0, 10), arrived: p.batchId !== null, batch: p.batchId })
    );

  it("is expected until it arrives, with the day and the amounts it came with", async () => {
    const sale = await financed();
    const waiting = async () => (await shop.staff.done("GET", "/sales?waiting_finance=true")).data;
    expect((await waiting())[0]).toMatchObject({ id: sale.id, financeWaiting: 46500 });
    const { data } = await shop.staff.done("GET", `/sales/${sale.id}`);
    expect(data.payments.map((p: any) => [p.purpose, p.expected])).toEqual([
      ["down_payment", false],
      ["finance_payout", true],
      ["commission", true],
    ]);

    // Together, in one transfer of yesterday; the commission turned out higher
    const { status, body } = await receive(sale.id, { received_on: yesterday, payout: 45000, commission: 1800 });
    expect(status).toBe(201);
    expect(Number(body.data.commissionAmount)).toBe(1800);
    const received = await rows(sale.id);
    expect(received).toMatchObject([
      { purpose: "finance_payout", amount: 45000, day: yesterday, arrived: true },
      { purpose: "commission", amount: 1800, day: yesterday, arrived: true },
    ]);
    expect(received[0]!.batch).toBe(received[1]!.batch);
    expect(await waiting()).toHaveLength(0);
    await shop.approveAll({ sale_id: sale.id });
    expect((await rows(sale.id)).map((r) => r.day)).toEqual([yesterday, yesterday]);
  });

  it("can arrive apart, and in parts", async () => {
    const sale = await financed();
    expect((await receive(sale.id, { commission: 1500 })).status).toBe(201);
    expect((await receive(sale.id, { payout: 40000 })).status).toBe(201);
    expect((await rows(sale.id)).map((r) => [r.amount, r.arrived])).toEqual([[40000, true], [5000, false], [1500, true]]);
    const tooMuch = await receive(sale.id, { payout: 5000.01 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.error).toContain("5000.00");
    expect((await receive(sale.id, { payout: 5000 })).status).toBe(201);
    expect((await receive(sale.id, { payout: 1 })).status).toBe(409);
    const { data } = await shop.staff.done("GET", `/sales/${sale.id}`);
    expect(data.receivables.find((r: any) => r.purpose === "finance_payout")).toMatchObject({ expected: 45000, pending: 45000 });
  });

  it("takes a commission nobody had expected", async () => {
    const sale = await financed({ commission_amount: undefined });
    const { body } = await receive(sale.id, { commission: 900 });
    expect(Number(body.data.commissionAmount)).toBe(900);
  });

  it("gets the day of the approval when nobody recorded the arrival", async () => {
    const sale = await financed();
    await prisma.payment.updateMany({ where: { saleId: sale.id }, data: { paymentDate: new Date("2026-01-05") } });
    const [payout] = await paymentIds({ saleId: sale.id, purpose: "finance_payout" });
    const [commission] = await paymentIds({ saleId: sale.id, purpose: "commission" });
    await shop.manager.verify(payout!);
    await shop.manager.verify(commission!, true, { payment_date: yesterday });
    expect((await rows(sale.id)).map((r) => r.day)).toEqual([todayIso(), yesterday]);
  });

  /** Rows not rejected: amount, and whether the money is here */
  const live = async (id: string) =>
    (await prisma.payment.findMany({ where: { saleId: id, purpose: { in: ["finance_payout", "commission"] }, rejectedAt: null }, orderBy: { amount: "desc" } })).map(
      (p) => [p.purpose, Number(p.amount), p.batchId !== null]
    );
  const reject = async (id: string, purpose: string, amount: number) => {
    const row = await prisma.payment.findFirstOrThrow({ where: { saleId: id, purpose: purpose as any, amount, rejectedAt: null } });
    return shop.manager.verify(row.id, false, { notes: "ยอดไม่ตรงกับบัญชี" });
  };

  it("is waited for again when what was recorded is rejected", async () => {
    const sale = await financed({ commission_amount: undefined });
    await receive(sale.id, { payout: 30000 });
    expect((await reject(sale.id, "finance_payout", 30000)).status).toBe(200);
    expect(await live(sale.id)).toEqual([["finance_payout", 45000, false]]);
    const { data } = await shop.staff.done("GET", "/sales?waiting_finance=true");
    expect(data[0]).toMatchObject({ id: sale.id, financeWaiting: 45000 });
    expect((await receive(sale.id, { payout: 45000 })).status).toBe(201);
    expect((await reject(sale.id, "finance_payout", 45000)).status).toBe(200);
    expect(await live(sale.id)).toEqual([["finance_payout", 45000, false]]);
    // Nothing has come in, so there is nothing to reject
    expect((await reject(sale.id, "finance_payout", 45000)).status).toBe(409);
  });

  it("keeps the commission at what really came in", async () => {
    const commissionOf = async (id: string) => Number((await prisma.sale.findUniqueOrThrow({ where: { id } })).commissionAmount);
    const sale = await financed();
    await receive(sale.id, { payout: 45000, commission: 1800 });
    await receive(sale.id, { commission: 1800 });
    expect(await commissionOf(sale.id)).toBe(3600);
    expect((await reject(sale.id, "commission", 1800)).status).toBe(200);
    expect(await commissionOf(sale.id)).toBe(1800);
    // The only one left: typed wrong, so it is waited for
    expect((await reject(sale.id, "commission", 1800)).status).toBe(200);
    expect(await live(sale.id)).toEqual([["finance_payout", 45000, true], ["commission", 1800, false]]);
    // And when the company won't pay it after all
    expect((await reject(sale.id, "commission", 1800)).status).toBe(200);
    expect(await commissionOf(sale.id)).toBe(0);
    const { data } = await shop.staff.done("GET", `/sales/${sale.id}`);
    expect(data.receivables.find((r: any) => r.purpose === "commission")).toMatchObject({ expected: 0, outstanding: 0 });
  });

  it("keeps apart the tax withheld from a commission", async () => {
    // 1,500 agreed on: 42.06 of it goes to the Revenue Department, 1,457.94 to the shop
    const sale = await financed();
    expect((await receive(sale.id, { commission: 1457.94, withheld_tax: 1457.94 })).status).toBe(400);
    expect((await receive(sale.id, { payout: 100, withheld_tax: 42.06 })).status).toBe(400);
    const { status, body } = await receive(sale.id, { payout: 45000, commission: 1457.94, withheld_tax: 42.06 });
    expect(status).toBe(201);
    expect(Number(body.data.commissionAmount)).toBe(1500);
    expect(body.data.receivables.find((r: any) => r.purpose === "commission")).toMatchObject({ expected: 1500, pending: 1500, outstanding: 0 });

    // The receipt shows the commission, what was kept back, and the money that came in
    const { body: issued } = await issue(await paymentIds({ saleId: sale.id, purpose: { in: ["finance_payout", "commission"] } }));
    const receipt = await receiptOf(issued.data.id);
    expect(receipt.total_amount).toBe(46457.94);
    expect(receipt.lines.map((l: any) => l.amount).sort((a: number, b: number) => a - b)).toEqual([-42.06, 1500, 45000]);
    const { html } = await shop.staff.page(`/receipts/${issued.data.id}/print`);
    expect(html).toContain("หัก ภาษี ณ ที่จ่าย");

    // So does the card of the one who approves it
    const { data: bills } = await shop.manager.done("GET", "/payments/bills?kind=sale");
    const rows = bills.find((b: any) => b.sale?.id === sale.id).payments;
    expect(Number(rows.find((p: any) => p.purpose === "commission").withheldTax)).toBe(42.06);

    // The invoice is for the whole commission
    await shop.approveAll({ sale_id: sale.id });
    const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { saleId: sale.id, type: "commission" } });
    expect(Number(invoice.totalAmount)).toBe(1500);
  });

  it("waits for the whole commission again when one with tax withheld is rejected", async () => {
    const sale = await financed();
    await receive(sale.id, { commission: 1457.94, withheld_tax: 42.06 });
    expect((await reject(sale.id, "commission", 1457.94)).status).toBe(200);
    expect((await live(sale.id)).filter(([purpose]) => purpose === "commission")).toEqual([["commission", 1500, false]]);
    const { data } = await shop.staff.done("GET", `/sales/${sale.id}`);
    expect(data.receivables.find((r: any) => r.purpose === "commission")).toMatchObject({ expected: 1500 });
    expect(Number(data.commissionAmount)).toBe(1500);
  });

  it("is invoiced for what came in, also when it is approved while being recorded", async () => {
    for (let i = 0; i < 4; i++) {
      const sale = await financed({ commission_amount: undefined });
      const [payout] = await paymentIds({ saleId: sale.id, purpose: "finance_payout" });
      await Promise.all([shop.manager.verify(payout!), receive(sale.id, { payout: 30000, received_on: yesterday })]);
      const approved = await prisma.payment.findMany({
        where: { saleId: sale.id, purpose: "finance_payout", verified: true },
        include: { taxInvoices: true },
      });
      for (const p of approved) expect(Number(p.taxInvoices[0]!.totalAmount)).toBe(Number(p.amount));
      const total = (await live(sale.id)).reduce((sum, [, amount]) => sum + Number(amount), 0);
      expect(total).toBe(45000);
    }
  });

  it("is only for sales through a finance company", async () => {
    const cash = await sell();
    expect((await receive(cash.id, { payout: 1 })).status).toBe(409);
    const sale = await financed();
    expect((await receive(sale.id, {})).status).toBe(400);
    expect((await receive(sale.id, { payout: 1 }, shop.viewer)).status).toBe(403);
    await shop.staff.done("PATCH", `/sales/${sale.id}`, { status: "cancelled", cancel_reason: "ไฟแนนซ์ไม่ผ่าน" });
    expect((await receive(sale.id, { payout: 1 })).status).toBe(409);
  });
});
