import { z } from "zod";
import { businessDate, todayInBangkok } from "../../lib/dates.js";
import { bahtAmount, positiveBaht, shortText } from "../../lib/form.js";

/** YYYY-MM, up to the month under way: its first day */
const month = z
  .string({ required_error: "กรุณาเลือกเดือน" })
  .regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "เดือนไม่ถูกต้อง")
  .transform((value) => new Date(`${value}-01T00:00:00.000Z`))
  .refine((day) => day <= todayInBangkok(), "เลือกเดือนล่วงหน้าไม่ได้");

const COMPANY = "กรุณาเลือกบริษัทไฟแนนซ์";
const fields = {
  customer_id: z.string({ required_error: COMPANY }).uuid(COMPANY),
  month,
  /** As it stands on the tax invoice and the receipt */
  description: z
    .string({ required_error: "กรุณาใส่ข้อความในใบกำกับ" })
    .transform((v) => v.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(3, "กรุณาใส่ข้อความในใบกำกับ").max(255, "ข้อความยาวเกิน 255 ตัวอักษร")),
  /** Before VAT, and the VAT as on the company's document */
  amount: positiveBaht,
  vat_amount: bahtAmount,
  notes: shortText(500),
  /** The user has seen that this company already has one for the same month, and this is another */
  same_month_ok: z.boolean().default(false),
};
const vatFits = (d: { amount: number; vat_amount: number }) => d.vat_amount <= d.amount;
const VAT_WRONG = { message: "ยอด VAT ไม่ถูกต้อง", path: ["vat_amount"] };

export const updateFeeSchema = z.object(fields).refine(vatFits, VAT_WRONG);
export type FeeInput = z.infer<typeof updateFeeSchema>;
/** Sales whose commission is in this sum. None is fine: the company may pay for a month in which none waits */
const sale_ids = z
  .array(z.string().uuid("รายการขายไม่ถูกต้อง"))
  .max(500, "เลือกรถได้ไม่เกิน 500 คัน")
  .transform((ids) => [...new Set(ids)]);
export const createFeeSchema = z
  .object({ ...fields, sale_ids: sale_ids.default([]), issue_invoice: z.boolean().default(false) })
  .refine(vatFits, VAT_WRONG);
export type CreateFeeInput = z.infer<typeof createFeeSchema>;

export const feeSalesSchema = z.object({ sale_ids });

export const feeMoneySchema = z
  .object({
    received_on: businessDate({ maxFutureDays: 0, maxPastDays: 365 }),
    /** What reached the account */
    amount: positiveBaht,
    /** Kept back by the finance company. Not part of `amount` */
    withheld_tax: bahtAmount.default(0),
    notes: shortText(500),
  })
  .refine((d) => d.withheld_tax < d.amount, {
    message: "ภาษีหัก ณ ที่จ่ายต้องน้อยกว่ายอดที่เข้าบัญชี",
    path: ["withheld_tax"],
  });

export const cancelFeeSchema = z.object({
  reason: shortText(500)
    .refine((v) => (v ?? "").length >= 3, "กรุณาระบุเหตุผลที่ยกเลิก (อย่างน้อย 3 ตัวอักษร)")
    .transform((v) => v!),
});

export const FEE_STATES = ["open", "uninvoiced", "paid", "all"] as const;
export const listFeesSchema = z.object({
  state: z.enum(FEE_STATES).default("all"),
  q: z.string().trim().max(100).optional(),
  customer_id: z.string().uuid().optional(),
  month: month.optional(),
});
export type ListFeesInput = z.infer<typeof listFeesSchema>;
