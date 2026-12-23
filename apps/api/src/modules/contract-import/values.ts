/** Turning what people type into Excel cells into dates, money and text. */
import { MAX_RATE } from "../contracts/installment-schedule.js";

export type Parsed<T> = { ok: true; value: T | null } | { ok: false; message: string };

const ok = <T>(value: T | null): Parsed<T> => ({ ok: true, value });
const bad = (message: string): Parsed<never> => ({ ok: false, message });

const THAI_DIGITS = "๐๑๒๓๔๕๖๗๘๙";

/** Plain text of any ExcelJS cell value (rich text, hyperlinks, formula results). */
export function cellText(value: unknown): string {
  const v = unwrap(value);
  if (v == null) return "";
  if (v instanceof Date) return formatIso(v);
  return String(v)
    .replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d)))
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\u00a0/g, " ")
    .trim();
}

/** Resolve formula / rich text / hyperlink cells to their plain value. */
export function unwrap(value: unknown): string | number | boolean | Date | null {
  if (value == null) return null;
  if (value instanceof Date || typeof value !== "object") return value as string | number | boolean | Date;
  const v = value as Record<string, unknown>;
  if ("result" in v || "formula" in v || "sharedFormula" in v) return unwrap(v["result"]);
  if (Array.isArray(v["richText"])) {
    return (v["richText"] as Array<{ text?: string }>).map((t) => t.text ?? "").join("");
  }
  if ("text" in v) return unwrap(v["text"]);
  if ("error" in v) return String(v["error"]);
  return null;
}

/** Money as whole satang, so sums and comparisons are exact. */
export function parseMoney(value: unknown): Parsed<number> {
  const raw = unwrap(value);
  if (raw instanceof Date) return bad("ต้องเป็นตัวเลข");
  const text = cellText(raw).replace(/[,\s฿]/g, "").replace(/(บาท|บ\.)$/, "").replace(/\.-$/, "");
  if (text === "") return ok<number>(null);
  if (!/^-?\d+(\.\d+)?$/.test(text)) return bad(`อ่านยอดเงิน "${cellText(raw)}" ไม่ได้`);
  const n = Number(text);
  if (n < 0) return bad("ยอดเงินติดลบไม่ได้");
  if (n >= 1e9) return bad("ยอดเงินสูงเกินไป");
  const satang = Math.round(n * 100);
  if (Math.abs(n * 100 - satang) > 1e-4) return bad("ยอดเงินมีทศนิยมได้ไม่เกิน 2 ตำแหน่ง");
  return ok(satang);
}

export function parseInteger(value: unknown): Parsed<number> {
  const raw = unwrap(value);
  if (raw instanceof Date) return bad("ต้องเป็นเลขจำนวนเต็ม");
  const text = cellText(raw).replace(/[,\s]/g, "").replace(/งวด$/, "");
  if (text === "") return ok<number>(null);
  if (!/^\d+(\.0+)?$/.test(text)) return bad(`"${cellText(raw)}" ต้องเป็นเลขจำนวนเต็ม`);
  return ok(Number(text));
}

export function parsePercent(value: unknown): Parsed<number> {
  const raw = unwrap(value);
  if (raw instanceof Date) return bad("ต้องเป็นตัวเลขเปอร์เซ็นต์");
  const text = cellText(raw).replace(/[\s%]/g, "");
  if (text === "") return ok<number>(null);
  if (!/^\d+(\.\d+)?$/.test(text)) return bad(`อ่านเปอร์เซ็นต์ "${cellText(raw)}" ไม่ได้`);
  const n = Number(text);
  if (n > MAX_RATE.flat_monthly) {
    return bad(`ดอกเบี้ยต่อเดือนเกิน ${MAX_RATE.flat_monthly}% ตรวจว่าใส่เป็นต่อเดือน ไม่ใช่ต่อปี`);
  }
  return ok(n);
}

const THAI_MONTHS: Record<string, number> = {
  "มค": 1, "มกราคม": 1, "กพ": 2, "กุมภาพันธ์": 2, "มีค": 3, "มีนาคม": 3, "เมย": 4, "เมษายน": 4,
  "พค": 5, "พฤษภาคม": 5, "มิย": 6, "มิถุนายน": 6, "กค": 7, "กรกฎาคม": 7, "สค": 8, "สิงหาคม": 8,
  "กย": 9, "กันยายน": 9, "ตค": 10, "ตุลาคม": 10, "พย": 11, "พฤศจิกายน": 11, "ธค": 12, "ธันวาคม": 12,
};

const MIN_YEAR = 1990;
const MAX_YEAR = 2060;

/**
 * Year as typed → ค.ศ. Four digits: 2400 and up is พ.ศ. Two digits: the paper
 * cards mix "68" (พ.ศ. 2568) with printed ค.ศ. years, and only one reading of a
 * two-digit year lands near the present: 40-99 is พ.ศ. 25xx, 00-39 is ค.ศ. 20xx.
 */
export function toCommonEraYear(y: number, digits: number): number {
  if (digits <= 2) return y >= 40 ? 2500 + y - 543 : 2000 + y;
  return y >= 2400 ? y - 543 : y;
}

/** Date-only value (UTC midnight). Day comes first, as on the paper. */
export function parseDate(value: unknown): Parsed<Date> {
  let raw = unwrap(value);
  if (raw == null || raw === "") return ok<Date>(null);

  // A date pasted into a text cell arrives as Excel's day count (45721 = 5 Mar 2025)
  if (/^\d{5,6}$/.test(String(raw))) raw = new Date(Date.UTC(1899, 11, 30) + Number(raw) * 86_400_000);

  if (raw instanceof Date) {
    if (isNaN(raw.getTime())) return bad("อ่านวันที่ไม่ได้");
    let y = raw.getUTCFullYear();
    // Excel turns a typed "5/3/68" into 1968 and "5/3/2568" into the year 2568
    if (y >= 2400) y -= 543;
    else if (y >= 1940 && y < MIN_YEAR) y = 2500 + (y - 1900) - 543;
    return build(y, raw.getUTCMonth() + 1, raw.getUTCDate(), formatIso(raw));
  }

  const text = cellText(raw);
  let m = /^(\d{1,2})[/\-. ](\d{1,2})[/\-. ](\d{2}|\d{4})$/.exec(text);
  if (m) return build(toCommonEraYear(Number(m[3]), m[3]!.length), Number(m[2]), Number(m[1]), text);

  m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (m) return build(toCommonEraYear(Number(m[1]), 4), Number(m[2]), Number(m[3]), text);

  m = /^(\d{1,2})\s*([ก-๙.]+)\s*(?:พ\.?ศ\.?\s*)?(\d{2}|\d{4})$/.exec(text);
  if (m) {
    const month = THAI_MONTHS[m[2]!.replace(/\./g, "")];
    if (month) return build(toCommonEraYear(Number(m[3]), m[3]!.length), month, Number(m[1]), text);
  }
  return bad(`อ่านวันที่ "${text}" ไม่ได้ ให้พิมพ์แบบ 5/3/2568`);
}

function build(y: number, m: number, d: number, shown: string): Parsed<Date> {
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return bad(`ไม่มีวันที่ "${shown}" ในปฏิทิน`);
  }
  if (y < MIN_YEAR || y > MAX_YEAR) return bad(`ปีของวันที่ "${shown}" ไม่น่าถูกต้อง`);
  return ok(date);
}

export function formatIso(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** 5/3/2568 — how dates are written back to people in messages and notes. */
export function formatThaiDate(d: Date): string {
  return `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear() + 543}`;
}

export function formatSatang(satang: number): string {
  return (satang / 100).toLocaleString("en-US", { minimumFractionDigits: satang % 100 ? 2 : 0, maximumFractionDigits: 2 });
}

/** Last digit of a Thai ID card number is a checksum of the first twelve. */
export function idCardChecksumOk(id: string): boolean {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(id[i]) * (13 - i);
  return (11 - (sum % 11)) % 10 === Number(id[12]);
}

/** Digits only; restores the leading 0 Excel drops from a phone typed as a number. */
export function normalizePhone(text: string): string {
  const digits = text.replace(/[\s\-().]/g, "").replace(/^\+66/, "0");
  return /^[1-9]\d{8}$/.test(digits) ? `0${digits}` : digits;
}

/** For comparing names: no title, no spaces. */
export function nameKey(name: string): string {
  return name
    .replace(/^(นางสาว|น\.ส\.|นส\.|นาย|นาง|คุณ|ด\.ช\.|ด\.ญ\.|ว่าที่ร\.ต\.)\s*/u, "")
    .replace(/[\s.]/g, "")
    .toLowerCase();
}
