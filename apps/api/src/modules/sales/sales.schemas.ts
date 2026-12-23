import { z } from "zod";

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
    notes: z.string().optional(),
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
  payment_method: z.enum(["cash", "installment", "finance_company"]).optional(),
  customer_id: z.string().optional(),
  /** Customer name or phone, chassis or engine number */
  q: z.string().trim().max(100).optional(),
});

export type CreateSaleInput = z.infer<typeof createSaleSchema>;
export type UpdateSaleInput = z.infer<typeof updateSaleSchema>;
export type ListSalesInput = z.infer<typeof listSalesSchema>;
