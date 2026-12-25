import { z } from "zod";
import { prisma } from "./prisma.js";

/** The shop as printed on tax invoices and contracts and named in messages to customers. */
export interface Shop {
  name: string;
  short_name: string;
  /** "สำนักงานใหญ่" or the branch number: a tax invoice must say which */
  branch: string;
  tax_id: string;
  address: string;
  phone: string;
}
export type ShopField = keyof Shop;

/**
 * Used until an admin fills in ตั้งค่า > ตั้งค่าระบบ > ข้อมูลร้าน. All of it but the
 * branch is SAMPLE DATA. The repository is public: the real details belong in
 * the settings, not here.
 */
export const DEFAULT_SHOP: Shop = {
  name: "ห้างหุ้นส่วนจำกัด ประเสริฐยนต์มหาราช (CSY)",
  short_name: "หจก. ประเสริฐยนต์มหาราช (CSY)",
  branch: "สำนักงานใหญ่",
  tax_id: "0103567890123",
  address: "123/45 ถนนมหาราช ตำบลในเมือง อำเภอเมือง จังหวัดนครศรีธรรมราช 80000",
  phone: "075-345678, 081-2345678",
};
const SAMPLE_FIELDS: ShopField[] = ["name", "short_name", "tax_id", "address", "phone"];

const FIELDS = Object.keys(DEFAULT_SHOP) as ShopField[];
const rowKey = (field: ShopField) => `shop_${field}`;

/** The 13th digit of a Thai tax or ID number is computed from the first 12. */
export function isThaiTaxId(value: string): boolean {
  if (!/^\d{13}$/.test(value)) return false;
  const sum = [...value.slice(0, 12)].reduce((total, digit, i) => total + Number(digit) * (13 - i), 0);
  return (11 - (sum % 11)) % 10 === Number(value[12]);
}

/** One line of text: it is printed inside sentences and sent in messages */
const line = (what: string, max: number) =>
  z
    .string({ required_error: `กรุณากรอก${what}`, invalid_type_error: `กรุณากรอก${what}` })
    .transform((value) => value.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, `กรุณากรอก${what}`).max(max, `${what}ยาวเกินไป (ไม่เกิน ${max} ตัวอักษร)`));

export const shopSchema = z.object({
  name: line("ชื่อร้าน", 150),
  short_name: line("ชื่อย่อ", 100),
  branch: line("สำนักงานใหญ่หรือสาขา", 50),
  tax_id: line("เลขประจำตัวผู้เสียภาษี", 30)
    .transform((value) => value.replace(/[\s-]/g, ""))
    .refine(isThaiTaxId, "เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง ต้องเป็นตัวเลข 13 หลักตามที่จดทะเบียน"),
  address: line("ที่อยู่", 300),
  phone: line("เบอร์โทรศัพท์", 100).refine(
    (value) => /^[\d\s,+()\-/]+$/.test(value) && value.replace(/\D/g, "").length >= 9,
    "เบอร์โทรศัพท์ไม่ถูกต้อง คั่นหลายเบอร์ด้วยเครื่องหมายจุลภาค"
  ),
}) satisfies z.ZodType<Shop, z.ZodTypeDef, unknown>;

export async function getShop(): Promise<Shop> {
  const rows = await prisma.systemSetting.findMany({ where: { key: { in: FIELDS.map(rowKey) } } });
  const saved = new Map(rows.map((row) => [row.key, row.value]));
  return Object.fromEntries(FIELDS.map((f) => [f, saved.get(rowKey(f)) || DEFAULT_SHOP[f]])) as unknown as Shop;
}

/** What is still made up, and must not go on a real tax invoice. */
export const sampleFields = (shop: Shop): ShopField[] => SAMPLE_FIELDS.filter((f) => shop[f] === DEFAULT_SHOP[f]);

export async function saveShop(shop: Shop): Promise<Shop> {
  await prisma.$transaction(
    FIELDS.map((f) =>
      prisma.systemSetting.upsert({
        where: { key: rowKey(f) },
        create: { key: rowKey(f), value: shop[f] },
        update: { value: shop[f] },
      })
    )
  );
  return getShop();
}
