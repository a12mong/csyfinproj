import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { bahtAmount, counterChannel, positiveBaht } from "../../lib/form.js";
import { depositUses } from "../wholesale/wholesale.schemas.js";

// Largest value a DECIMAL(12,2) column holds
const MAX_MONEY = 9_999_999_999.99;
const money = (label: string) =>
  z
    .number({ invalid_type_error: `${label}ไม่ถูกต้อง`, required_error: `กรุณาระบุ${label}` })
    .nonnegative(`${label}ต้องไม่ติดลบ`)
    .max(MAX_MONEY, `${label}มากเกินกำหนด`)
    .transform((n) => Math.round(n * 100) / 100);

export const createSaleSchema = z
  .object({
    customer_id: z.string().uuid().optional(), // backward compat alias for invoice_customer_id
    invoice_customer_id: z.string().uuid().optional(),
    buyer_customer_id: z.string().uuid().optional(),
    motorcycle_id: z.string().uuid(),
    total_price: money("ราคาขาย").refine((n) => n > 0, "ราคาขายต้องมากกว่า 0"),
    discount_amount: money("ส่วนลด").optional().default(0),
    // Not used for cash: the customer pays the whole net price
    down_payment: money("เงินดาวน์").optional(),
    payment_method: z.enum(["cash", "installment", "finance_company"]),
    finance_company_name: z.string().trim().min(1).max(255).optional(),
    finance_reference_number: z.string().max(100).optional(),
    financial_institution_id: z.string().uuid().optional(),
    addon_ids: z.array(z.string().uuid()).optional(),
    addons: z
      .array(
        z.object({
          id: z.string().uuid(),
          billing_option: z.enum(["pay_separately", "included_in_finance", "free_gift"]),
        })
      )
      .optional(),
    commission_amount: money("ค่าคอมมิชชัน").optional(),
    /** The finance company will pay a commission, but nobody knows yet how much */
    commission_awaited: z.boolean().default(false),
    notes: z.string().optional(),
    /** How the customer pays today's money; a transfer needs its slip */
    payment_channel: counterChannel.default("cash"),
    /** Deposits of the buyer that pay part of the price, or of the down payment */
    deposits: depositUses,
    /** Money left with the shop for the transfer of the registration book, on top of the price */
    transfer_fee: positiveBaht.optional(),
    /** The money was handed over: write the customer's receipt right away */
    issue_receipt: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (!data.invoice_customer_id && !data.customer_id) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "กรุณาเลือกผู้รับใบกำกับ",
        path: ["invoice_customer_id"],
      });
    }
    if (data.payment_method === "finance_company" && !data.finance_company_name) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "กรุณาระบุชื่อบริษัทไฟแนนซ์",
        path: ["finance_company_name"],
      });
    }
    if (data.commission_awaited && data.commission_amount) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "ใส่ยอดค่าคอมแล้ว จึงไม่ใช่รอทราบยอด",
        path: ["commission_awaited"],
      });
    }
    if (data.payment_method !== "cash" && data.down_payment === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "กรุณาระบุเงินดาวน์",
        path: ["down_payment"],
      });
    }
  });

export const updateSaleSchema = z.object({
  status: z.enum(["active", "completed", "defaulted", "cancelled"]).optional(),
  /** Empty clears the note */
  notes: z.string().nullable().optional(),
  /** Required when status is "cancelled" */
  cancel_reason: z.string().optional(),
});

export const listSalesSchema = z.object({
  status: z.enum(["active", "completed", "defaulted", "cancelled"]).optional(),
  payment_method: z.enum(["cash", "installment", "finance_company", "wholesale"]).optional(),
  /** Sales whose finance company has not sent all of its money yet */
  waiting_finance: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  customer_id: z.string().optional(),
  /** Customer name or phone, chassis or engine number */
  q: z.string().trim().max(100).optional(),
});

/** Money of the finance company that reached the shop's account, together or apart */
export const financeMoneySchema = z
  .object({
    received_on: businessDate({ maxFutureDays: 0, maxPastDays: 365 }),
    payout: bahtAmount.default(0),
    commission: bahtAmount.default(0),
    /** Kept back from the commission by the finance company. Not part of `commission` */
    withheld_tax: bahtAmount.default(0),
  })
  .refine((d) => d.payout > 0 || d.commission > 0, { message: "กรุณาระบุยอดเงินที่ได้รับ", path: ["payout"] })
  .refine((d) => d.withheld_tax === 0 || d.withheld_tax < d.commission, {
    message: "ภาษีหัก ณ ที่จ่ายต้องน้อยกว่าค่าคอมมิชชันที่เข้าบัญชี",
    path: ["withheld_tax"],
  });

/** What is known of a commission that has not come in */
export const commissionStateSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("awaited") }),
  z.object({ state: z.literal("known"), amount: positiveBaht }),
  z.object({ state: z.literal("none") }),
]);

/** One transfer with the commissions of several sales */
export const commissionTransferSchema = z
  .object({
    received_on: businessDate({ maxFutureDays: 0, maxPastDays: 365 }),
    /** What reached the account */
    received_total: positiveBaht,
    /** Kept back by the finance company from all of them together */
    withheld_tax: bahtAmount.default(0),
    /** `commission` includes VAT and the tax withheld */
    sales: z
      .array(z.object({ id: z.string().uuid(), commission: positiveBaht }))
      .min(1, "กรุณาใส่ค่าคอมอย่างน้อย 1 คัน")
      .max(100, "บันทึกได้ครั้งละไม่เกิน 100 คัน"),
  })
  .refine((d) => new Set(d.sales.map((s) => s.id)).size === d.sales.length, { message: "มีรถคันเดียวกันซ้ำ", path: ["sales"] })
  .refine((d) => d.withheld_tax < d.received_total, {
    message: "ภาษีหัก ณ ที่จ่ายต้องน้อยกว่ายอดที่เข้าบัญชี",
    path: ["withheld_tax"],
  });

export type CreateSaleInput = z.infer<typeof createSaleSchema> & { slip_image?: string };
export type FinanceMoneyInput = z.infer<typeof financeMoneySchema> & { slip_image?: string };
export type CommissionStateInput = z.infer<typeof commissionStateSchema>;
export type CommissionTransferInput = z.infer<typeof commissionTransferSchema> & { slip_image?: string };
export type UpdateSaleInput = z.infer<typeof updateSaleSchema>;
export type ListSalesInput = z.infer<typeof listSalesSchema>;
