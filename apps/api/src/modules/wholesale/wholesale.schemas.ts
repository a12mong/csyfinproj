import { z } from "zod";
import { bahtAmount, counterChannel, positiveBaht, shortText } from "../../lib/form.js";

export const creditDays = z
  .number({ invalid_type_error: "จำนวนวันเครดิตไม่ถูกต้อง", required_error: "กรุณาระบุจำนวนวันเครดิต" })
  .int("จำนวนวันเครดิตต้องเป็นจำนวนเต็ม")
  .min(0, "จำนวนวันเครดิตต้องไม่ติดลบ")
  .max(365, "จำนวนวันเครดิตต้องไม่เกิน 365 วัน");

export const depositUses = z
  .array(z.object({ id: z.string().uuid(), amount: positiveBaht.optional() }))
  .max(20)
  .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, "เลือกมัดจำซ้ำ")
  .default([]);

export const cancelReason = shortText(500).refine(
  (v) => (v ?? "").length >= 3,
  "กรุณาระบุเหตุผลการยกเลิก 3-500 ตัวอักษร"
);

export const createBillSchema = z.object({
  customer_id: z.string().uuid("กรุณาเลือกร้านที่ซื้อ"),
  motorcycles: z
    .array(z.object({ id: z.string().uuid(), price: positiveBaht }))
    .min(1, "กรุณาเลือกรถอย่างน้อย 1 คัน")
    .max(50, "บิลหนึ่งใบมีรถได้ไม่เกิน 50 คัน")
    .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, "มีรถซ้ำกันในบิล"),
  /** Left out = as set in the settings */
  credit_days: creditDays.optional(),
  deposits: depositUses,
  /** Part of the price the buyer pays on the spot; a transfer needs its slip */
  paid_now: bahtAmount.default(0),
  payment_channel: counterChannel.default("cash"),
  issue_receipt: z.boolean().default(false),
  notes: shortText(1000),
});

export const updateBillSchema = z.object({
  credit_days: creditDays.optional(),
  /** Empty clears the note */
  notes: z.string().trim().max(1000, "หมายเหตุยาวเกิน 1,000 ตัวอักษร").optional(),
});

export const cancelBillSchema = z.object({
  /** Left out = the whole bill */
  sale_ids: z.array(z.string().uuid()).min(1, "กรุณาเลือกรถที่จะยกเลิก").optional(),
  reason: cancelReason,
});

export const listBillsSchema = z.object({
  state: z.enum(["open", "overdue", "paid", "cancelled", "all"]).default("open"),
  customer_id: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
});

export type CreateBillInput = z.infer<typeof createBillSchema> & { slip_image?: string };
export type UpdateBillInput = z.infer<typeof updateBillSchema>;
export type CancelBillInput = z.infer<typeof cancelBillSchema>;
export type ListBillsInput = z.infer<typeof listBillsSchema>;
