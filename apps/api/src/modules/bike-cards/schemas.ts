import { z } from "zod";
import { normalizeCode } from "../../lib/document-math.js";

const text = (message: string, max: number) => z.string().trim().min(1, message).max(max, "ข้อความยาวเกินกำหนด");

export const cardSchema = z.object({
  /** SKU: the "Version" column of the supplier's invoice */
  model_version: z
    .string()
    .trim()
    .max(50, "ข้อความยาวเกินกำหนด")
    .transform(normalizeCode)
    .pipe(z.string().min(1, "กรุณากรอกแบบ (SKU)")),
  brand: text("กรุณากรอกยี่ห้อ", 100).default("Yamaha"),
  model: text("กรุณากรอกรุ่น", 255),
});

export type CardInput = z.infer<typeof cardSchema>;
