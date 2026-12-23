import ExcelJS from "exceljs";
import {
  CONTRACT_COLUMNS,
  MAX_CONTRACTS,
  MAX_PAYMENT_ROWS,
  OVERRIDE_COLUMNS,
  PAYMENT_COLUMNS,
  SHEETS,
  type ColumnDef,
  type ContractKey,
  type OverrideKey,
  type PaymentKey,
} from "./columns.js";
import { cellText } from "./values.js";

export interface RawRow<K extends string> {
  row: number;
  cells: Partial<Record<K, unknown>>;
}

export interface ParsedWorkbook {
  contracts: RawRow<ContractKey>[];
  payments: RawRow<PaymentKey>[];
  overrides: RawRow<OverrideKey>[];
}

function fail(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

const headerKey = (s: string) => s.replace(/[\s*]/g, "");

/**
 * Read one sheet by its header texts, so moved or extra columns do no harm.
 * Rows where every known column is empty are skipped.
 */
function readSheet<K extends string>(
  wb: ExcelJS.Workbook,
  sheetName: string,
  columns: readonly ColumnDef<K>[],
  options: { optional?: boolean; maxRows: number }
): RawRow<K>[] {
  const ws = wb.worksheets.find((s) => s.name.trim() === sheetName);
  if (!ws) {
    if (options.optional) return [];
    fail(`ไม่พบแผ่นงาน "${sheetName}" ในไฟล์ กรุณาใช้ไฟล์ที่ดาวน์โหลดจากหน้านี้`);
  }

  let headerRow = 0;
  const colByKey = new Map<K, number>();
  for (let r = 1; r <= Math.min(10, ws.rowCount) && !headerRow; r++) {
    const texts = new Map<string, number>();
    ws.getRow(r).eachCell((cell, c) => {
      const key = headerKey(cellText(cell.value));
      if (!texts.has(key)) texts.set(key, c);
    });
    if (!texts.has(headerKey(columns[0]!.header))) continue;
    headerRow = r;
    for (const c of columns) {
      const at = texts.get(headerKey(c.header));
      if (at) colByKey.set(c.key, at);
    }
  }
  if (!headerRow) fail(`แผ่นงาน "${sheetName}" ไม่มีหัวตาราง "${columns[0]!.header}"`);
  const missing = columns.filter((c) => c.required && !colByKey.has(c.key)).map((c) => c.header);
  if (missing.length > 0) fail(`แผ่นงาน "${sheetName}" ขาดคอลัมน์: ${missing.join(", ")}`);

  const rows: RawRow<K>[] = [];
  ws.eachRow({ includeEmpty: false }, (row, r) => {
    if (r <= headerRow) return;
    const cells: Partial<Record<K, unknown>> = {};
    let filled = false;
    for (const [key, c] of colByKey) {
      const value = row.getCell(c).value;
      if (cellText(value) === "") continue;
      cells[key] = value;
      filled = true;
    }
    if (filled) rows.push({ row: r, cells });
  });
  if (rows.length > options.maxRows) {
    fail(`แผ่นงาน "${sheetName}" มี ${rows.length} แถว นำเข้าได้ครั้งละไม่เกิน ${options.maxRows} แถว กรุณาแบ่งไฟล์`);
  }
  return rows;
}

export async function parseWorkbook(buffer: Buffer): Promise<ParsedWorkbook> {
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(buffer as unknown as ArrayBuffer);
  } catch {
    fail("เปิดไฟล์นี้ไม่ได้ ต้องเป็นไฟล์ Excel นามสกุล .xlsx ที่ไม่ได้ตั้งรหัสผ่าน");
  }
  const contracts = readSheet(wb, SHEETS.contracts, CONTRACT_COLUMNS as readonly ColumnDef<ContractKey>[], { maxRows: MAX_CONTRACTS });
  if (contracts.length === 0) fail(`แผ่นงาน "${SHEETS.contracts}" ยังไม่มีข้อมูล`);
  return {
    contracts,
    payments: readSheet(wb, SHEETS.payments, PAYMENT_COLUMNS as readonly ColumnDef<PaymentKey>[], { optional: true, maxRows: MAX_PAYMENT_ROWS }),
    overrides: readSheet(wb, SHEETS.overrides, OVERRIDE_COLUMNS as readonly ColumnDef<OverrideKey>[], { optional: true, maxRows: MAX_PAYMENT_ROWS }),
  };
}
