import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { bahtAmount, positiveBaht, shortText } from "../../lib/form.js";

const MIN_REASON = "กรุณาระบุเหตุผล (อย่างน้อย 3 ตัวอักษร)";
const reason = shortText(500)
  .refine((v) => (v ?? "").length >= 3, MIN_REASON)
  .transform((v) => v!);

export const adjustSchema = z
  .object({
    category_id: z.string({ required_error: "กรุณาเลือกหมวด" }).uuid("กรุณาเลือกหมวด"),
    reason,
    /** New amount before VAT. Not on a wholesale invoice, which has `lines` */
    amount: bahtAmount.optional(),
    vat_amount: bahtAmount,
    /** Wholesale: the new price including VAT of every motorcycle on the invoice */
    lines: z.array(z.object({ sale_id: z.string().uuid(), total: positiveBaht })).min(1).max(50).optional(),
    /** The amounts that were on the screen: someone else may have changed them since */
    seen: z.object({ amount: bahtAmount, vat_amount: bahtAmount }),
  })
  .refine((d) => (d.amount === undefined) !== (d.lines === undefined), "กรุณากรอกยอดใหม่");
export type AdjustInput = z.infer<typeof adjustSchema>;

export const reverseSchema = z.object({ reason });

const day = businessDate({ minYear: 1990, maxFutureDays: 31 }).transform((iso) => new Date(`${iso}T00:00:00.000Z`));
/** A month, or a day */
const days = { from: day, to: day };
const inOrder = ({ from, to }: { from: Date; to: Date }) => from <= to && to.getTime() - from.getTime() <= 31 * 86_400_000;
const WRONG_DAYS = "ดูได้ครั้งละไม่เกินหนึ่งเดือน และวันเริ่มต้องไม่หลังวันสิ้นสุด";

export const INVOICE_STATES = ["all", "adjusted", "differs"] as const;
export const listSchema = z
  .object({ ...days, q: z.string().trim().max(100).optional(), state: z.enum(INVOICE_STATES).default("all") })
  .refine(inOrder, WRONG_DAYS);
export type ListInput = z.infer<typeof listSchema>;

export const adjustmentListSchema = z
  .object({ ...days, q: z.string().trim().max(100).optional(), category_id: z.string().uuid().optional() })
  .refine(inOrder, WRONG_DAYS);
export type AdjustmentListInput = z.infer<typeof adjustmentListSchema>;

export const categorySchema = z.object({
  name: z
    .string({ required_error: "กรุณาตั้งชื่อหมวด" })
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, "กรุณาตั้งชื่อหมวด").max(100, "ชื่อหมวดยาวเกินไป (ไม่เกิน 100 ตัวอักษร)")),
  active: z.boolean().default(true),
  /** Picked beforehand on the form. There is always one, so it can only be handed on */
  is_default: z.boolean().default(false),
});
export type CategoryInput = z.infer<typeof categorySchema>;
