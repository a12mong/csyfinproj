import { z } from "zod";
import { businessDate } from "../../lib/dates.js";

export const paymentChannelEnum = z.enum(["cash", "bank_transfer", "line"]);

/** What can be received on the sale itself, outside the installments */
export const SALE_PAYMENT_PURPOSES = [
  "down_payment",
  "finance_payout",
  "commission",
  "addon",
  "motorcycle",
] as const;

const INVALID_AMOUNT = "จำนวนเงินไม่ถูกต้อง";

/** Baht with at most 2 decimals. Multipart fields come in as text, so coerce. */
const money = z.coerce
  .number({ invalid_type_error: INVALID_AMOUNT })
  .nonnegative(INVALID_AMOUNT)
  .max(9_999_999.99, INVALID_AMOUNT)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, { message: INVALID_AMOUNT });

// Multipart/form-data body. The money goes to one of: a contract (installment_id
// or contract_id), one item of a sale (sale_id + purpose), a wholesale bill, a deposit
export const createPaymentBodySchema = z
  .object({
    installment_id: z.string().uuid().optional(),
    contract_id: z.string().uuid().optional(),
    sale_id: z.string().uuid().optional(),
    // All or part of what is owed on a wholesale bill
    wholesale_bill_id: z.string().uuid().optional(),
    // More money for a deposit the shop holds
    deposit_id: z.string().uuid().optional(),
    purpose: z.enum(SALE_PAYMENT_PURPOSES).optional(),
    addon_id: z.string().uuid().optional(),
    // Goes to the installments, oldest first. 0 only when just a late fee is being paid
    amount: money,
    // Goes to the late fees that have built up by payment_date, oldest first
    late_fee_amount: money.default(0),
    payment_date: businessDate({ maxFutureDays: 0, maxPastDays: 365 }),
    payment_channel: paymentChannelEnum.default("cash"),
    notes: z.string().trim().max(1000, "หมายเหตุยาวเกิน 1,000 ตัวอักษร").optional(),
  })
  .refine((d) => d.installment_id || d.contract_id || d.sale_id || d.wholesale_bill_id || d.deposit_id, {
    message: "กรุณาเลือกงวด สัญญา หรือรายการขายที่รับชำระ",
    path: ["installment_id"],
  })
  .refine((d) => d.amount > 0 || d.late_fee_amount > 0, {
    message: "กรุณาระบุจำนวนเงินมากกว่า 0",
    path: ["amount"],
  })
  .refine((d) => d.late_fee_amount === 0 || d.installment_id || d.contract_id, {
    message: "ค่าปรับรับได้เฉพาะรายการของสัญญา",
    path: ["late_fee_amount"],
  });

export const verifyPaymentSchema = z.object({
  verified: z.boolean(),
  // Reason, when rejecting
  notes: z.string().trim().max(500, "เหตุผลยาวเกิน 500 ตัวอักษร").optional(),
  // Required when approving a slip that was saved without an amount (LINE slips)
  amount: money.refine((v) => v > 0, { message: INVALID_AMOUNT }).optional(),
  // Money from a finance company: the day it reached the bank. Left out = today
  payment_date: businessDate({ maxFutureDays: 0, maxPastDays: 365 }).optional(),
});

const flag = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();

const listFilters = z.object({
  installment_id: z.string().uuid().optional(),
  contract_id: z.string().uuid().optional(),
  contract_number: z.string().optional(),
  sale_id: z.string().uuid().optional(),
  payment_channel: z.enum([...paymentChannelEnum.options, "deposit"]).optional(),
  // false = waiting for approval, so without the rejected ones
  verified: flag,
  rejected: flag,
  /** Day of payment */
  date: businessDate({ maxFutureDays: 3660 }).optional(),
  /** Day the payment was rejected or approved. An approval has no time of its own: see paymentsWhere */
  decided_on: businessDate({ maxFutureDays: 3660 }).optional(),
  /** Part of the customer's name or phone, the number of the contract, wholesale bill, deposit or promotion fee, or the frame number */
  q: z.string().trim().max(100).optional(),
  // Checked by parsePaging
  page: z.unknown(),
  limit: z.unknown(),
});

const isDecided = (q: z.infer<typeof listFilters>) => !q.decided_on || !!q.verified || !!q.rejected;
const NOT_DECIDED = {
  message: "decided_on ใช้ได้กับรายการที่อนุมัติหรือปฏิเสธแล้วเท่านั้น",
  path: ["decided_on"],
};

export const listPaymentsQuerySchema = listFilters.refine(isDecided, NOT_DECIDED);

export const listBillsQuerySchema = listFilters
  .extend({ kind: z.enum(["sale", "contract", "wholesale", "deposit", "promotion"]).optional() })
  .refine(isDecided, NOT_DECIDED);

export type CreatePaymentInput = Omit<z.infer<typeof createPaymentBodySchema>, "late_fee_amount"> & {
  late_fee_amount?: number;
  slip_image?: string;
};
export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;
export type ListBillsQuery = z.infer<typeof listBillsQuerySchema>;
