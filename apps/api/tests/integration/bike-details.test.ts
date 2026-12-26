import type { Motorcycle } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { openShop, type Shop } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

// Wherever a motorcycle is shown, its model, colour, frame number and engine number
// come together, in that order.

const LABELS = ["แบบ/รุ่นรถ", "สี", "หมายเลขตัวถัง", "หมายเลขเครื่อง"];
const today = todayIso();

let shop: Shop;
let bike: Motorcycle;
let customer: { id: string };
let camel: Record<string, unknown>;
let snake: Record<string, unknown>;
beforeEach(async () => {
  shop = await openShop();
  customer = await factories.createCustomer();
  bike = await factories.createMotorcycle({
    model: "TESTER 125",
    modelVersion: "TT1200",
    color: "ขาว-ฟ้า",
    engineNumber: "TT12E-000077",
  });
  const { brand, model, modelVersion, color, chassisNumber, engineNumber } = bike;
  camel = { brand, model, modelVersion, color, chassisNumber, engineNumber };
  snake = {
    name: `${brand} ${model}`,
    model_version: modelVersion,
    color,
    chassis_number: chassisNumber,
    engine_number: engineNumber,
  };
});

const get = async (path: string) => (await shop.admin.done("GET", path)).data;
const sell = async (extra: Record<string, unknown> = {}) =>
  (
    await shop.admin.done("POST", "/sales", {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: bike.id,
      total_price: 50000,
      payment_method: "cash",
      issue_receipt: true,
      ...extra,
    })
  ).data;
/** The texts stand in the page in this order, with nothing of another motorcycle between them */
const inOrder = (page: string, texts: string[]) => {
  const text = page.replace(/<style>.*?<\/style>/gs, "").replace(/<[^>]+>/g, " ");
  const at = text.indexOf(texts[1]!, text.indexOf(texts[0]!));
  const places = texts.slice(1).reduce<number[]>((found, t) => [...found, text.indexOf(t, found.at(-1) ?? at)], []);
  expect(places.every((p) => p >= 0), texts.join(" / ")).toBe(true);
  expect(places.at(-1)! - places[0]!).toBeLessThan(250);
};

describe("A motorcycle's four details", () => {
  it("come with a sale, its contract, its installments and its payments", async () => {
    const { sale, contract } = await factories.createContractDeal(shop.admin.token, { sale: { down_payment: 5000 } });
    const sold = await prisma.motorcycle.update({
      where: { id: sale.motorcycleId },
      data: { modelVersion: "TT1300", color: "ดำ-แดง", engineNumber: "TT13E-000088" },
    });
    const four = { model: sold.model, modelVersion: "TT1300", color: "ดำ-แดง", chassisNumber: sold.chassisNumber, engineNumber: "TT13E-000088" };

    expect((await get("/sales"))[0].motorcycle).toMatchObject(four);
    expect((await get("/contracts"))[0].contractSales[0].sale.motorcycle).toMatchObject(four);
    expect((await get("/installments?open=true"))[0].contract.contractSales[0].sale.motorcycle).toMatchObject(four);
    const [listed] = await get("/finance/contracts");
    expect(listed.motorcycles).toEqual([expect.objectContaining(four)]);

    await shop.admin.pay({ contract_id: contract.id, amount: 1000 });
    const bills = await get("/payments/bills");
    expect(bills.find((b: any) => b.contract).contract.contractSales[0].sale.motorcycle).toMatchObject(four);
    // Staff read out whichever number they can see
    for (const q of [sold.chassisNumber, "TT13E-000088"]) {
      expect((await get(`/payments/bills?q=${q}`)).length, q).toBeGreaterThan(0);
    }

    for (const paper of ["cover", "full"]) {
      const { status, html } = await shop.admin.page(`/contracts/${contract.id}/print/${paper}`);
      expect(status, paper).toBe(200);
      inOrder(html, ["รุ่น", sold.model, "ดำ-แดง", sold.chassisNumber, "TT13E-000088"]);
    }
  });

  it("come with a deposit and a wholesale bill, and find both", async () => {
    const booking = await shop.admin.done("POST", "/deposits", { kind: "booking", customer_id: customer.id, amount: 500, motorcycle_id: bike.id });
    expect(booking.data.motorcycle).toMatchObject(snake);
    expect(await get("/deposits?q=TT12E-0000")).toHaveLength(1);
    expect((await get("/payments/bills"))[0].deposit.motorcycle).toMatchObject(camel);

    const other = await factories.createMotorcycle({ engineNumber: "TT12E-000099" });
    const { data: bill } = await shop.admin.done("POST", "/wholesale-bills", {
      customer_id: customer.id,
      motorcycles: [{ id: other.id, price: 40000 }],
      credit_days: 30,
    });
    expect(bill.bikes[0].motorcycle).toMatchObject({ color: other.color, chassis_number: other.chassisNumber, engine_number: "TT12E-000099" });
    const { html } = await shop.admin.page(`/wholesale-bills/${bill.id}/print`);
    inOrder(html, ["ที่", ...LABELS]);
    inOrder(html, ["ที่", other.model, other.color, other.chassisNumber, "TT12E-000099"]);
  });

  it("stand together on receipts and tax invoices, a missing engine number as a dash", async () => {
    const sale = await sell();
    const four = ["ค่ารถจักรยานยนต์", "TESTER 125", "ขาว-ฟ้า", bike.chassisNumber, "TT12E-000077"];
    inOrder((await shop.admin.page(`/receipts/${sale.receipt.id}/print`)).html, four);
    await shop.approveAll({ sale_id: sale.id });
    const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { saleId: sale.id } });
    inOrder((await shop.admin.page(`/payments/invoices/${invoice.id}/print`)).html, ["ชำระค่าซื้อรถ", ...four.slice(1)]);

    const unread = await factories.createMotorcycle({ engineNumber: null });
    const booking = await shop.admin.done("POST", "/deposits", { kind: "booking", customer_id: customer.id, amount: 500, motorcycle_id: unread.id });
    const receipt = await shop.admin.done("POST", "/receipts", { payment_ids: [booking.data.movements[0].id] });
    expect((await get(`/receipts/${receipt.data.id}`)).lines[0].details[0]).toBe(`เลขตัวถัง ${unread.chassisNumber} · เลขเครื่อง -`);
  });

  it("are said once on a receipt of several installments", async () => {
    const { contract, motorcycle: sold } = await factories.createContractDeal(shop.admin.token);
    const installments = await prisma.installment.findMany({
      where: { contractId: contract.id },
      orderBy: { installmentNumber: "asc" },
      take: 2,
    });
    const amount = installments.reduce((sum, i) => sum + Number(i.amountDue), 0);
    await shop.admin.pay({ contract_id: contract.id, amount });
    const payments = await prisma.payment.findMany({ where: { contractId: contract.id } });
    const receipt = await shop.admin.done("POST", "/receipts", { payment_ids: payments.map((p) => p.id) });
    const { lines } = await get(`/receipts/${receipt.data.id}`);
    expect(lines).toHaveLength(2);
    expect(lines[0].details).toEqual([
      `${sold.brand} ${sold.model} สี${sold.color} · เลขตัวถัง ${sold.chassisNumber} · เลขเครื่อง ${sold.engineNumber ?? "-"}`,
    ]);
    expect(lines[1].details).toEqual([]);
  });

  it("are four columns side by side in every report that lists motorcycles", async () => {
    const { approved_before } = await get("/cash-drawer");
    await shop.admin.done("POST", "/cash-drawer/start", { counted: 0, approved_before: approved_before ?? "", payments: [] });
    const deposit = await shop.admin.done("POST", "/deposits", { kind: "booking", customer_id: customer.id, amount: 500, motorcycle_id: bike.id });
    await sell({ deposits: [{ id: deposit.data.id, amount: 300 }] });
    const four = ["TESTER 125 TT1200", "ขาว-ฟ้า", bike.chassisNumber, "TT12E-000077"];

    const range = { month: `from=${today.slice(0, 7)}-01&to=${today}`, day: `from=${today}&to=${today}` };
    for (const [key, days, sheet] of [
      ["stock_movement", range.month, 0],
      ["stock_on_hand", range.month, 0],
      ["daily_cash_flow", range.day, 1],
      ["customer_deposits", range.month, 0],
      ["customer_deposits", range.month, 1],
    ] as const) {
      const { columns, rows } = (await get(`/reports/${key}?${days}`)).sheets[sheet];
      const at = columns.findIndex((c: any) => c.label === LABELS[0]);
      expect(columns.slice(at, at + 4).map((c: any) => c.label), key).toEqual(LABELS);
      const line = rows.find((r: any) => r.kind === "line" && r.cells.includes(bike.chassisNumber));
      expect(line.cells.slice(at, at + 4), key).toEqual(four);
      // As many cells as columns
      expect(line.cells, key).toHaveLength(columns.length);
    }
  });
});
