import { z } from "zod";
import { idCardChecksumOk, normalizePhone } from "./values.js";

const blankToUndefined = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const optional = <T extends z.ZodTypeAny>(schema: T) => z.preprocess(blankToUndefined, schema.optional());
const text = (max: number) => z.string().trim().min(1).max(max);

export const commitImportSchema = z.object({
  file_hash: z.string().regex(/^[0-9a-f]{64}$/),
});

export const completeContractSchema = z.object({
  id_card_number: optional(
    z
      .string()
      .transform((s) => s.replace(/[\s-]/g, ""))
      .refine((s) => /^\d{13}$/.test(s), "เลขบัตรประชาชนต้องเป็นตัวเลข 13 หลัก")
      .refine((s) => !/^\d{13}$/.test(s) || idCardChecksumOk(s), "เลขบัตรประชาชนไม่ถูกต้อง กรุณาตรวจอีกครั้ง")
  ),
  phone: optional(
    z.string().transform(normalizePhone).refine((s) => /^0\d{8,9}$/.test(s), "เบอร์โทรต้องเป็นตัวเลข 9 หรือ 10 หลัก")
  ),
  address: optional(text(1000)),
  cash_price: z.number().positive().max(9_999_999).optional(),
  motorcycle: z
    .object({
      brand: text(100).default("Yamaha"),
      model: text(255),
      color: text(50),
      year: z.number().int().transform((y) => (y >= 2400 ? y - 543 : y)).refine((y) => y >= 1970 && y <= 2100, "ปีรถไม่ถูกต้อง"),
      chassis_number: text(100),
      engine_number: text(100),
      down_payment: z.number().nonnegative().max(9_999_999),
    })
    .optional(),
});

export type CompleteContractInput = z.infer<typeof completeContractSchema>;
