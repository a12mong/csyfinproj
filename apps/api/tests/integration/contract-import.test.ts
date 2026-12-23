import { beforeEach, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { testPrisma as prisma } from "../setup";
import { factories } from "../factories";
import { TEST_API_URL, generateToken, makeRequest } from "../helpers";
import { buildTemplate } from "../../src/modules/contract-import/template";
import { CONTRACT_COLUMNS, OVERRIDE_COLUMNS, PAYMENT_COLUMNS, SHEETS } from "../../src/modules/contract-import/columns";
import { idCardChecksumOk } from "../../src/modules/contract-import/values";

// Every person, card and vehicle number below is made up.
type Row = Record<string, string | number | Date | null>;
const API = `${TEST_API_URL}/api/v1`;

/** Fill the real template, the way the shop would. */
async function workbook(contracts: Row[], payments: Row[] = [], overrides: Row[] = []): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildTemplate()) as unknown as ArrayBuffer);
  const fill = (sheet: string, columns: readonly { key: string }[], firstRow: number, rows: Row[]) => {
    const ws = wb.getWorksheet(sheet)!;
    rows.forEach((row, r) =>
      columns.forEach((c, i) => {
        if (row[c.key] !== undefined) ws.getCell(firstRow + r, i + 1).value = row[c.key]!;
      })
    );
  };
  fill(SHEETS.contracts, CONTRACT_COLUMNS, 3, contracts);
  fill(SHEETS.payments, PAYMENT_COLUMNS, 2, payments);
  fill(SHEETS.overrides, OVERRIDE_COLUMNS, 2, overrides);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

function validIdCard(seed: number): string {
  const base = `1${String(seed).padStart(11, "0")}`;
  for (let d = 0; d < 10; d++) if (idCardChecksumOk(base + d)) return base + d;
  throw new Error("unreachable");
}

const contractRow = (n: number, extra: Row = {}): Row => ({
  accountNo: `999-${String(n).padStart(4, "0")}`,
  contractDate: "5/2/2568",
  customerName: `นายทดสอบ คนที่${n}`,
  idCard: validIdCard(n),
  phone: `08000000${String(n).padStart(2, "0")}`,
  address: "1 ม.1 ต.ทดสอบ",
  reference1: "นางสมมุติ ทดสอบ 0800000099",
  model: "รุ่นทดสอบ",
  color: "ดำ",
  chassis: `TESTCHASSIS${n}`,
  engine: `TE01E-${n}`,
  hpPrice: 95000,
  down: 5000,
  numInstallments: 36,
  installmentAmount: 2500,
  firstDue: "5/3/2568",
  cashPrice: 67000,
  ratePerMonth: 1.25,
  remaining: 90000,
  ...extra,
});

/** Dates and money of the partly paid paper card: late, and several on one day. */
const cardPayments = (accountNo: string): Row[] => [
  { accountNo, installment: "ดาวน์", paidDate: "5 ก.พ. 68", amount: 5000, receipt: "68T-0001", payer: "ผู้จ่าย ก", receiver: "พนักงาน ก" },
  { installment: 1, paidDate: "5/3/68", amount: 2500, receipt: "68T-0002" },
  { installment: "2", paidDate: "2/4/2568", amount: "2,500", receipt: "68T-0003" },
  { installment: "3", paidDate: "4/6/2025", amount: 2500, receipt: "68T-0004" },
  { installment: "4", paidDate: "7/8/2568", amount: 2500, receipt: "68T-0005", penciled: 160 },
  { installment: "5", paidDate: "7/8/2568", amount: 2500, receipt: "68T-0006", penciled: 85 },
  { installment: "6", paidDate: "7/8/2568", amount: 2500, receipt: "68T-0007" },
  { installment: "7", paidDate: "14/10/2568", amount: 2500, receipt: "68T-0008", channel: "โอน" },
  { installment: "8", paidDate: "14/10/2568", amount: 2500, receipt: "68T-0009" },
  { installment: "9", paidDate: "27/11/2568", amount: 2500, receipt: "68T-0010" },
  { installment: "10", paidDate: new Date(Date.UTC(2026, 3, 11)), amount: 2500, receipt: "69T-0011" },
];

describe("Contract import from Excel", () => {
  let token: string;
  let adminId: string;

  beforeEach(async () => {
    const admin = await factories.createAdmin();
    adminId = admin.id;
    token = generateToken({ email: admin.email, role: "admin" }, admin.id);
  });

  async function post(path: string, file: Buffer, fields: Record<string, string> = {}, auth = token) {
    const form = new FormData();
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    form.append("file", new Blob([new Uint8Array(file)]), "contracts.xlsx");
    const res = await fetch(`${API}${path}`, { method: "POST", headers: { Authorization: `Bearer ${auth}` }, body: form });
    return { status: res.status, body: (await res.json()) as any };
  }
  const preview = (file: Buffer) => post("/contract-imports/preview", file);
  async function importFile(file: Buffer) {
    const checked = await preview(file);
    expect(checked.status).toBe(200);
    return post("/contract-imports", file, { file_hash: checked.body.data.file_hash });
  }
  const errorsOf = (row: any) => row.issues.filter((i: any) => i.level === "error").map((i: any) => i.message).join("\n");
  const importedContract = (contractNumber: string) =>
    prisma.contract.findUniqueOrThrow({
      where: { contractNumber },
      include: {
        customer: true,
        contractParties: true,
        contractSales: { include: { sale: { include: { motorcycle: true, payments: true } } } },
        installments: { orderBy: { installmentNumber: "asc" }, include: { payments: true } },
      },
    });

  it("imports a partly paid card as motorcycle, customer, sale, contract and installments", async () => {
    const file = await workbook([contractRow(1, { remaining: 65000, plate: "1กก 1" })], cardPayments("999-0001"));

    const checked = await preview(file);
    expect(checked.body.data.contracts[0].issues).toEqual([]);
    expect(checked.body.data.contracts[0].summary).toMatchObject({ paid_installments: 10, paid_amount: 25000, remaining: 65000 });
    expect(await prisma.contract.count()).toBe(0); // checking saves nothing

    const res = await importFile(file);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ imported_count: 1, failed_count: 0, error_count: 0 });

    const c = await importedContract("999-0001");
    const sale = c.contractSales[0]!.sale;
    expect(c.status).toBe("active");
    expect(Number(c.totalPrincipal)).toBe(62000);
    expect(Number(c.totalInterest)).toBe(28000);
    expect(Number(c.totalAmount)).toBe(90000);
    expect(c).toMatchObject({ interestMethod: "flat_monthly", installmentRounding: 10 });
    expect(Number(c.interestRate)).toBe(1.25);
    expect(Number(c.installments[9]!.remainingBalance)).toBe(65000); // the card's "คงเหลือ" column
    expect(c.contractParties.map((p) => p.role).sort()).toEqual(["buyer", "seller"]);
    expect(c.notes).toContain("ทะเบียนรถ: 1กก 1");
    expect(c.notes).toContain("งวด 4 = 160, งวด 5 = 85");

    expect(sale.saleDate.toISOString().slice(0, 10)).toBe("2025-02-05");
    expect(sale).toMatchObject({ customerId: c.customerId, paymentMethod: "installment", status: "active", numInstallments: 36 });
    expect(Number(sale.totalPrice)).toBe(67000);
    expect(Number(sale.financeAmount)).toBe(62000);
    expect(sale.motorcycle).toMatchObject({ status: "sold", chassisNumber: "TESTCHASSIS1", year: 2025 });
    expect(sale.payments).toHaveLength(1);
    expect(sale.payments[0]).toMatchObject({ verified: true });
    expect(Number(sale.payments[0]!.amount)).toBe(5000);

    expect(c.installments).toHaveLength(36);
    expect(c.installments.every((i) => i.saleId === sale.id && Number(i.amountDue) === 2500)).toBe(true);
    expect(c.installments[35]!.dueDate.toISOString().slice(0, 10)).toBe("2028-02-05");
    expect(c.installments.filter((i) => i.status === "paid")).toHaveLength(10);
    expect(c.installments[3]!.payments[0]!.notes).toContain("ใบเสร็จ 68T-0005");
    expect(c.installments[3]!.payments[0]!.paymentDate.toISOString().slice(0, 10)).toBe("2025-08-07");
    expect(c.installments[6]!.payments[0]!.paymentChannel).toBe("bank_transfer");
    expect(c.installments[9]!.payments[0]!.paymentDate.toISOString().slice(0, 10)).toBe("2026-04-11");
    const total = (k: "principalPortion" | "interestPortion") => c.installments.reduce((s, i) => s + Number(i[k]) * 100, 0) / 100;
    expect(total("principalPortion")).toBeCloseTo(62000, 2);
    expect(total("interestPortion")).toBeCloseTo(28000, 2);
  });

  it("creates no tax invoice and no customer message for imported payments", async () => {
    await importFile(await workbook([contractRow(1, { remaining: 65000 })], cardPayments("999-0001")));
    expect(await prisma.taxInvoice.count()).toBe(0);
    expect(await prisma.notificationLog.count()).toBe(0);
    expect(await prisma.payment.count({ where: { verified: false } })).toBe(0);
  });

  it("skips contracts that are already in when the same file is uploaded again", async () => {
    const file = await workbook([contractRow(1, { remaining: 65000 })], cardPayments("999-0001"));
    await importFile(file);
    const again = await importFile(file);
    expect(again.body.data).toMatchObject({ imported_count: 0, already_imported_count: 1 });
    expect(await prisma.contract.count()).toBe(1);
    expect(await prisma.payment.count()).toBe(11);
  });

  it("lets only one of two simultaneous imports of the same file in", async () => {
    const file = await workbook([contractRow(1)]);
    const { body } = await preview(file);
    const both = await Promise.all([1, 2].map(() => post("/contract-imports", file, { file_hash: body.data.file_hash })));
    expect(both.reduce((n, r) => n + r.body.data.imported_count, 0)).toBe(1);
    expect(await prisma.contract.count()).toBe(1);
    expect(await prisma.motorcycle.count()).toBe(1);
    expect(await prisma.sale.count()).toBe(1);
  });

  it("imports the good contracts, reports the bad ones, and takes them once corrected", async () => {
    const good = contractRow(1);
    const bad = contractRow(2, { remaining: 80000 });
    const first = await importFile(await workbook([good, bad]));
    expect(first.body.data).toMatchObject({ imported_count: 1, error_count: 1 });
    expect(await prisma.customer.count()).toBe(1); // nothing of the bad row was saved

    const second = await importFile(await workbook([good, contractRow(2)]));
    expect(second.body.data).toMatchObject({ imported_count: 1, already_imported_count: 1, error_count: 0 });
  });

  it("refuses amounts that don't add up", async () => {
    const { body } = await preview(
      await workbook(
        [
          contractRow(1, { hpPrice: 96000 }),
          contractRow(2, { remaining: 87500 }),
          contractRow(3, { remaining: 87500 }),
          contractRow(4, { cashPrice: 99000 }),
          contractRow(5, { paidThrough: 2, remaining: 85000 }),
        ],
        [
          { accountNo: "999-0003", installment: "1", paidDate: "5/3/2568", amount: 3000 },
          { accountNo: "999-0005", installment: "1", paidDate: "5/3/2568", amount: 1000 },
        ]
      )
    );
    const [price, remaining, over, cash, shortcut] = body.data.contracts;
    expect(errorsOf(price)).toContain("ไม่เท่าราคาเช่าซื้อ");
    expect(errorsOf(remaining)).toContain("กระดาษเหลือ 87,500");
    expect(errorsOf(over)).toContain("เกินค่างวด");
    expect(errorsOf(cash)).toContain("ราคาเงินสดสูงกว่าราคาเช่าซื้อ");
    expect(errorsOf(shortcut)).toContain("จ่ายไม่ครบ");
    expect(body.data.ready_count).toBe(0);
  });

  it("refuses duplicates inside the file and rows it can't place", async () => {
    const { body } = await preview(
      await workbook(
        [contractRow(1), contractRow(1, { chassis: "OTHER1", engine: "OTHER1" }), contractRow(2, { chassis: "SAME" }), contractRow(3, { chassis: "same" })],
        [{ accountNo: "999-7777", installment: "1", paidDate: "5/3/2568", amount: 2500 }]
      )
    );
    expect(body.data.contracts.map((c: any) => c.status)).toEqual(["error", "error", "error", "error"]);
    expect(errorsOf(body.data.contracts[2])).toContain("เลขตัวถังซ้ำกันในไฟล์");
    expect(body.data.file_issues[0].message).toContain("999-7777 ไม่มีในแผ่น");
  });

  it("imports very old cards that name no motorcycle, phone or ID card, and completes them later", async () => {
    const old: Row = {
      accountNo: "999-0009", customerName: "นายเก่าแก่ ทดสอบ", hpPrice: 40000, down: 4000, numInstallments: 24,
      installmentAmount: 1500, firstDue: "1/8/2567", paidThrough: 20, remaining: 6000,
    };
    const res = await importFile(await workbook([old]));
    expect(res.body.data.imported_count).toBe(1);

    let c = await importedContract("999-0009");
    expect(c.contractSales).toHaveLength(0);
    expect(c.installments.filter((i) => i.status === "paid")).toHaveLength(20);
    expect(c.installments[0]!.payments[0]!.notes).toContain("ใช้วันกำหนดแทนวันจ่ายจริง");
    expect(c.customer.phone).toBe("-");
    expect(c.customer.idCardNumber).toMatch(/^OLD-[0-9A-F]{9}$/);

    const incomplete = (await (await makeRequest("GET", "/api/v1/contract-imports/incomplete", token)).json()) as any;
    expect(incomplete.data).toHaveLength(1);
    expect(incomplete.data[0]).toMatchObject({ missing: ["id_card", "phone", "sale", "cash_price"], down_payment: 4000, remaining: 6000 });

    // The customer page counts debt of a contract without a sale
    const customer = (await (await makeRequest("GET", `/api/v1/customers/${c.customerId}`, token)).json()) as any;
    expect(customer.data).toMatchObject({ totalDebt: 36000, paidAmount: 30000 });

    const before = c.installments.map((i) => [i.dueDate.getTime(), Number(i.amountDue), Number(i.amountPaid), i.status]);
    const patch = await makeRequest("PATCH", `/api/v1/contract-imports/incomplete/${c.id}`, token, {
      id_card_number: validIdCard(9), phone: "080-000-0009", cash_price: 31000,
      motorcycle: { model: "รุ่นเก่า", color: "แดง", year: 2567, chassis_number: "old-chassis-9", engine_number: "OLD 9", down_payment: 4000 },
    });
    expect(patch.status).toBe(200);
    expect(((await patch.json()) as any).data.missing).toEqual([]);

    c = await importedContract("999-0009");
    expect(c.customer).toMatchObject({ phone: "0800000009", idCardNumber: validIdCard(9) });
    expect(c.contractSales[0]!.sale.motorcycle).toMatchObject({ chassisNumber: "OLDCHASSIS9", year: 2024, status: "sold" });
    expect(Number(c.contractSales[0]!.sale.totalPrice)).toBe(31000);
    expect(Number(c.totalPrincipal)).toBe(27000);
    expect(Number(c.totalInterest)).toBe(9000);
    expect(c.installments.every((i) => i.saleId === c.contractSales[0]!.saleId && i.interestPortion !== null)).toBe(true);
    expect(c.installments.map((i) => [i.dueDate.getTime(), Number(i.amountDue), Number(i.amountPaid), i.status])).toEqual(before);
  });

  it("moves an old contract to the existing customer when the ID card turns out to be theirs", async () => {
    await importFile(await workbook([contractRow(1), contractRow(2, { customerName: "ทดสอบ คนที่1", idCard: null, phone: null })]));
    const c = await importedContract("999-0002");
    const wrong = await makeRequest("PATCH", `/api/v1/contract-imports/incomplete/${c.id}`, token, { id_card_number: validIdCard(1) });
    expect(wrong.status).toBe(200);
    const [a, b] = await Promise.all([importedContract("999-0001"), importedContract("999-0002")]);
    expect(b.customerId).toBe(a.customerId);
    expect(b.contractSales[0]!.sale.customerId).toBe(a.customerId);
    expect(await prisma.customer.count()).toBe(1);
  });

  it("uses a motorcycle and customer already in the system, and refuses mismatches", async () => {
    const bike = await factories.createMotorcycle({ chassisNumber: "TESTCHASSIS1", engineNumber: "TE01E-1" });
    await factories.createMotorcycle({ chassisNumber: "TESTCHASSIS2", engineNumber: "TE01E-2", status: "sold" });
    const customer = await factories.createCustomer({ name: "ทดสอบ คนที่1", idCardNumber: validIdCard(1) });
    await factories.createCustomer({ name: "คนอื่น", idCardNumber: validIdCard(3), email: "x@test.local" });
    const res = await importFile(await workbook([contractRow(1), contractRow(2), contractRow(3)]));
    expect(res.body.data).toMatchObject({ imported_count: 1, error_count: 2 });
    const c = await importedContract("999-0001");
    expect(c.customerId).toBe(customer.id);
    expect(c.contractSales[0]!.sale.motorcycleId).toBe(bike.id);
    expect(c.contractSales[0]!.sale.motorcycle.status).toBe("sold");
  });

  it("keeps an unusual last installment and closes a fully paid contract", async () => {
    const file = await workbook(
      [contractRow(1, { hpPrice: 94500, paidThrough: 36, contractDate: "31/1/2566", firstDue: "28/2/2566", remaining: 0, installmentAmount: 2500 })],
      [],
      [{ accountNo: "999-0001", installment: 36, amount: 2000 }]
    );
    const res = await importFile(file);
    expect(res.body.data.imported_count).toBe(1);
    const c = await importedContract("999-0001");
    expect(c.status).toBe("completed");
    expect(c.contractSales[0]!.sale.status).toBe("completed");
    expect(Number(c.installments[35]!.amountDue)).toBe(2000);
    expect(c.installments[1]!.dueDate.toISOString().slice(0, 10)).toBe("2023-03-31");
  });

  it("goes on normally afterwards: a new payment lands on the next unpaid installment", async () => {
    await importFile(await workbook([contractRow(1, { remaining: 65000 })], cardPayments("999-0001")));
    const before = await importedContract("999-0001");
    const form = new FormData();
    form.append("contract_id", before.id);
    form.append("amount", "2500");
    form.append("payment_date", "2026-12-01");
    form.append("payment_channel", "cash");
    const res = await fetch(`${API}/payments`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: form });
    expect(res.status).toBe(201);
    const after = await importedContract("999-0001");
    expect(after.installments[10]!.status).toBe("paid");
    const payment = after.installments[10]!.payments[0]!;
    const verify = await makeRequest("PATCH", `/api/v1/payments/${payment.id}/verify`, token, { verified: true });
    expect(verify.status).toBe(200);
    expect(await prisma.taxInvoice.count()).toBe(1); // only the new payment gets one
  });

  it("needs its own permission and the file that was checked", async () => {
    const file = await workbook([contractRow(1)]);
    const staff = await factories.createUser({ email: `staff-import-${Date.now()}@test.local` });
    const staffToken = generateToken({ email: staff.email, role: "staff" }, staff.id);
    expect((await post("/contract-imports/preview", file, {}, staffToken)).status).toBe(403);
    expect((await post("/contract-imports", file, { file_hash: "0".repeat(64) })).status).toBe(409);
    expect((await post("/contract-imports", file)).status).toBe(400);
    expect((await preview(Buffer.from("not a workbook"))).status).toBe(400);
    expect((await preview(Buffer.from("PK\u0003\u0004 broken"))).status).toBe(400);
    expect(await prisma.contract.count()).toBe(0);
    expect(adminId).toBeTruthy();
  });
});
