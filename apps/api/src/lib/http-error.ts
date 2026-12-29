import type { Response } from "express";

/** An error whose message is meant for the user, with the HTTP status to answer. */
export function httpError(status: number, message: string): Error & { statusCode: number } {
  return Object.assign(new Error(message), { statusCode: status });
}

// ─── Database errors ──────────────────────────────────────────────────────────

const INTERNAL_ERROR = "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่";
const INVALID_DATA = "ข้อมูลไม่ถูกต้องหรือยาว/มากเกินกำหนด";

// Unique constraint name (or column) → what the user calls it
const UNIQUE_LABELS: Array<[RegExp, string]> = [
  [/chassis_?number/i, "เลขตัวถัง"],
  [/engine_?number/i, "เลขเครื่องยนต์"],
  [/sku/i, "รหัสสินค้า"],
  [/bike_cards/i, "item card ของรหัสนี้"],
  [/users_email|^email$/i, "อีเมล"],
  [/username/i, "ชื่อผู้ใช้"],
  [/roles_name/i, "ชื่อบทบาท"],
  [/id_?card_?number/i, "เลขบัตรประชาชน"],
  [/contract_?number/i, "เลขที่สัญญา"],
  [/active_?motorcycle/i, "รถคันนี้อยู่ในใบกำกับภาษีซื้ออื่นแล้ว"],
  [/active_?payment/i, "รายการนี้ออกใบเสร็จไปแล้ว"],
  [/bill_?number/i, "เลขที่บิลขายส่ง"],
  [/deposit_?number/i, "เลขที่เงินฝาก"],
  [/receipt_?number/i, "เลขที่ใบเสร็จ"],
  [/adjustment_?number/i, "เลขที่รายการปรับยอด"],
  [/invoice_?number/i, "เลขที่ใบกำกับภาษี"],
  [/note_?number/i, "เลขที่ใบรับสินค้า"],
];

interface SafeError {
  status: number;
  message: string;
}

function duplicate(constraint: string): SafeError {
  const label = UNIQUE_LABELS.find(([pattern]) => pattern.test(constraint))?.[1];
  return { status: 409, message: label ? `ข้อมูลซ้ำ: ${label}` : "ข้อมูลซ้ำ" };
}

// Prisma code → answer. P2010 (raw query) only when the database reports a deadlock.
const CONFLICT: SafeError = { status: 409, message: "มีผู้อื่นทำรายการเดียวกันอยู่ กรุณาลองใหม่อีกครั้ง" };
const KNOWN_CODES: Record<string, SafeError> = {
  P2003: { status: 409, message: "ข้อมูลนี้ถูกอ้างถึงอยู่ หรืออ้างถึงข้อมูลที่ไม่มีแล้ว" },
  P2025: { status: 404, message: "ไม่พบข้อมูล" },
  P2028: { status: 503, message: "ระบบกำลังทำงานหนัก กรุณาลองใหม่" },
  P2034: CONFLICT,
};
const DEADLOCK = /Code: `1213`|deadlock/i;

const INVALID_DATA_CODES = new Set(["P2000", "P2006", "P2007", "P2020", "P2033"]);

function fromDatabaseError(err: unknown): SafeError | null {
  const e = (err ?? {}) as { code?: unknown; name?: unknown; message?: unknown; meta?: { target?: unknown } };
  if (e.code === "P2002") return duplicate([e.meta?.target].flat().join(","));
  if (e.name === "PrismaClientValidationError") return { status: 400, message: INVALID_DATA };
  if (typeof e.code !== "string") return null;
  if (INVALID_DATA_CODES.has(e.code)) return { status: 400, message: INVALID_DATA };
  if (e.code === "P2010" && DEADLOCK.test(String(e.message))) return CONFLICT;
  return Object.hasOwn(KNOWN_CODES, e.code) ? KNOWN_CODES[e.code]! : null;
}

/**
 * The same table for a message that was already turned into text. Null when the
 * text does not come from the database layer.
 */
export function fromDatabaseText(text: string): SafeError | null {
  if (!/prisma|Invalid `|constraint|column/i.test(text)) return null;
  const unique = /Unique constraint failed on the (?:constraint|fields?):\s*\(?([^)\n]*)/i.exec(text);
  if (unique) return duplicate(unique[1]!.replace(/[`\s]/g, ""));
  if (/too long for the column|out of range for the type|Argument `|Unknown argument|Invalid value for argument/i.test(text)) {
    return { status: 400, message: INVALID_DATA };
  }
  return { status: 500, message: INTERNAL_ERROR };
}

/** Answer a caught error. Text from the database or a bug never reaches the user. */
export function sendError(res: Response, err: unknown): void {
  const e = (err ?? {}) as { statusCode?: unknown; message?: unknown };
  if (typeof e.statusCode === "number") {
    res.status(e.statusCode).json({ error: typeof e.message === "string" && e.message ? e.message : INTERNAL_ERROR });
    return;
  }
  const known = fromDatabaseError(err);
  if (!known) {
    console.error("[API] Unhandled error:", err);
  } else {
    // Code only: the message can hold what the user typed. Duplicates are everyday answers.
    const { code, name, meta } = err as { code?: string; name?: string; meta?: { modelName?: string } };
    if (code !== "P2002") console.warn(`[API] Database error ${code ?? name} (${meta?.modelName ?? "-"}) -> ${known.status}`);
  }
  res.status(known?.status ?? 500).json({ error: known?.message ?? INTERNAL_ERROR });
}

// ─── Paging ───────────────────────────────────────────────────────────────────

export interface Paging {
  page: number;
  limit: number;
  skip: number;
}

const MAX_LIMIT = 100;

/** page / limit of a list request. Left out = first page of `defaultLimit` rows. */
export function parsePaging(query: { page?: unknown; limit?: unknown }, defaultLimit = 20): Paging {
  const read = (value: unknown, fallback: number, max: number) => {
    if (value === undefined || value === "") return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > max) throw httpError(400, "หน้าหรือจำนวนต่อหน้าไม่ถูกต้อง");
    return n;
  };
  const page = read(query.page, 1, 1_000_000);
  const limit = read(query.limit, defaultLimit, MAX_LIMIT);
  return { page, limit, skip: (page - 1) * limit };
}
