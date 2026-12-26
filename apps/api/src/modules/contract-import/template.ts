import ExcelJS from "exceljs";
import {
  CONTRACT_COLUMNS,
  OVERRIDE_COLUMNS,
  PAYMENT_COLUMNS,
  SHEETS,
  type CellKind,
  type ColumnDef,
} from "./columns.js";
import { MAX_RATE } from "../contracts/installment-schedule.js";

const FONT = { name: "Tahoma", size: 10 };
const NAVY = "FF1F3864";
const GREY = "FF7F7F7F";
const BAND = "FFD9E2F3";
const WHITE = "FFFFFFFF";
const LINE = { style: "thin" as const, color: { argb: "FFBFBFBF" } };
const BORDER = { top: LINE, left: LINE, bottom: LINE, right: LINE };

/** Rows prepared in the template; the importer itself accepts more. */
const CONTRACT_ROWS = 500;
const PAYMENT_ROWS = 6000;
const OVERRIDE_ROWS = 500;

const NUM_FMT: Record<CellKind, string> = {
  // Text format keeps leading zeros and stops Excel re-reading 5/3/68 as 1968
  text: "@",
  date: "@",
  installment: "@",
  channel: "@",
  int: "0",
  percent: "0.00##",
  money: "#,##0.00",
};

function columnLetter(n: number): string {
  let s = "";
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const colOf = (key: string) => columnLetter(CONTRACT_COLUMNS.findIndex((c) => c.key === key) + 1);

type Validations = { add: (range: string, rule: ExcelJS.DataValidation) => void };

function setUpSheet(
  ws: ExcelJS.Worksheet,
  columns: readonly ColumnDef[],
  headerRow: number,
  rows: number,
  options: { validate: boolean }
) {
  columns.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.width;
    col.numFmt = NUM_FMT[c.kind];
    col.font = FONT;
    col.alignment = {
      vertical: "middle",
      horizontal: c.kind === "money" || c.kind === "int" || c.kind === "percent" ? "right" : "left",
      indent: 1,
    };

    const cell = ws.getCell(headerRow, i + 1);
    cell.value = c.required ? `${c.header} *` : c.header;
    cell.numFmt = "@";
    cell.font = { ...FONT, bold: true, color: { argb: WHITE } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: c.required ? NAVY : GREY } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = BORDER;

    if (!options.validate) return;
    const letter = columnLetter(i + 1);
    const range = `${letter}${headerRow + 1}:${letter}${headerRow + rows}`;
    const prompt = { showInputMessage: true, promptTitle: c.header.slice(0, 32), prompt: c.hint.slice(0, 250) };
    const rule: ExcelJS.DataValidation =
      c.kind === "money"
        ? { type: "decimal", operator: "greaterThanOrEqual", formulae: [0], allowBlank: true, showErrorMessage: true, errorTitle: "ต้องเป็นตัวเลข", error: "ใส่เฉพาะตัวเลข เช่น 2500", ...prompt }
        : c.kind === "percent"
          ? { type: "decimal", operator: "between", formulae: [0, MAX_RATE.flat_monthly], allowBlank: true, showErrorMessage: true, errorTitle: "ดอกเบี้ยต่อเดือน", error: "ใส่เป็นเปอร์เซ็นต์ต่อเดือน เช่น 1.25", ...prompt }
          : c.kind === "int"
            ? { type: "whole", operator: "greaterThanOrEqual", formulae: [0], allowBlank: true, showErrorMessage: true, errorTitle: "ต้องเป็นเลขจำนวนเต็ม", error: "ใส่เลขจำนวนเต็ม เช่น 36", ...prompt }
            : c.kind === "channel"
              ? { type: "list", formulae: ['"เงินสด,โอน"'], allowBlank: true, showErrorMessage: true, errorTitle: "ช่องทาง", error: "เลือก เงินสด หรือ โอน", ...prompt }
              : // "at least 0 characters" accepts anything: this rule only carries the hint
                { type: "textLength", operator: "greaterThanOrEqual", formulae: [0], allowBlank: true, ...prompt };
    (ws as unknown as { dataValidations: Validations }).dataValidations.add(range, rule);
  });
  ws.getRow(headerRow).height = 32;
  ws.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, printTitlesRow: `${headerRow}:${headerRow}` };
}

function addGroupBand(ws: ExcelJS.Worksheet, row: number) {
  let start = 0;
  for (let i = 1; i <= CONTRACT_COLUMNS.length; i++) {
    if (i < CONTRACT_COLUMNS.length && CONTRACT_COLUMNS[i]!.group === CONTRACT_COLUMNS[start]!.group) continue;
    const cell = ws.getCell(row, start + 1);
    cell.value = CONTRACT_COLUMNS[start]!.group;
    ws.mergeCells(row, start + 1, row, i);
    cell.numFmt = "@";
    cell.font = { ...FONT, bold: true, color: { argb: NAVY } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BAND } };
    cell.alignment = { vertical: "middle", horizontal: "center" };
    cell.border = BORDER;
    start = i;
  }
}

// ─── Made-up people and numbers, never a real card ────────────────────────────

const EXAMPLE_CONTRACTS: Array<Partial<Record<(typeof CONTRACT_COLUMNS)[number]["key"], string | number>>> = [
  {
    accountNo: "999-0001", contractDate: "5/2/2025", customerName: "นายตัวอย่าง ใจดี", idCard: "1234567890121",
    phone: "0800000001", address: "1 ม.1 ต.ตัวอย่าง อ.ตัวอย่าง จ.ตัวอย่าง", reference1: "นางสมมุติ ใจดี 0800000002 (แม่)",
    brand: "Yamaha", model: "รุ่นตัวอย่าง A", color: "ดำ", chassis: "EXAMPLECHASSIS001", engine: "EX01E-000001", plate: "1กก 1",
    hpPrice: 95000, down: 5000, numInstallments: 36, installmentAmount: 2500, firstDue: "5/3/2025",
    cashPrice: 67000, ratePerMonth: 1.25, remaining: 82500, notes: "กรอกการชำระทีละงวดในแผ่น การชำระ",
  },
  {
    accountNo: "999-0002", contractDate: "16/4/2026", customerName: "นางสาวสมมุติ มั่นคง", idCard: "1111111111119",
    phone: "0800000003", model: "รุ่นตัวอย่าง B", color: "เทา", chassis: "EXAMPLECHASSIS002", engine: "EX02E-000002",
    hpPrice: 95520, down: 30000, numInstallments: 36, installmentAmount: 1820, firstDue: "16/5/2026",
    cashPrice: 77000, ratePerMonth: 1.09, paidThrough: 3, remaining: 60060, notes: "ใช้ทางลัด จ่ายครบแล้วถึงงวดที่ 3",
  },
  {
    accountNo: "999-0003", customerName: "นายเก่าแก่ จำไม่ได้", hpPrice: 40000, down: 4000, numInstallments: 24,
    installmentAmount: 1500, firstDue: "1/8/2024", paidThrough: 20, remaining: 6000,
    notes: "ลูกค้าเก่ามาก ไม่มีข้อมูลรถ เบอร์ และเลขบัตร ก็นำเข้าได้",
  },
];

const EXAMPLE_PAYMENTS: Array<Partial<Record<(typeof PAYMENT_COLUMNS)[number]["key"], string | number>>> = [
  { accountNo: "999-0001", installment: "ดาวน์", paidDate: "5/2/2025", amount: 5000, receipt: "68ต-0001", payer: "ตัวอย่าง", receiver: "พนักงาน ก", channel: "เงินสด" },
  { installment: "1", paidDate: "5/3/2025", amount: 2500, receipt: "68ต-0002", payer: "ตัวอย่าง", receiver: "พนักงาน ก" },
  { installment: "2", paidDate: "2/4/2025", amount: 2500, receipt: "68ต-0003", payer: "สมมุติ", receiver: "พนักงาน ข" },
  { installment: "3", paidDate: "4/6/2025", amount: 2500, receipt: "68ต-0004", payer: "ตัวอย่าง", receiver: "พนักงาน ข", penciled: 75 },
];

const GUIDE: Array<{ text: string; style?: "title" | "head" }> = [
  { text: "แบบกรอกสัญญาผ่อนที่มีอยู่แล้ว เพื่อนำเข้าระบบ", style: "title" },
  { text: "" },
  { text: "กรอกอย่างไร", style: "head" },
  { text: "1. แผ่น สัญญา: กระดาษ 1 ใบ = 1 แถว หัวตารางสีน้ำเงินที่มี * ต้องกรอก สีเทาเว้นว่างได้" },
  { text: "2. แผ่น การชำระ: 1 แถวในตารางกระดาษที่จ่ายแล้ว = 1 แถว รวมแถวดาวน์ งวดที่ยังไม่จ่ายไม่ต้องกรอก" },
  { text: "3. แผ่น งวดไม่ปกติ: ใช้เฉพาะงวดที่ยอดหรือวันกำหนดไม่เหมือนงวดอื่น เช่น งวดสุดท้าย" },
  { text: "4. แผ่น ตัวอย่าง: ดูได้อย่างเดียว ระบบไม่นำเข้า" },
  { text: "" },
  { text: "ทางลัดเมื่อมีสัญญาจำนวนมาก", style: "head" },
  { text: "ใส่เลขงวดล่าสุดที่จ่ายครบในช่อง จ่ายครบแล้วถึงงวดที่ แล้วข้ามแผ่น การชำระ ได้เลย" },
  { text: "ระบบจะบันทึกวันจ่ายเป็นวันกำหนดของแต่ละงวด และเขียนกำกับไว้ว่าไม่ใช่วันจ่ายจริง ถ้าต้องการเลขใบเสร็จและวันจ่ายจริงให้กรอกแผ่น การชำระ" },
  { text: "" },
  { text: "วันที่", style: "head" },
  { text: "พิมพ์ วัน/เดือน/ปี ค.ศ. เช่น 5/3/2025 ถ้ากระดาษเป็น พ.ศ. พิมพ์ตามนั้นได้เลย เช่น 5/3/2568 หรือ 5/3/68 หรือ 5 มี.ค. 68 ระบบแปลงเป็น ค.ศ. ให้" },
  { text: "" },
  { text: "ลูกค้าเก่าที่ข้อมูลไม่ครบ", style: "head" },
  { text: "ไม่มีเลขบัตร เบอร์โทร หรือข้อมูลรถ ให้เว้นว่าง อย่าใส่เลขมั่ว สัญญาและค่างวดจะเข้าระบบได้ แล้วมาเติมทีหลังในหน้า นำเข้าสัญญาเดิม" },
  { text: "" },
  { text: "ก่อนส่งไฟล์กลับ", style: "head" },
  { text: "ดูคอลัมน์ ตรวจเบื้องต้น ท้ายแผ่น สัญญา ต้องขึ้นว่า ผ่าน ทุกแถว" },
  { text: "ยอดเงินให้คัดลอกตามกระดาษ ระบบจะไม่คำนวณค่างวดใหม่ และจะเทียบช่องคงเหลือกับยอดที่จ่ายให้ก่อนบันทึก" },
  { text: "ไฟล์นี้มีข้อมูลส่วนตัวของลูกค้า ส่งให้เฉพาะคนที่ต้องใช้" },
];

const EXAMPLE_NOTE = "ตัวอย่างนี้เป็นชื่อและตัวเลขสมมุติ ระบบไม่นำเข้าแผ่นนี้";

export async function buildTemplate(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.calcProperties.fullCalcOnLoad = true;

  // ── Guide ──
  const guide = wb.addWorksheet(SHEETS.guide, { views: [{ showGridLines: false }] });
  guide.getColumn(1).width = 120;
  GUIDE.forEach((line, i) => {
    const cell = guide.getCell(i + 1, 1);
    cell.value = line.text;
    cell.alignment = { wrapText: true, vertical: "top" };
    cell.font =
      line.style === "title"
        ? { ...FONT, size: 16, bold: true, color: { argb: NAVY } }
        : line.style === "head"
          ? { ...FONT, size: 11, bold: true, color: { argb: NAVY } }
          : FONT;
    if (line.text.length > 160) guide.getRow(i + 1).height = 30;
  });

  // ── Contracts ──
  const contracts = wb.addWorksheet(SHEETS.contracts, {
    views: [{ state: "frozen", xSplit: 1, ySplit: 2, topLeftCell: "B3", activeCell: "A3" }],
  });
  setUpSheet(contracts, CONTRACT_COLUMNS, 2, CONTRACT_ROWS, { validate: true });
  addGroupBand(contracts, 1);

  const checkCol = CONTRACT_COLUMNS.length + 1;
  const checkLetter = columnLetter(checkCol);
  contracts.getColumn(checkCol).width = 30;
  const checkHead = contracts.getCell(2, checkCol);
  checkHead.value = "ตรวจเบื้องต้น";
  checkHead.font = { ...FONT, bold: true, color: { argb: NAVY } };
  checkHead.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BAND } };
  checkHead.alignment = { vertical: "middle", horizontal: "center" };
  checkHead.border = BORDER;

  const required = CONTRACT_COLUMNS.filter((c) => "required" in c && c.required).map((c) => colOf(c.key));
  const lastInput = columnLetter(CONTRACT_COLUMNS.length);
  const ov = (letter: string) => `'${SHEETS.overrides}'!$${letter}$2:$${letter}$${OVERRIDE_ROWS + 1}`;
  for (let r = 3; r < 3 + CONTRACT_ROWS; r++) {
    const blankRequired = required.map((l) => `${l}${r}=""`).join(",");
    const amount = `${colOf("installmentAmount")}${r}`;
    const special = `(${ov("A")}=$A${r})*(${ov("D")}>0)`;
    const total =
      `${colOf("down")}${r}+${colOf("numInstallments")}${r}*${amount}` +
      `+SUMPRODUCT(${special}*(${ov("D")}-${amount}))`;
    const cell = contracts.getCell(r, checkCol);
    cell.value = {
      formula:
        `IF(COUNTA(A${r}:${lastInput}${r})=0,"",IF(OR(${blankRequired}),"กรอกช่อง * ไม่ครบ",` +
        `IF(COUNTIF($A$3:$A$${CONTRACT_ROWS + 2},A${r})>1,"เลขที่บัญชีซ้ำ",` +
        `IF(ABS(${total}-${colOf("hpPrice")}${r})>0.009,"ดาวน์+ค่างวด ไม่เท่าราคาเช่าซื้อ","ผ่าน"))))`,
      result: "",
    };
    cell.font = FONT;
  }
  contracts.addConditionalFormatting({
    ref: `${checkLetter}3:${checkLetter}${CONTRACT_ROWS + 2}`,
    rules: [
      { type: "expression", priority: 1, formulae: [`${checkLetter}3="ผ่าน"`], style: { font: { color: { argb: "FF00703C" } } } },
      { type: "expression", priority: 2, formulae: [`${checkLetter}3<>""`], style: { font: { color: { argb: "FFC00000" }, bold: true } } },
    ],
  });

  // ── Payments / overrides ──
  const payments = wb.addWorksheet(SHEETS.payments, { views: [{ state: "frozen", xSplit: 2, ySplit: 1 }] });
  setUpSheet(payments, PAYMENT_COLUMNS, 1, PAYMENT_ROWS, { validate: true });
  const overrides = wb.addWorksheet(SHEETS.overrides, { views: [{ state: "frozen", ySplit: 1 }] });
  setUpSheet(overrides, OVERRIDE_COLUMNS, 1, OVERRIDE_ROWS, { validate: true });

  // ── Example (ignored by the importer) ──
  const example = wb.addWorksheet(SHEETS.example, { views: [{ showGridLines: false }], properties: { tabColor: { argb: GREY } } });
  setUpSheet(example, CONTRACT_COLUMNS, 3, 0, { validate: false });
  addGroupBand(example, 2);
  const note = example.getCell(1, 1);
  note.value = EXAMPLE_NOTE;
  note.numFmt = "@";
  note.font = { ...FONT, bold: true, color: { argb: "FFC00000" } };
  EXAMPLE_CONTRACTS.forEach((row, r) => {
    CONTRACT_COLUMNS.forEach((c, i) => {
      const cell = example.getCell(4 + r, i + 1);
      cell.value = row[c.key] ?? null;
      cell.border = BORDER;
    });
  });
  const payHead = 4 + EXAMPLE_CONTRACTS.length + 2;
  const payTitle = example.getCell(payHead - 1, 1);
  payTitle.value = `แผ่น ${SHEETS.payments}`;
  payTitle.font = { ...FONT, bold: true, color: { argb: NAVY } };
  PAYMENT_COLUMNS.forEach((c, i) => {
    const head = example.getCell(payHead, i + 1);
    head.value = "required" in c && c.required ? `${c.header} *` : c.header;
    head.numFmt = "@";
    head.font = { ...FONT, bold: true, color: { argb: WHITE } };
    head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "required" in c && c.required ? NAVY : GREY } };
    head.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    head.border = BORDER;
    EXAMPLE_PAYMENTS.forEach((row, r) => {
      const cell = example.getCell(payHead + 1 + r, i + 1);
      cell.value = row[c.key] ?? null;
      cell.numFmt = NUM_FMT[c.kind];
      cell.alignment = { horizontal: c.kind === "money" ? "right" : "left" };
      cell.border = BORDER;
    });
  });

  return Buffer.from(await wb.xlsx.writeBuffer());
}
