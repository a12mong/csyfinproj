import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";

// Whitelist of editable system settings and their metadata
export const SETTING_KEYS = {
  line_oa_basic_id: {
    label: "LINE OA Basic ID",
    description: "Basic ID ของ LINE Official Account (เช่น @400rbdse) ใช้สร้าง QR เชื่อมบัญชีลูกค้า",
  },
  audit_retention_days: {
    label: "อายุการเก็บ Audit Log (วัน)",
    description: "ระบบลบ audit log ที่เก่ากว่าจำนวนวันนี้อัตโนมัติ (30–3650 วัน ค่าเริ่มต้น 365 วัน)",
  },
  customer_erasure_lock_years: {
    label: "ระยะเวลาห้ามลบข้อมูลลูกค้า (ปี)",
    description: "ลบ/ปกปิดข้อมูลลูกค้าได้เฉพาะเมื่อไม่มีความเคลื่อนไหวเกินจำนวนปีนี้ (1–30 ปี ค่าเริ่มต้น 5 ปี)",
  },
  decimal_places: {
    label: "จำนวนตำแหน่งทศนิยม",
    description: "ไม่มีผลกับหน้าจอแล้ว ยอดเงินแสดงสตางค์เสมอเมื่อมีเศษสตางค์",
  },
  date_format: {
    label: "รูปแบบปีของวันที่",
    description: "buddhist = พ.ศ. (ค่าเริ่มต้น), gregorian = ค.ศ.",
  },
} as const;

export type SettingKey = keyof typeof SETTING_KEYS;

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTING_KEYS, key);
}

/** A whole number in the range, without leading zeros. Null when it is not one. */
function wholeNumber(value: string, min: number, max: number): string | null {
  if (!/^\d{1,9}$/.test(value)) return null;
  const n = Number(value);
  return n >= min && n <= max ? String(n) : null;
}

const oneOf = (...allowed: string[]) => (value: string) => (allowed.includes(value) ? value : null);

// What each setting accepts: `parse` answers the value to store, null = refused
const SETTING_RULES: Record<SettingKey, { rule: string; parse: (value: string) => string | null }> = {
  line_oa_basic_id: {
    rule: "LINE OA Basic ID ต้องขึ้นต้นด้วย @ ตามด้วยตัวอักษรอังกฤษ ตัวเลข . _ - จำนวน 3–30 ตัว หรือเว้นว่าง",
    parse: (value) => (value === "" || /^@[A-Za-z0-9._-]{3,30}$/.test(value) ? value : null),
  },
  audit_retention_days: {
    rule: "อายุการเก็บ Audit Log ต้องเป็นจำนวนเต็ม 30 ถึง 3650 วัน",
    parse: (value) => wholeNumber(value, 30, 3650),
  },
  customer_erasure_lock_years: {
    rule: "ระยะเวลาห้ามลบข้อมูลลูกค้าต้องเป็นจำนวนเต็ม 1 ถึง 30 ปี",
    parse: (value) => wholeNumber(value, 1, 30),
  },
  decimal_places: { rule: "จำนวนตำแหน่งทศนิยมต้องเป็น 0 หรือ 2", parse: oneOf("0", "2") },
  date_format: { rule: "รูปแบบปีต้องเป็น buddhist (พ.ศ.) หรือ gregorian (ค.ศ.)", parse: oneOf("buddhist", "gregorian") },
};

/**
 * Read a system setting value. Falls back to the same-named (uppercased)
 * environment variable so existing .env deployments keep working.
 */
export async function getSetting(key: SettingKey): Promise<string | null> {
  const row = await prisma.systemSetting.findUnique({ where: { key } });
  if (row && row.value.trim() !== "") return row.value;
  return process.env[key.toUpperCase()] ?? null;
}

export async function listSettings() {
  const rows = await prisma.systemSetting.findMany();
  const byKey = new Map(rows.map((r) => [r.key, r]));
  return Object.entries(SETTING_KEYS).map(([key, meta]) => ({
    key,
    label: meta.label,
    description: meta.description,
    value: byKey.get(key)?.value ?? process.env[key.toUpperCase()] ?? "",
    updatedAt: byKey.get(key)?.updatedAt ?? null,
  }));
}

export async function updateSetting(key: SettingKey, value: string) {
  const { rule, parse } = SETTING_RULES[key];
  const parsed = parse(value.trim());
  if (parsed === null) throw httpError(400, `ค่าไม่ถูกต้อง: ${rule}`);
  const row = await prisma.systemSetting.upsert({
    where: { key },
    create: { key, value: parsed },
    update: { value: parsed },
  });
  return { key: row.key, value: row.value, updatedAt: row.updatedAt };
}
