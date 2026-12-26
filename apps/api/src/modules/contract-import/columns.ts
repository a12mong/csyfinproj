/**
 * Sheet and column definitions of the paper-contract import workbook.
 * The template generator and the parser both read this file, so the file the
 * shop fills in and the file the system understands can never drift apart.
 */

export type CellKind = "text" | "money" | "int" | "percent" | "date" | "installment" | "channel";

export interface ColumnDef<K extends string = string> {
  key: K;
  /** Header text in the sheet, without the "*" that marks a required column */
  header: string;
  kind: CellKind;
  width: number;
  required?: boolean;
  /** Shown by Excel when the cell is selected */
  hint: string;
  /** Band above the header row (contracts sheet only) */
  group?: string;
}

export const SHEETS = {
  guide: "วิธีกรอก",
  contracts: "สัญญา",
  payments: "การชำระ",
  overrides: "งวดไม่ปกติ",
  example: "ตัวอย่าง",
} as const;

export const CONTRACT_COLUMNS = [
  { key: "accountNo", group: "สัญญา", header: "เลขที่บัญชี", kind: "text", width: 14, required: true, hint: "เลขที่บัญชีบนกระดาษ ห้ามซ้ำกัน ระบบใช้เป็นเลขที่สัญญา" },
  { key: "contractDate", group: "สัญญา", header: "วันที่ทำสัญญา", kind: "date", width: 15, hint: "วัน/เดือน/ปี ค.ศ. เช่น 5/2/2025 (วันที่วางดาวน์) ถ้าไม่ทราบให้เว้นว่าง" },
  { key: "customerName", group: "ผู้เช่าซื้อ", header: "ชื่อผู้เช่าซื้อ", kind: "text", width: 26, required: true, hint: "ชื่อและนามสกุลตามกระดาษ" },
  { key: "idCard", group: "ผู้เช่าซื้อ", header: "เลขบัตรประชาชน", kind: "text", width: 19, hint: "13 หลัก ถ้าไม่ทราบให้เว้นว่าง แล้วมาเติมในระบบทีหลังได้" },
  { key: "phone", group: "ผู้เช่าซื้อ", header: "เบอร์โทร", kind: "text", width: 15, hint: "ถ้าไม่ทราบให้เว้นว่าง" },
  { key: "address", group: "ผู้เช่าซื้อ", header: "ที่อยู่", kind: "text", width: 34, hint: "ที่อยู่ตามกระดาษ" },
  { key: "reference1", group: "ผู้ค้ำประกัน / อ้างอิง", header: "ผู้ค้ำประกันหรืออ้างอิง 1", kind: "text", width: 28, hint: "ชื่อ เบอร์โทร และความเกี่ยวข้อง" },
  { key: "reference2", group: "ผู้ค้ำประกัน / อ้างอิง", header: "ผู้ค้ำประกันหรืออ้างอิง 2", kind: "text", width: 28, hint: "ชื่อ เบอร์โทร และความเกี่ยวข้อง" },
  { key: "brand", group: "รถ", header: "ยี่ห้อรถ", kind: "text", width: 12, hint: "เว้นว่าง = Yamaha" },
  { key: "model", group: "รถ", header: "รุ่นรถ", kind: "text", width: 16, hint: "เช่น รหัสรุ่นหรือชื่อรุ่นตามกระดาษ" },
  { key: "color", group: "รถ", header: "สีรถ", kind: "text", width: 12, hint: "สีตามกระดาษ" },
  { key: "year", group: "รถ", header: "ปีรถ", kind: "int", width: 9, hint: "ค.ศ. หรือ พ.ศ. เว้นว่าง = ใช้ปีที่ทำสัญญา" },
  { key: "chassis", group: "รถ", header: "เลขตัวถัง", kind: "text", width: 22, hint: "ถ้าไม่ทราบให้เว้นว่าง สัญญาจะเข้าระบบโดยยังไม่มีใบขาย" },
  { key: "engine", group: "รถ", header: "เลขเครื่อง", kind: "text", width: 18, hint: "ถ้าไม่ทราบให้เว้นว่าง สัญญาจะเข้าระบบโดยยังไม่มีใบขาย" },
  { key: "plate", group: "รถ", header: "เลขทะเบียน", kind: "text", width: 14, hint: "ถ้ามี" },
  { key: "hpPrice", group: "ยอดเงินตามกระดาษ", header: "ราคาเช่าซื้อ", kind: "money", width: 14, required: true, hint: "ราคาเช่าซื้อเต็มตามกระดาษ (รวมเงินดาวน์)" },
  { key: "down", group: "ยอดเงินตามกระดาษ", header: "วางดาวน์", kind: "money", width: 13, required: true, hint: "ไม่มีดาวน์ให้ใส่ 0" },
  { key: "numInstallments", group: "ยอดเงินตามกระดาษ", header: "จำนวนงวด", kind: "int", width: 11, required: true, hint: "กำหนดส่งกี่งวด เช่น 36" },
  { key: "installmentAmount", group: "ยอดเงินตามกระดาษ", header: "ค่างวดต่อเดือน", kind: "money", width: 14, required: true, hint: "ถ้าบางงวดไม่เท่ากัน ให้ใส่ยอดปกติที่นี่ แล้วกรอกงวดที่ต่างในแผ่น งวดไม่ปกติ" },
  { key: "firstDue", group: "ยอดเงินตามกระดาษ", header: "วันกำหนดงวดที่ 1", kind: "date", width: 17, required: true, hint: "วัน/เดือน/ปี ค.ศ. เช่น 5/3/2025 งวดต่อไประบบนับให้เดือนละครั้งในวันเดียวกัน" },
  { key: "cashPrice", group: "ยอดเงินตามกระดาษ", header: "ราคาเงินสด", kind: "money", width: 14, hint: "ตัวเลขราคาเงินสดที่จดไว้ท้ายกระดาษ ถ้าไม่มีให้เว้นว่าง" },
  { key: "ratePerMonth", group: "ยอดเงินตามกระดาษ", header: "ดอกเบี้ย % ต่อเดือน", kind: "percent", width: 18, hint: "ตัวเลข % ที่จดไว้ท้ายกระดาษ เช่น 1.25 ถ้าไม่มีให้เว้นว่าง" },
  { key: "paidThrough", group: "จ่ายถึงไหนแล้ว", header: "จ่ายครบแล้วถึงงวดที่", kind: "int", width: 19, hint: "ทางลัด: ใส่เลขงวดล่าสุดที่จ่ายครบ แล้วไม่ต้องกรอกงวดเหล่านั้นในแผ่น การชำระ (ระบบจะใช้วันกำหนดเป็นวันจ่ายแทน)" },
  { key: "remaining", group: "จ่ายถึงไหนแล้ว", header: "คงเหลือล่าสุดตามกระดาษ", kind: "money", width: 23, required: true, hint: "ช่องคงเหลือแถวล่าสุดที่จ่าย ระบบใช้ตรวจว่ากรอกการชำระครบ ถ้ายังไม่เคยจ่ายงวดใดเลย ให้ใส่ราคาเช่าซื้อหักดาวน์" },
  { key: "notes", group: "จ่ายถึงไหนแล้ว", header: "หมายเหตุ", kind: "text", width: 30, hint: "เรื่องอื่นที่จดไว้บนกระดาษ" },
] as const satisfies readonly ColumnDef[];

export const PAYMENT_COLUMNS = [
  { key: "accountNo", header: "เลขที่บัญชี", kind: "text", width: 14, required: true, hint: "แถวถัดไปของบัญชีเดียวกันเว้นว่างได้ ระบบใช้เลขจากแถวบน" },
  { key: "installment", header: "งวด", kind: "installment", width: 9, required: true, hint: "พิมพ์ ดาวน์ หรือเลขงวด เช่น 1" },
  { key: "paidDate", header: "วันชำระ", kind: "date", width: 15, required: true, hint: "วัน/เดือน/ปี ค.ศ. เช่น 5/3/2025" },
  { key: "amount", header: "จำนวนชำระ", kind: "money", width: 14, required: true, hint: "ยอดที่จ่ายของงวดนี้ จ่ายหลายงวดวันเดียวกันให้แยกงวดละแถว" },
  { key: "receipt", header: "เลขที่ใบเสร็จ", kind: "text", width: 16, hint: "ตามช่องใบเสร็จ" },
  { key: "payer", header: "ผู้ชำระ", kind: "text", width: 18, hint: "ตามช่องผู้ชำระ" },
  { key: "receiver", header: "ผู้รับงวด", kind: "text", width: 18, hint: "ตามช่องผู้รับงวด" },
  { key: "channel", header: "ช่องทาง", kind: "channel", width: 12, hint: "เงินสด หรือ โอน เว้นว่าง = เงินสด" },
  { key: "penciled", header: "ยอดค้างที่จดข้างแถว", kind: "money", width: 21, hint: "ตัวเลข ค้าง ... บาท ที่จดด้วยดินสอข้างแถว ถ้าขีดฆ่าแล้วไม่ต้องกรอก" },
] as const satisfies readonly ColumnDef[];

export const OVERRIDE_COLUMNS = [
  { key: "accountNo", header: "เลขที่บัญชี", kind: "text", width: 14, required: true, hint: "ต้องกรอกทุกแถว" },
  { key: "installment", header: "งวดที่", kind: "int", width: 9, required: true, hint: "งวดที่ยอดหรือวันไม่เหมือนงวดอื่น" },
  { key: "dueDate", header: "วันกำหนด", kind: "date", width: 15, hint: "ใส่เมื่อวันกำหนดไม่ตรงรอบปกติ" },
  { key: "amount", header: "จำนวน", kind: "money", width: 14, hint: "ใส่เมื่อยอดไม่เท่าค่างวดปกติ เช่น งวดสุดท้าย" },
] as const satisfies readonly ColumnDef[];

export type ContractKey = (typeof CONTRACT_COLUMNS)[number]["key"];
export type PaymentKey = (typeof PAYMENT_COLUMNS)[number]["key"];
export type OverrideKey = (typeof OVERRIDE_COLUMNS)[number]["key"];

/** Limits per file: keeps one upload to something a person can still review */
export const MAX_CONTRACTS = 1000;
export const MAX_PAYMENT_ROWS = 30000;
