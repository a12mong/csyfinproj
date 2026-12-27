import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { CE_DATES } from "../../src/lib/dates";
import { TEST_API_URL, asRead, generateToken, makeRequest, parallel, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";

/* eslint-disable @typescript-eslint/no-explicit-any */

async function callerFor(...permissions: string[]) {
  const user = permissions.length
    ? await factories.createUser({ roleId: (await factories.createRole(permissions)).id })
    : await factories.createAdmin();
  const token = generateToken({ email: user.email, role: user.role }, user.id);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await makeRequest(method, `/api/v1${path}`, token, body);
    return { status: res.status, body: (await res.json()) as any };
  };
  /** What the call answers, after checking that it worked */
  const done = async (method: string, path: string, body?: unknown) => {
    const { status, body: json } = await call(method, path, body);
    if (status >= 400) throw new Error(`${method} ${path} ${status}: ${JSON.stringify(json)}`);
    return json.data;
  };
  return { id: user.id, token, call, done };
}
type Caller = Awaited<ReturnType<typeof callerFor>>;

const today = todayIso();
const month = { from: `${today.slice(0, 7)}-01`, to: today };
const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const daysAgo = (n: number) => new Date(day(today).getTime() - n * 86_400_000).toISOString().slice(0, 10);

const read = (user: Caller, key: string, { from, to } = month) => user.done("GET", `/reports/${key}?from=${from}&to=${to}`);
const cells = (sheet: any, kind = "line"): string[][] => sheet.rows.filter((r: any) => r.kind === kind).map((r: any) => r.cells);
/** One column of the lines, by its heading */
const column = (sheet: any, label: string) => {
  const at = sheet.columns.findIndex((c: any) => c.label === label);
  expect(at, label).toBeGreaterThanOrEqual(0);
  return cells(sheet).map((c) => c[at]);
};
const summary = (sheet: any, label: string) => sheet.summary.find((s: any) => s.label === label)?.value;

async function sell(user: Caller, extra: Record<string, unknown> = {}, bike: Record<string, unknown> = {}, buyer = {}) {
  const customer = await factories.createCustomer(buyer);
  const motorcycle = await factories.createMotorcycle({ costPrice: 50000 as never, costVat: 3500 as never, ...bike });
  const sale = await user.done("POST", "/sales", {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: motorcycle.id,
    total_price: 64200,
    payment_method: "cash",
    ...extra,
  });
  return { sale, motorcycle, customer };
}

const cancel = (user: Caller, id: string) =>
  user.done("PATCH", `/sales/${id}`, { status: "cancelled", cancel_reason: "ลูกค้าเปลี่ยนใจ" });

/** The cash drawer, from its first count on */
const start = async (user: Caller, counted: number) => {
  const { approved_before } = await user.done("GET", "/cash-drawer");
  return user.done("POST", "/cash-drawer/start", { counted, approved_before: approved_before ?? "", payments: [] });
};
const oneDay = { from: today, to: today };

let admin: Caller;
beforeEach(async () => {
  admin = await callerFor();
});

describe("Stock reports", () => {
  it("adds up a part's deliveries, sales, cancelled sales and changes by hand", async () => {
    const helmet = await factories.createAddon({ name: "หมวก", type: "accessory", price: 500 as never, stockQty: 10 });
    await admin.done("PATCH", `/addons/${helmet.id}`, { stock_delta: -2 });
    const { sale } = await sell(admin, { addons: [{ id: helmet.id, billing_option: "pay_separately" }] });

    const parts = (await read(admin, "stock_movement")).sheets[1];
    expect(parts.rows[0].text).toBe("หมวก (ยกมา 10)");
    // In the order it happened, also within one day
    expect(column(parts, "รายการ")).toEqual(["ปรับยอด", "ขาย"]);
    expect(column(parts, "คงเหลือ").at(-1)).toBe("7");
    expect(summary(parts, "คงเหลือทั้งหมด")).toBe("7 ชิ้น");

    await cancel(admin, sale.id);
    const after = (await read(admin, "stock_movement")).sheets[1];
    expect(column(after, "รายการ").sort()).toEqual(["ขาย", "ปรับยอด", "ยกเลิกขาย"]);
    expect(summary(after, "คงเหลือทั้งหมด")).toBe("8 ชิ้น");
    expect((await prisma.addon.findUniqueOrThrow({ where: { id: helmet.id } })).stockQty).toBe(8);

    const onHand = (await read(admin, "stock_on_hand")).sheets[1];
    expect(column(onHand, "คงเหลือ")).toEqual(["8"]);
  });

  it("records every change by hand, also those made at the same moment", async () => {
    const part = await factories.createAddon({ type: "part", stockQty: 20 });
    await parallel(5, () => admin.done("PATCH", `/addons/${part.id}`, { stock_delta: -1 }));
    const changes = await prisma.stockAdjustment.findMany({ where: { addonId: part.id }, orderBy: { stockAfter: "desc" } });
    expect(changes.map((c) => [c.change, c.stockAfter])).toEqual([19, 18, 17, 16, 15].map((left) => [-1, left]));
  });

  it("shows motorcycles as they stood on an earlier day", async () => {
    const received = await prisma.deliveryNote.create({
      data: {
        noteNumber: "GRN-TEST-1",
        supplierName: "ผู้ขายทดสอบ",
        supplierDocNumber: "TI-1",
        receivedDate: day(daysAgo(5)),
        receivedByUserId: admin.id,
        status: "verified",
        stockPosted: true,
        items: { create: { itemType: "motorcycle", description: "TESTER 125", quantity: 1, unitCost: 50000 } },
      },
      include: { items: true },
    });
    const { sale, motorcycle } = await sell(admin, {}, { modelVersion: "XY1200", deliveryNoteItemId: received.items[0]!.id });
    const chassis = async (to: string) => column((await read(admin, "stock_on_hand", { from: to, to })).sheets[0], "หมายเลขตัวถัง");

    expect(await chassis(daysAgo(6))).toEqual([]);
    expect(await chassis(daysAgo(1))).toEqual([motorcycle.chassisNumber]);

    const now = (await read(admin, "stock_on_hand")).sheets[0];
    expect(column(now, "ใบกำกับภาษีซื้อ")).toEqual(["TI-1"]);
    expect(column(now, "ใบกำกับภาษีขาย")).toEqual([sale.tax_invoices?.[0]?.invoice_number ?? expect.stringMatching(/^TX/)]);
    expect(cells(now, "total").map((c) => c.length)).toEqual([6, 6]);

    const moved = (await read(admin, "stock_movement", { from: daysAgo(10), to: today })).sheets[0];
    expect(column(moved, "รายการ")).toEqual(["รับเข้า", "ขาย"]);
    expect(column(moved, "คงเหลือ")).toEqual(["1", "0"]);
    const beforeSale = (await read(admin, "stock_movement", { from: daysAgo(10), to: daysAgo(1) })).sheets[0];
    expect(cells(beforeSale, "total")).toEqual([["1", "0", "1"]]);
  });

  it("leaves out costs for who may not see them", async () => {
    await factories.createMotorcycle({ costPrice: 43210.98 as never });
    await factories.createAddon({ type: "part", stockQty: 3, costPrice: 98.76 as never });
    const staff = await callerFor("inventory.view");
    const seen = JSON.stringify(await read(staff, "stock_on_hand"));
    expect(seen).not.toMatch(/43,210|98\.76|ราคาซื้อ|ทุน/);
    expect(JSON.stringify(await read(admin, "stock_on_hand"))).toMatch(/43,210\.98/);
  });
});

describe("VAT reports", () => {
  it("lists the shop's invoices with the tax ID of companies, never a person's ID card", async () => {
    const company = { name: "บริษัท ทดสอบ จำกัด", type: "personal", idCardNumber: "0000000000001", taxBranch: "สำนักงานใหญ่" };
    await sell(admin, {}, {}, company);
    const person = await sell(admin, {}, {}, { name: "สมหญิง ทดสอบ", idCardNumber: "1000000000001" });
    await cancel(admin, person.sale.id);

    const { sheets, checks } = await read(admin, "sales_vat");
    expect(sheets[0].columns).toHaveLength(10);
    const rows = cells(sheets[0]);
    expect(rows.map((r) => r.slice(3, 9))).toEqual([
      ["บริษัท ทดสอบ จำกัด", "0000000000001", "สำนักงานใหญ่", "60,000.00", "4,200.00", "64,200.00"],
      ["สมหญิง ทดสอบ", "-", "-", "60,000.00", "4,200.00", "64,200.00"],
    ]);
    expect(rows[1]!.at(-1)).toContain("ยกเลิกการขาย");
    expect(checks.join()).toContain("ใบลดหนี้");
    expect(cells(sheets[0], "total")).toEqual([["120,000.00", "8,400.00", "128,400.00", ""]]);
  });

  it("puts a purchase invoice in its own month, or in the month it was recorded once that month was filed", async () => {
    const save = (invoiceNumber: string, invoiceDate: string, confirmedAt: string, status = "confirmed") =>
      prisma.purchaseInvoice.create({
        data: {
          invoiceNumber,
          supplierName: "ผู้ขายทดสอบ",
          supplierTaxId: "0000000000019",
          supplierBranch: "สำนักงานใหญ่",
          invoiceDate: day(invoiceDate),
          vatRate: 7,
          subtotal: 1000,
          vatAmount: 70,
          grandTotal: 1070,
          status: status as never,
          createdByUserId: admin.id,
          confirmedAt: status === "confirmed" ? new Date(confirmedAt) : null,
        },
      });
    await save("IN-TIME", "2026-03-31", "2026-04-15T23:59:00+07:00");
    await save("LATE", "2026-03-31", "2026-04-16T00:01:00+07:00");
    await save("DRAFT", "2026-03-31", "", "draft");
    const note = {
      supplierName: "ผู้ขายทดสอบ",
      supplierTaxId: "0000000000019",
      supplierBranch: "สำนักงานใหญ่",
      receivedByUserId: admin.id,
      subtotal: 500,
      vatAmount: 35,
      documentDate: day("2026-03-10"),
      receivedDate: day("2026-03-12"),
      verifiedAt: new Date("2026-03-12T10:00:00+07:00"),
    };
    await prisma.deliveryNote.create({ data: { ...note, noteNumber: "N1", supplierDocNumber: "PARTS", status: "verified" } });
    await prisma.deliveryNote.create({ data: { ...note, noteNumber: "N2", supplierDocNumber: "WAITING", status: "pending" } });

    const numbers = async (from: string, to: string) => column((await read(admin, "purchase_vat", { from, to })).sheets[0], "เลขที่");
    expect(await numbers("2026-03-01", "2026-03-31")).toEqual(["PARTS", "IN-TIME"]);
    expect(await numbers("2026-04-01", "2026-04-30")).toEqual(["LATE"]);
  });

  it("shows purchases only to who may see both costs and finance", async () => {
    for (const rights of [["finance.view"], ["inventory.view", "inventory.view_cost_price"]]) {
      const user = await callerFor(...rights);
      expect((await user.call("GET", `/reports/purchase_vat?from=${month.from}&to=${month.to}`)).status).toBe(403);
      expect((await user.done("GET", "/reports")).reports.map((r: any) => r.key)).not.toContain("purchase_vat");
    }
  });
});

describe("Tax withheld from commissions", () => {
  it("is listed for the accountant beside the sales VAT, once approved", async () => {
    await start(admin, 0);
    const { sale, customer } = await sell(admin, {
      payment_method: "finance_company",
      finance_company_name: "ไฟแนนซ์ทดสอบ",
      down_payment: 4200,
      commission_amount: 2140,
    });
    await admin.done("POST", `/sales/${sale.id}/finance-money`, { received_on: today, commission: 2080, withheld_tax: 60 });
    expect((await read(admin, "sales_vat")).sheets).toHaveLength(1);
    const commission = await prisma.payment.findFirstOrThrow({ where: { saleId: sale.id, purpose: "commission" } });
    await admin.done("PATCH", `/payments/${commission.id}/verify`, { verified: true });

    const { sheets } = await read(admin, "sales_vat");
    expect(sheets.map((s: any) => s.tab)).toEqual(["ใบกำกับภาษีขาย", "ถูกหัก ณ ที่จ่าย"]);
    const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { paymentId: commission.id } });
    expect(cells(sheets[1])[0]!.slice(1)).toEqual([
      "ไฟแนนซ์ทดสอบ", "-", customer.name, invoice.invoiceNumber, "2,000.00", "140.00", "60.00", "2,080.00",
    ]);
    expect(cells(sheets[1], "total")).toEqual([["2,000.00", "140.00", "60.00", "2,080.00"]]);

    // The shop earned all of it, though less came in
    const cash = (await read(admin, "daily_cash_flow", oneDay)).sheets[0];
    expect(summary(cash, "รวมค่าคอมมิชชันที่ได้รับ")).toBe("2,140.00 บาท");
    expect(cells(cash).find((c) => c[0] === "ค่าคอมมิชชัน")![1]).toBe("2,080.00");
  });
});

describe("Deposits report", () => {
  const leave = async (amount: number, more = {}) => {
    const customer = await factories.createCustomer();
    return { customer, deposit: await admin.done("POST", "/deposits", { kind: "booking", customer_id: customer.id, amount, wanted: "Fino", ...more }) };
  };
  const payOut = (id: string, body: object) => admin.done("POST", `/deposits/${id}/payouts`, body);
  const movedTo = (id: string, date: string) =>
    prisma.payment.updateMany({ where: { depositId: id, paymentChannel: { not: "deposit" } }, data: { paymentDate: day(date) } });
  const held = (sheet: any) => summary(sheet, "ร้านยังถืออยู่");

  it("says what came in, paid for a motorcycle, went back or was kept, and what is still held", async () => {
    // Left ten days ago; today part goes back and the shop keeps the rest
    const { deposit: gone } = await leave(3000);
    await movedTo(gone.id, daysAgo(10));
    await payOut(gone.id, { kind: "refund", amount: 2000, channel: "cash" });
    await payOut(gone.id, { kind: "kept", amount: 1000, notes: "ไม่มารับรถ" });
    // Left and used today, in part
    const { deposit: used, customer } = await leave(5000);
    const bike = await factories.createMotorcycle();
    await admin.done("POST", "/sales", {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: bike.id,
      total_price: 60000,
      payment_method: "cash",
      deposits: [{ id: used.id, amount: 4500 }],
      transfer_fee: 700,
    });
    const { deposit: wrong } = await leave(9999);
    await admin.done("PATCH", `/payments/${wrong.movements[0].id}/verify`, { verified: false, notes: "ไม่มีเงินเข้า" });

    const { sheets, checks } = await read(admin, "customer_deposits", oneDay);
    const [moves, left] = sheets;
    expect(summary(moves, "ยกมา")).toBe("3,000.00 บาท");
    expect(cells(moves, "total")).toEqual([["5,700.00", "4,500.00", "2,000.00", "0.00", "1,000.00"]]);
    expect(held(moves)).toBe("1,200.00 บาท");
    expect(JSON.stringify(moves.rows)).not.toContain(wrong.deposit_number);
    const kept = column(moves, "ริบ").indexOf("1,000.00");
    expect(column(moves, "วันที่ / เลขที่")[kept]).toContain(gone.deposit_number);
    expect(column(moves, "ลูกค้า / รายการ")[kept]).toContain("\nไม่มารับรถ");
    expect(cells(left).map((c) => c.slice(-3))).toEqual([["5,000.00", "4,500.00", "500.00"], ["700.00", "0.00", "700.00"]]);
    expect(cells(left, "total")).toEqual([["1,200.00"]]);
    expect(checks.join()).toContain("รออนุมัติ");
  });

  it("shows an earlier day as it stood then", async () => {
    const { deposit } = await leave(3000);
    await movedTo(deposit.id, daysAgo(10));
    await payOut(deposit.id, { kind: "refund", amount: 3000, channel: "cash" });
    const then = await read(admin, "customer_deposits", { from: daysAgo(5), to: daysAgo(4) });
    expect(held(then.sheets[0])).toBe("3,000.00 บาท");
    expect(cells(then.sheets[0])).toEqual([]);
    expect(cells(then.sheets[1])[0]!.at(-1)).toBe("3,000.00");
    const now = await read(admin, "customer_deposits", oneDay);
    expect(held(now.sheets[0])).toBe("0.00 บาท");
    expect(cells(now.sheets[1])).toEqual([]);
  });
});

describe("Daily cash report", () => {
  it("comes to the cash the drawer should hold, and its details to the summary", async () => {
    await start(admin, 5000);
    await sell(admin); // 64,200 in cash
    await admin.done("POST", "/cash-drawer/entries", {
      date: today,
      lines: [{ category: "parts_sales", amount: 1000, transfer_amount: 300 }],
    });
    await admin.done("POST", "/cash-drawer/entries", {
      date: today,
      lines: [
        { category: "food", amount: 200 },
        { category: "bank_deposit", amount: 60000 },
      ],
    });

    const { sheets } = await read(admin, "daily_cash_flow", oneDay);
    const [sheet, sold, income, expenses] = sheets;
    // 5,000 + 64,200 + 1,000 − 200 − 60,000
    expect(summary(sheet, "เงินสดประจำวัน")).toBe("10,000.00 บาท");
    // 64,200 − 53,500 − 200
    expect(summary(sheet, "กำไรสุทธิขั้นต้นประจำวัน")).toBe("10,500.00 บาท");
    expect(cells(sheet, "total")).toEqual([["70,500.00", "10,700.00", "", "60,500.00"]]);
    expect(cells(sold, "total")).toEqual([["64,200.00", "64,200.00", "0.00"]]);
    expect(cells(income, "total")).toEqual([["65,500.00"]]); // without the 5,000 brought forward
    expect(cells(expenses, "total")).toEqual([["60,500.00"]]);
  });

  it("takes a cancelled sale off the profit and asks after its money", async () => {
    await start(admin, 0);
    const { sale } = await sell(admin);
    await prisma.sale.update({ where: { id: sale.id }, data: { saleDate: day(daysAgo(3)) } });
    await cancel(admin, sale.id);

    const before = await read(admin, "daily_cash_flow", oneDay);
    expect(summary(before.sheets[0], "หักกำไรคืนรถ")).toBe("10,700.00 บาท");
    expect(summary(before.sheets[0], "กำไรสุทธิขั้นต้นประจำวัน")).toBe("-10,700.00 บาท");
    expect(before.checks.join()).toContain("การขายที่ยกเลิกแล้ว 64,200.00 บาท");

    await admin.done("POST", "/cash-drawer/entries", {
      date: today,
      lines: [{ category: "customer_refund", amount: 64200, description: "ยกเลิกซื้อรถ" }],
    });
    const after = await read(admin, "daily_cash_flow", oneDay);
    expect(summary(after.sheets[0], "เงินสดประจำวัน")).toBe("0.00 บาท");
    // Money given back is not an expense
    expect(summary(after.sheets[0], "กำไรสุทธิขั้นต้นประจำวัน")).toBe("-10,700.00 บาท");
    expect(after.checks.join()).not.toContain("การขายที่ยกเลิกแล้ว");
  });

  it("adds the commission and a kept deposit to the profit, and leaves customers' own money out of it", async () => {
    await start(admin, 1000);
    // 10,700 on the motorcycle, and 1,500 that the finance company sends on top
    const { sale } = await sell(admin, {
      payment_method: "finance_company",
      finance_company_name: "ไฟแนนซ์ทดสอบ",
      down_payment: 4200,
      commission_amount: 1500,
    });
    await admin.done("POST", `/sales/${sale.id}/finance-money`, { received_on: today, payout: 60000, commission: 1500 });
    const customer = await factories.createCustomer();
    const deposit = await admin.done("POST", "/deposits", { kind: "booking", customer_id: customer.id, amount: 3000, wanted: "Fino" });
    for (const p of await prisma.payment.findMany()) await admin.done("PATCH", `/payments/${p.id}/verify`, { verified: true });
    const payOut = async (body: object) => (await admin.done("POST", `/deposits/${deposit.id}/payouts`, body)).movements.at(-1);
    await payOut({ kind: "refund", amount: 2000, channel: "cash" });
    const kept = await payOut({ kind: "kept", amount: 1000, notes: "ไม่มารับรถ" });
    await admin.done("POST", `/deposits/${deposit.id}/payouts/${kept.id}/decide`, { approved: true });

    const [sheet, , income, expenses] = (await read(admin, "daily_cash_flow", oneDay)).sheets;
    // 1,000 + 4,200 + 3,000 − 2,000
    expect(summary(sheet, "เงินสดประจำวัน")).toBe("6,200.00 บาท");
    expect(summary(sheet, "รวมค่าคอมมิชชันที่ได้รับ")).toBe("1,500.00 บาท");
    expect(summary(sheet, "รวมมัดจำที่ร้านเก็บไว้")).toBe("1,000.00 บาท");
    expect(summary(sheet, "กำไรสุทธิขั้นต้นประจำวัน")).toBe("13,200.00 บาท");
    const line = (label: string) => cells(sheet).find((c) => c[0] === label || c[3] === label);
    expect(line("เงินมัดจำจองรถ")![1]).toBe("3,000.00");
    expect(line("คืนเงินมัดจำ/เงินฝาก")!.at(-1)).toBe("2,000.00");
    expect(cells(income).some((c) => c[0] === deposit.deposit_number)).toBe(true);
    // Each side adds up to its total on the summary, the 1,000 brought forward aside
    expect(cells(sheet, "total")[0]![0]).toBe("69,700.00");
    expect(cells(income, "total")).toEqual([["68,700.00"]]);
    expect(cells(expenses, "total")).toEqual([[cells(sheet, "total")[0]!.at(-1)]]);
  });

  it("counts a deposit on the day it came in, not again when it pays", async () => {
    await start(admin, 0);
    const customer = await factories.createCustomer();
    const deposit = await admin.done("POST", "/deposits", { kind: "booking", customer_id: customer.id, amount: 5000, wanted: "Fino" });
    await admin.done("PATCH", `/payments/${deposit.movements[0].id}/verify`, { verified: true });
    const bike = await factories.createMotorcycle({ costPrice: 50000 as never, costVat: 3500 as never });
    await admin.done("POST", "/sales", {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: bike.id,
      total_price: 64200,
      payment_method: "cash",
      deposits: [{ id: deposit.id }],
    });
    const [sheet, sold] = (await read(admin, "daily_cash_flow", oneDay)).sheets;
    expect(summary(sheet, "เงินสดประจำวัน")).toBe("64,200.00 บาท");
    expect(summary(sheet, "กำไรสุทธิขั้นต้นประจำวัน")).toBe("10,700.00 บาท");
    expect(cells(sold, "total")).toEqual([["64,200.00", "64,200.00", "0.00"]]);
  });

  it("lists wholesale motorcycles, and the bill's invoice on every report that names one", async () => {
    await start(admin, 0);
    const dealer = await factories.createCustomer();
    const motorcycles = [];
    for (let i = 0; i < 2; i++) {
      const bike = await factories.createMotorcycle({ costPrice: 50000 as never, costVat: 3500 as never });
      motorcycles.push({ id: bike.id, price: 57000 });
    }
    const bill = await admin.done("POST", "/wholesale-bills", { customer_id: dealer.id, motorcycles });
    const { sheets } = await read(admin, "daily_cash_flow", oneDay);
    expect(column(sheets[1], "วันที่ / ประเภท").map((c) => c.split("\n")[1])).toEqual(["ขายส่ง", "ขายส่ง"]);
    expect(column(sheets[1], "เลขบัญชี / ใบกำกับภาษี").map((c) => c.split("\n")[0])).toEqual([bill.bill_number, bill.bill_number]);
    expect(cells(sheets[1], "total")).toEqual([["114,000.00", "0.00", "114,000.00"]]);
    expect(summary(sheets[0], "กำไรสุทธิขั้นต้นประจำวัน")).toBe("7,000.00 บาท");

    const without = await read(admin, "sales_vat");
    expect(without.checks.join()).toContain(`${bill.bill_number} ยอด 114,000.00 บาท`);
    const { tax_invoices: made } = await admin.done("POST", `/wholesale-bills/${bill.id}/tax-invoice`);
    const vat = await read(admin, "sales_vat");
    expect(vat.checks.join()).not.toContain(bill.bill_number);
    expect(column(vat.sheets[0], "รวม")).toEqual(["114,000.00"]);
    expect(column(vat.sheets[0], "หมายเหตุ")).toEqual(["ขายส่ง"]);
    const movement = await read(admin, "stock_movement");
    expect(JSON.stringify(movement.sheets[0].rows)).toContain(made[0].invoice_number);

    await admin.done("POST", `/wholesale-bills/${bill.id}/cancel`, { reason: "คืนรถ" });
    expect(column((await read(admin, "sales_vat")).sheets[0], "หมายเหตุ")).toEqual(["ขายส่ง, ยกเลิกการขาย"]);
  });

  it("says nothing of profit to who may not see costs", async () => {
    await start(admin, 100);
    await sell(admin);
    const staff = await callerFor("cash_drawer.view");
    const { sheets } = await read(staff, "daily_cash_flow", oneDay);
    expect(sheets.map((s: any) => s.tab)).toEqual(["สรุป", "รถที่ขาย", "รายได้", "รายจ่าย"]);
    expect(JSON.stringify(sheets)).not.toMatch(/กำไร|10,700/);
  });

  it("explains itself on a day without a drawer", async () => {
    const { sheets, checks } = await read(admin, "daily_cash_flow", oneDay);
    expect(sheets[0].rows).toEqual([]);
    expect(checks[0]).toContain("ไม่มีการนับเงิน");
  });
});

describe("Report sets", () => {
  const names: string[] = [];
  const set = (extra: Record<string, unknown> = {}) => {
    const name = `ชุดทดสอบ ${names.length}-${Date.now()}`;
    names.push(name);
    return { name, period: "day", reports: ["stock_on_hand", "sales_vat"], ...extra };
  };
  // The sets the migration made stay
  afterEach(() => prisma.reportSet.deleteMany({ where: { name: { in: names } } }));

  it("starts with one for closing the day and one for the accountant", async () => {
    const { sets } = await admin.done("GET", "/reports");
    expect(sets.map((s: any) => s.period)).toEqual(expect.arrayContaining(["day", "month"]));
  });

  it("can be made, changed and deleted, each name once", async () => {
    const input = set();
    const made = await admin.done("POST", "/reports/sets", input);
    expect(made).toMatchObject(input);
    expect((await admin.call("POST", "/reports/sets", input)).status).toBe(409);

    const changed = await admin.done("PUT", `/reports/sets/${made.id}`, {
      ...input,
      period: "month",
      reports: ["purchase_vat", "sales_vat", "purchase_vat"],
    });
    expect(changed).toMatchObject({ id: made.id, period: "month", reports: ["purchase_vat", "sales_vat"] });

    await admin.done("DELETE", `/reports/sets/${made.id}`);
    expect((await admin.call("DELETE", `/reports/sets/${made.id}`)).status).toBe(404);
  });

  it("refuses a set without reports, with an unknown one, or from who may not edit", async () => {
    expect((await admin.call("POST", "/reports/sets", set({ reports: [] }))).status).toBe(400);
    expect((await admin.call("POST", "/reports/sets", set({ reports: ["profit"] }))).status).toBe(400);
    const reader = await callerFor("finance.view");
    expect((await reader.call("POST", "/reports/sets", set())).status).toBe(403);
  });

  async function print(user: Caller, reports: string, extra = "") {
    const res = await fetch(`${TEST_API_URL}/api/v1/reports/print?reports=${reports}&from=${month.from}&to=${month.to}${extra}`, {
      headers: { Authorization: `Bearer ${user.token}` },
    });
    return { status: res.status, type: res.headers.get("content-type") ?? "", html: await res.text() };
  }

  it("prints every report of a set on one page, in the order of the set", async () => {
    const { status, type, html } = await print(admin, "sales_vat,stock_on_hand,daily_cash_flow", "&now=1");
    expect(status).toBe(200);
    expect(type).toContain("text/html");
    const titles = [...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map((m) => m[1]);
    expect(titles[0]).toBe("รายงานภาษีขาย");
    expect(titles[1]).toContain("รายงานสต็อกคงเหลือ");
    expect(titles.at(-1)).toBe("รายงานเงินสดรายวัน");
    expect(html).toContain("data-print-now");
    // Day/month/year with the CE year; a month alone goes by its name
    expect(html).toContain(`ณ วันที่ ${asRead(today)}`);
    expect(html).toContain(`เดือนภาษี ${CE_DATES.month(today)}`);
  });

  it("leaves out reports the user may not read, and says which", async () => {
    const staff = await callerFor("inventory.view");
    const { status, html } = await print(staff, "sales_vat,stock_on_hand");
    expect(status).toBe(200);
    expect(html).toContain("ไม่มีสิทธิ์ดู ภาษีขาย");
    expect(html).not.toContain("<h2>รายงานภาษีขาย");
    expect((await print(staff, "sales_vat")).status).toBe(403);
  });

  it("refuses impossible days", async () => {
    for (const query of [`from=${today}&to=${daysAgo(1)}`, "from=2020-01-01&to=2026-01-01", "from=x&to=y", ""]) {
      expect((await admin.call("GET", `/reports/stock_on_hand?${query}`)).status, query).toBe(400);
    }
  });
});
