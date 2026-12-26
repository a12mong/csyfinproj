/**
 * Turns the rows of the workbook into one plan per contract, checking them
 * against each other. No database access here: what the file says must be
 * consistent on its own before it is compared with what the system holds.
 *
 * Money is in whole satang throughout. Amounts are taken from the paper and
 * never recomputed: the customer signed those numbers.
 */
import {
  CONTRACT_COLUMNS,
  OVERRIDE_COLUMNS,
  PAYMENT_COLUMNS,
  SHEETS,
  type ColumnDef,
} from "./columns.js";
import type { ParsedWorkbook, RawRow } from "./parse.js";
import {
  cellText,
  formatSatang,
  idCardChecksumOk,
  nameKey,
  normalizePhone,
  parseDate,
  parseInteger,
  parseMoney,
  parsePercent,
  type Parsed,
} from "./values.js";
import { formatThaiDate } from "../../lib/dates.js";
import { dueDateFor } from "../contracts/installment-schedule.js";

export interface Issue {
  level: "error" | "warning";
  sheet: string;
  row: number;
  column?: string;
  message: string;
}

export interface PlannedPayment {
  amount: number;
  date: Date;
  channel: "cash" | "bank_transfer";
  notes: string;
  /** False when the paper has no payment date and the due date stands in for it */
  dateKnown: boolean;
}

export interface PlannedInstallment {
  number: number;
  dueDate: Date;
  amount: number;
  paid: number;
  payments: PlannedPayment[];
}

export interface PlannedBike {
  brand: string;
  model: string;
  color: string;
  year: number;
  chassis: string;
  engine: string;
}

/** What the paper did not say. The contract is imported and completed later. */
export type MissingInfo = "id_card" | "phone" | "sale" | "cash_price";

export interface ContractPlan {
  row: number;
  accountNo: string;
  customer: { name: string; idCard: string | null; phone: string | null; address: string | null };
  bike: PlannedBike | null;
  contractDate: Date;
  hpPrice: number;
  down: number;
  /** null when the paper has no cash price: principal and interest can't be told apart */
  cashPrice: number | null;
  /** Flat rate, percent per month; null when it can't be known */
  monthlyRate: number | null;
  scheduleTotal: number;
  installments: PlannedInstallment[];
  downPayments: PlannedPayment[];
  notes: string[];
  missing: MissingInfo[];
}

export interface PlanResult {
  row: number;
  accountNo: string;
  customerName: string;
  plan: ContractPlan | null;
  issues: Issue[];
}

export interface FilePlan {
  contracts: PlanResult[];
  /** Problems that belong to no contract in the file */
  fileIssues: Issue[];
}

/** Contract numbers the system makes itself; account numbers from the paper must not look like one. */
export const SYSTEM_CONTRACT_PREFIX = "CTR-";

const DOWN = "down" as const;

interface PaymentRow {
  row: number;
  target: number | typeof DOWN;
  payment: PlannedPayment;
  receipt: string;
  penciled: number | null;
}

interface OverrideRow {
  row: number;
  number: number;
  dueDate: Date | null;
  amount: number | null;
}

/** Reads typed cells of one row and collects what could not be read. */
class RowReader<K extends string> {
  constructor(
    private raw: RawRow<K>,
    private sheet: string,
    private columns: readonly ColumnDef<K>[],
    private issues: Issue[]
  ) {}

  private header(key: K) {
    return this.columns.find((c) => c.key === key)!.header;
  }
  error(message: string, key?: K) {
    this.issues.push({ level: "error", sheet: this.sheet, row: this.raw.row, column: key && this.header(key), message });
  }
  warn(message: string, key?: K) {
    this.issues.push({ level: "warning", sheet: this.sheet, row: this.raw.row, column: key && this.header(key), message });
  }
  text(key: K, max: number): string {
    const t = cellText(this.raw.cells[key]).replace(/\s+/g, " ");
    if (t.length > max) this.error(`ยาวเกิน ${max} ตัวอักษร`, key);
    return t;
  }
  private read<T>(key: K, parse: (v: unknown) => Parsed<T>): T | null {
    const p = parse(this.raw.cells[key]);
    if (!p.ok) {
      this.error(p.message, key);
      return null;
    }
    if (p.value === null && this.columns.find((c) => c.key === key)!.required) this.error("ต้องกรอก", key);
    return p.value;
  }
  money(key: K) { return this.read(key, parseMoney); }
  int(key: K) { return this.read(key, parseInteger); }
  percent(key: K) { return this.read(key, parsePercent); }
  date(key: K) { return this.read(key, parseDate); }
}

const accountKey = (s: string) => s.replace(/\s/g, "").toLowerCase();
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);

export function planWorkbook(wb: ParsedWorkbook, today: Date): FilePlan {
  const fileIssues: Issue[] = [];
  const payments = groupPayments(wb, fileIssues);
  const overrides = groupOverrides(wb, fileIssues);
  const seen = new Map<string, PlanResult>();

  const contracts = wb.contracts.map((raw) => {
    const issues: Issue[] = [];
    const r = new RowReader(raw, SHEETS.contracts, CONTRACT_COLUMNS as readonly ColumnDef<(typeof CONTRACT_COLUMNS)[number]["key"]>[], issues);
    const accountNo = r.text("accountNo", 50);
    const key = accountKey(accountNo);
    if (!accountNo) r.error("ต้องกรอก", "accountNo");
    else if (accountNo.toUpperCase().startsWith(SYSTEM_CONTRACT_PREFIX)) {
      r.error(`ขึ้นต้นด้วย ${SYSTEM_CONTRACT_PREFIX} ไม่ได้ เพราะเป็นเลขที่ระบบออกเอง`, "accountNo");
    }

    const own = payments.get(key);
    const ownOverrides = overrides.get(key);
    issues.push(...(own?.issues ?? []), ...(ownOverrides?.issues ?? []));
    const plan = planContract(r, raw.row, accountNo, own?.rows ?? [], ownOverrides?.rows ?? [], today, issues);
    payments.delete(key);
    overrides.delete(key);

    const result: PlanResult = {
      row: raw.row,
      accountNo,
      customerName: cellText(raw.cells.customerName),
      plan: issues.some((i) => i.level === "error") ? null : plan,
      issues,
    };
    const twin = key ? seen.get(key) : undefined;
    if (twin) {
      const message = `เลขที่บัญชี ${accountNo} มีมากกว่าหนึ่งแถว (แถว ${twin.row} และ ${raw.row})`;
      for (const p of [twin, result]) {
        p.plan = null;
        if (!p.issues.some((i) => i.message === message)) {
          p.issues.push({ level: "error", sheet: SHEETS.contracts, row: p.row, column: "เลขที่บัญชี", message });
        }
      }
    } else if (key) seen.set(key, result);
    return result;
  });

  for (const [, orphan] of payments) {
    fileIssues.push({
      level: "error", sheet: SHEETS.payments, row: orphan.firstRow, column: "เลขที่บัญชี",
      message: `เลขที่บัญชี ${orphan.accountNo} ไม่มีในแผ่น ${SHEETS.contracts} (${orphan.count} แถวนี้จะไม่ถูกนำเข้า)`,
    });
  }
  for (const [, orphan] of overrides) {
    fileIssues.push({
      level: "error", sheet: SHEETS.overrides, row: orphan.firstRow, column: "เลขที่บัญชี",
      message: `เลขที่บัญชี ${orphan.accountNo} ไม่มีในแผ่น ${SHEETS.contracts}`,
    });
  }

  checkAcrossContracts(contracts);
  return { contracts, fileIssues };
}

// ─── Payments and overrides, grouped by account ───────────────────────────────

interface Group<T> { accountNo: string; firstRow: number; count: number; rows: T[]; issues: Issue[] }

function groupFor<T>(groups: Map<string, Group<T>>, accountNo: string, row: number): Group<T> {
  const key = accountKey(accountNo);
  let g = groups.get(key);
  if (!g) groups.set(key, (g = { accountNo, firstRow: row, count: 0, rows: [], issues: [] }));
  g.count++;
  return g;
}

function groupPayments(wb: ParsedWorkbook, fileIssues: Issue[]) {
  const groups = new Map<string, Group<PaymentRow>>();
  const receiptOwner = new Map<string, string>();
  let lastAccount = "";
  for (const raw of wb.payments) {
    // Following rows of the same card may leave the account number blank
    const accountNo = cellText(raw.cells.accountNo) || lastAccount;
    if (!accountNo) {
      fileIssues.push({ level: "error", sheet: SHEETS.payments, row: raw.row, column: "เลขที่บัญชี", message: "ต้องกรอก" });
      continue;
    }
    lastAccount = accountNo;
    const g = groupFor(groups, accountNo, raw.row);
    const r = new RowReader(raw, SHEETS.payments, PAYMENT_COLUMNS as readonly ColumnDef<(typeof PAYMENT_COLUMNS)[number]["key"]>[], g.issues);

    const targetText = cellText(raw.cells.installment).replace(/\s/g, "").replace(/^(งวดที่|งวด)/, "");
    let target: number | typeof DOWN | null = null;
    if (!targetText) r.error("ต้องกรอก", "installment");
    else if (/^(เงิน)?ดาวน์?$/.test(targetText) || targetText === "0") target = DOWN;
    else if (/^\d{1,3}$/.test(targetText)) target = Number(targetText);
    else r.error(`อ่านงวด "${targetText}" ไม่ได้ ให้พิมพ์ ดาวน์ หรือเลขงวด`, "installment");

    const date = r.date("paidDate");
    const amount = r.money("amount");
    if (amount === 0) r.error("ต้องมากกว่า 0", "amount");
    const receipt = r.text("receipt", 50);
    const payer = r.text("payer", 100);
    const receiver = r.text("receiver", 100);
    const penciled = r.money("penciled");

    const channelText = cellText(raw.cells.channel).replace(/\s/g, "");
    let channel: "cash" | "bank_transfer" = "cash";
    if (/^(โอน|โอนเงิน|โอนธนาคาร|ธนาคาร)$/.test(channelText)) channel = "bank_transfer";
    else if (channelText && !/^(เงินสด|สด)$/.test(channelText)) r.error(`ไม่รู้จักช่องทาง "${channelText}"`, "channel");

    if (receipt) {
      const owner = receiptOwner.get(receipt);
      if (owner && owner !== accountKey(accountNo)) r.warn(`ใบเสร็จ ${receipt} ซ้ำกับบัญชีอื่นในไฟล์`, "receipt");
      else receiptOwner.set(receipt, accountKey(accountNo));
    }
    if (target === null || date === null || !amount) continue;
    g.rows.push({
      row: raw.row,
      target,
      receipt,
      penciled,
      payment: {
        amount,
        date,
        channel,
        dateKnown: true,
        notes: [
          receipt && `ใบเสร็จ ${receipt}`,
          payer && `ผู้ชำระ ${payer}`,
          receiver && `ผู้รับ ${receiver}`,
          penciled && `จดข้างแถวว่าค้าง ${formatSatang(penciled)} บาท (ไม่รวมในค่างวด)`,
        ].filter(Boolean).join(" · "),
      },
    });
  }
  return groups;
}

function groupOverrides(wb: ParsedWorkbook, fileIssues: Issue[]) {
  const groups = new Map<string, Group<OverrideRow>>();
  for (const raw of wb.overrides) {
    const accountNo = cellText(raw.cells.accountNo);
    if (!accountNo) {
      fileIssues.push({ level: "error", sheet: SHEETS.overrides, row: raw.row, column: "เลขที่บัญชี", message: "ต้องกรอก" });
      continue;
    }
    const g = groupFor(groups, accountNo, raw.row);
    const r = new RowReader(raw, SHEETS.overrides, OVERRIDE_COLUMNS as readonly ColumnDef<(typeof OVERRIDE_COLUMNS)[number]["key"]>[], g.issues);
    const number = r.int("installment");
    const dueDate = r.date("dueDate");
    const amount = r.money("amount");
    if (amount === 0) r.error("ต้องมากกว่า 0", "amount");
    if (number === null) continue;
    if (g.rows.some((o) => o.number === number)) r.error(`งวดที่ ${number} กรอกซ้ำ`, "installment");
    g.rows.push({ row: raw.row, number, dueDate, amount });
  }
  return groups;
}

// ─── One contract ─────────────────────────────────────────────────────────────

function planContract(
  r: RowReader<(typeof CONTRACT_COLUMNS)[number]["key"]>,
  row: number,
  accountNo: string,
  payments: PaymentRow[],
  overrides: OverrideRow[],
  today: Date,
  issues: Issue[]
): ContractPlan | null {
  const missing: MissingInfo[] = [];

  // Customer
  const name = r.text("customerName", 255);
  if (!name) r.error("ต้องกรอก", "customerName");
  let idCard: string | null = r.text("idCard", 40).replace(/[\s-]/g, "") || null;
  if (idCard && !/^\d{13}$/.test(idCard)) {
    r.error("ต้องเป็นตัวเลข 13 หลัก ถ้าไม่ทราบให้เว้นว่าง", "idCard");
    idCard = null;
  } else if (idCard && !idCardChecksumOk(idCard)) {
    r.warn("หลักสุดท้ายไม่ตรงสูตรเลขบัตร อาจพิมพ์ผิด", "idCard");
  } else if (!idCard) missing.push("id_card");
  let phone: string | null = normalizePhone(r.text("phone", 40)) || null;
  if (phone && !/^0\d{8,9}$/.test(phone)) {
    r.error("เบอร์โทรต้องเป็นตัวเลข 9 หรือ 10 หลัก ใส่ได้เบอร์เดียว ถ้าไม่ทราบให้เว้นว่าง", "phone");
    phone = null;
  } else if (!phone) missing.push("phone");
  const address = r.text("address", 1000) || null;

  // Money and schedule
  const hpPrice = r.money("hpPrice");
  const down = r.money("down");
  const count = r.int("numInstallments");
  const amount = r.money("installmentAmount");
  const firstDue = r.date("firstDue");
  const remaining = r.money("remaining");
  const paidThrough = r.int("paidThrough") ?? 0;
  let cashPrice = r.money("cashPrice");
  let monthlyRate = r.percent("ratePerMonth");
  let contractDate = r.date("contractDate");
  if (count !== null && (count < 1 || count > 120)) r.error("จำนวนงวดต้องอยู่ระหว่าง 1 ถึง 120", "numInstallments");
  if (amount === 0) r.error("ต้องมากกว่า 0", "installmentAmount");

  // Bike: only a complete one can become a sale
  const brand = r.text("brand", 100) || "Yamaha";
  const model = r.text("model", 255);
  const color = r.text("color", 50);
  const chassis = r.text("chassis", 100).replace(/[\s-]/g, "").toUpperCase();
  const engine = r.text("engine", 100).replace(/\s/g, "").toUpperCase();
  const plate = r.text("plate", 50);
  const yearTyped = r.int("year");
  const reference1 = r.text("reference1", 500);
  const reference2 = r.text("reference2", 500);
  const freeNotes = r.text("notes", 2000);

  // Everything below works on the numbers, so they all have to be readable
  if (hpPrice === null || down === null || !count || count > 120 || !amount || !firstDue || remaining === null || !name) return null;

  if (!contractDate) {
    contractDate = dueDateFor(firstDue, -1);
    r.warn(`ไม่ได้กรอก ใช้หนึ่งเดือนก่อนงวดแรกแทน (${formatThaiDate(contractDate)})`, "contractDate");
  } else if (contractDate > today) r.error("เป็นวันในอนาคต", "contractDate");
  else if (contractDate > firstDue) r.error("อยู่หลังวันกำหนดงวดที่ 1", "contractDate");

  // A contract signed on the 31st with a first due date of 28 Feb is due on the 31st again
  // in March, so count from the contract date when the first due date follows from it
  const fromContract = dueDateFor(contractDate, 1).getTime() === firstDue.getTime();
  const start = contractDate;
  const installments: PlannedInstallment[] = Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    dueDate: fromContract ? dueDateFor(start, i + 1) : dueDateFor(firstDue, i),
    amount,
    paid: 0,
    payments: [],
  }));
  for (const o of overrides) {
    const inst = installments[o.number - 1];
    if (!inst) {
      issues.push({ level: "error", sheet: SHEETS.overrides, row: o.row, column: "งวดที่", message: `สัญญานี้มี ${count} งวด ไม่มีงวดที่ ${o.number}` });
      continue;
    }
    if (o.amount) inst.amount = o.amount;
    if (o.dueDate) inst.dueDate = o.dueDate;
  }
  const outOfOrder = installments.find((inst, i) => i > 0 && inst.dueDate <= installments[i - 1]!.dueDate);
  if (outOfOrder) r.error(`วันกำหนดของงวดที่ ${outOfOrder.number} ไม่ได้อยู่หลังงวดก่อนหน้า`);

  const scheduleTotal = sum(installments.map((i) => i.amount));
  if (down + scheduleTotal !== hpPrice) {
    r.error(
      `ดาวน์ ${formatSatang(down)} + ค่างวดรวม ${formatSatang(scheduleTotal)} = ${formatSatang(down + scheduleTotal)} ` +
        `ไม่เท่าราคาเช่าซื้อ ${formatSatang(hpPrice)}`,
      "hpPrice"
    );
  }

  // Cash price and rate: used for the principal / interest split only
  if (cashPrice !== null) {
    const principal = cashPrice - down;
    if (principal <= 0) r.error("ราคาเงินสดต้องมากกว่าเงินดาวน์", "cashPrice");
    else if (principal > scheduleTotal) r.error("ราคาเงินสดสูงกว่าราคาเช่าซื้อ", "cashPrice");
    else {
      const actual = ((scheduleTotal - principal) / principal / count) * 100;
      if (monthlyRate === null) monthlyRate = Math.round(actual * 10000) / 10000;
      else {
        const expected = (principal * (1 + (monthlyRate / 100) * count)) / count;
        // The shop rounds installments up by a few baht; more than that is a typo somewhere
        if (Math.min(Math.abs(scheduleTotal / count - expected), Math.abs(amount - expected)) > 1000) {
          r.warn(
            `คิดจากดอกเบี้ย ${monthlyRate}% ต่อเดือนได้งวดละ ${formatSatang(Math.round(expected))} ` +
              `แต่กระดาษเป็น ${formatSatang(amount)} ตรวจราคาเงินสดกับดอกเบี้ยอีกครั้ง (ระบบใช้ยอดตามกระดาษ)`,
            "ratePerMonth"
          );
        }
      }
    }
  } else missing.push("cash_price");

  // Payments
  const downPayments: PlannedPayment[] = [];
  for (const p of payments) {
    const at = (column: string, message: string, level: Issue["level"] = "error") =>
      issues.push({ level, sheet: SHEETS.payments, row: p.row, column, message });
    if (p.payment.date > today) at("วันชำระ", "เป็นวันในอนาคต");
    else if (p.payment.date < contractDate) at("วันชำระ", "อยู่ก่อนวันที่ทำสัญญา", "warning");
    if (p.target === DOWN) {
      downPayments.push(p.payment);
      continue;
    }
    const inst = installments[p.target - 1];
    if (!inst) {
      at("งวด", `สัญญานี้มี ${count} งวด ไม่มีงวดที่ ${p.target}`);
      continue;
    }
    inst.payments.push(p.payment);
    inst.paid += p.payment.amount;
    if (inst.paid > inst.amount) {
      at("จำนวนชำระ", `งวดที่ ${inst.number} จ่ายรวม ${formatSatang(inst.paid)} เกินค่างวด ${formatSatang(inst.amount)} ถ้าจ่ายหลายงวดให้แยกงวดละแถว`);
    }
  }

  // Shortcut: installments paid in full without their details
  if (paidThrough > count) r.error(`สัญญานี้มี ${count} งวด`, "paidThrough");
  let standIn = 0;
  for (const inst of installments.slice(0, paidThrough)) {
    if (inst.paid >= inst.amount) continue;
    if (inst.paid > 0) {
      r.error(`บอกว่าจ่ายครบถึงงวดที่ ${paidThrough} แต่ในแผ่น ${SHEETS.payments} งวดที่ ${inst.number} จ่ายไม่ครบ`, "paidThrough");
      break;
    }
    inst.payments.push({
      amount: inst.amount,
      date: inst.dueDate > today ? today : inst.dueDate,
      channel: "cash",
      notes: "ไม่ได้กรอกรายละเอียดการจ่าย ใช้วันกำหนดแทนวันจ่ายจริง",
      dateKnown: false,
    });
    inst.paid = inst.amount;
    standIn++;
  }
  if (standIn > 0) r.warn(`${standIn} งวดไม่มีวันจ่ายจริง จะบันทึกวันกำหนดเป็นวันจ่าย`, "paidThrough");

  const totalPaid = sum(installments.map((i) => i.paid));
  if (scheduleTotal - totalPaid !== remaining) {
    r.error(
      `กระดาษเหลือ ${formatSatang(remaining)} แต่ค่างวดรวม ${formatSatang(scheduleTotal)} หักที่จ่ายแล้ว ${formatSatang(totalPaid)} ` +
        `เหลือ ${formatSatang(scheduleTotal - totalPaid)}`,
      "remaining"
    );
  }
  const firstOpen = installments.find((i) => i.paid < i.amount);
  const skipped = firstOpen && installments.slice(firstOpen.number).find((i) => i.paid > 0);
  if (skipped) r.warn(`งวดที่ ${firstOpen.number} ยังจ่ายไม่ครบ แต่งวดที่ ${skipped.number} จ่ายแล้ว`);

  // Down payment
  const downPaid = sum(downPayments.map((p) => p.amount));
  if (downPaid > down) r.error(`แถวดาวน์ในแผ่น ${SHEETS.payments} รวม ${formatSatang(downPaid)} เกินเงินดาวน์`, "down");
  else if (downPayments.length === 0 && down > 0) {
    downPayments.push({ amount: down, date: contractDate, channel: "cash", notes: "", dateKnown: true });
  } else if (downPaid < down) {
    r.warn(`จ่ายดาวน์แล้ว ${formatSatang(downPaid)} จาก ${formatSatang(down)} ส่วนที่เหลือจะรออนุมัติในหน้ารับชำระ`, "down");
  }

  // Bike → sale
  let year = contractDate.getUTCFullYear();
  if (yearTyped !== null) {
    year = yearTyped >= 2400 ? yearTyped - 543 : yearTyped;
    if (year < 1970 || year > today.getUTCFullYear() + 1) r.error("ปีรถไม่ถูกต้อง", "year");
  }
  const bikeComplete = Boolean(model && color && chassis && engine);
  const bike: PlannedBike | null = bikeComplete ? { brand, model, color, year, chassis, engine } : null;
  if (!bike) {
    missing.push("sale");
    const known = [model, color, chassis, engine].some(Boolean);
    const lacking = [!model && "รุ่นรถ", !color && "สีรถ", !chassis && "เลขตัวถัง", !engine && "เลขเครื่อง"].filter(Boolean).join(", ");
    r.warn(known ? `ข้อมูลรถขาด ${lacking} จะนำเข้าเป็นสัญญาที่ยังไม่มีใบขาย` : "ไม่มีข้อมูลรถ จะนำเข้าเป็นสัญญาที่ยังไม่มีใบขาย");
  }

  // The paper's other details have no field of their own, so they stay readable in the notes
  const notes: string[] = [];
  if (!bike) {
    const known = [model && `รุ่น ${model}`, color && `สี ${color}`, chassis && `ตัวถัง ${chassis}`, engine && `เครื่อง ${engine}`].filter(Boolean);
    if (known.length > 0) notes.push(`รถ (ข้อมูลไม่ครบ): ${brand} ${known.join(" ")}`);
    if (down > 0) {
      const how = downPayments.map((p) => `${formatThaiDate(p.date)}${p.notes ? ` ${p.notes}` : ""}`).join(", ");
      notes.push(`เงินดาวน์ตามกระดาษ ${formatSatang(down)} บาท (${how})`);
    }
  }
  if (plate) notes.push(`ทะเบียนรถ: ${plate}`);
  if (reference1) notes.push(`ผู้ค้ำประกัน/อ้างอิง 1: ${reference1}`);
  if (reference2) notes.push(`ผู้ค้ำประกัน/อ้างอิง 2: ${reference2}`);
  const penciled = payments.filter((p) => p.penciled);
  if (penciled.length > 0) {
    notes.push(
      `ยอดค้างที่จดไว้ข้างแถว: ${penciled.map((p) => `${p.target === DOWN ? "ดาวน์" : `งวด ${p.target}`} = ${formatSatang(p.penciled!)}`).join(", ")} บาท`
    );
  }
  if (freeNotes) notes.push(`หมายเหตุ: ${freeNotes}`);

  return {
    row, accountNo, customer: { name, idCard, phone, address }, bike, contractDate, hpPrice, down,
    cashPrice, monthlyRate, scheduleTotal, installments, downPayments, notes, missing,
  };
}

// ─── Contracts against each other ─────────────────────────────────────────────

function checkAcrossContracts(results: PlanResult[]) {
  const block = (p: PlanResult, column: string, message: string) => {
    p.plan = null;
    p.issues.push({ level: "error", sheet: SHEETS.contracts, row: p.row, column, message });
  };
  const byChassis = new Map<string, PlanResult>();
  const byEngine = new Map<string, PlanResult>();
  const byIdCard = new Map<string, { result: PlanResult; name: string }>();
  // Plans can be cleared while looping, so work from what was planned at the start
  for (const { p, plan } of results.flatMap((p) => (p.plan ? [{ p, plan: p.plan }] : []))) {
    if (plan.bike) {
      const sameChassis = byChassis.get(plan.bike.chassis);
      const sameEngine = byEngine.get(plan.bike.engine);
      if (sameChassis) for (const x of [sameChassis, p]) block(x, "เลขตัวถัง", `เลขตัวถังซ้ำกันในไฟล์ (แถว ${sameChassis.row} และ ${p.row})`);
      else byChassis.set(plan.bike.chassis, p);
      if (sameEngine) for (const x of [sameEngine, p]) block(x, "เลขเครื่อง", `เลขเครื่องซ้ำกันในไฟล์ (แถว ${sameEngine.row} และ ${p.row})`);
      else byEngine.set(plan.bike.engine, p);
    }
    if (plan.customer.idCard) {
      const same = byIdCard.get(plan.customer.idCard);
      if (!same) byIdCard.set(plan.customer.idCard, { result: p, name: plan.customer.name });
      else if (nameKey(same.name) !== nameKey(plan.customer.name)) {
        for (const x of [same.result, p]) {
          block(x, "เลขบัตรประชาชน", `เลขบัตรเดียวกันแต่ชื่อไม่ตรงกัน (แถว ${same.result.row} และ ${p.row}) ถ้าเป็นคนเดียวกันให้พิมพ์ชื่อให้เหมือนกัน`);
        }
      }
    }
  }
}

/**
 * Split each installment into principal and interest in proportion to its
 * amount. Rounds on the running total, so the parts always add up exactly.
 * With equal installments this is the flat-rate split: the same interest every month.
 */
export function splitInterest(amounts: number[], totalInterest: number) {
  const total = sum(amounts);
  let cumAmount = 0;
  let cumInterest = 0;
  return amounts.map((amount) => {
    cumAmount += amount;
    const upTo = total === 0 ? 0 : Math.round((totalInterest * cumAmount) / total);
    const interest = upTo - cumInterest;
    cumInterest = upTo;
    return { principal: amount - interest, interest };
  });
}
