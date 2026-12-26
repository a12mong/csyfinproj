import { z } from "zod";
import { normalizeCode } from "../grn/document-math.js";
import { isoDate, optionalText } from "../grn/delivery-notes.schemas.js";

const money = z.number().nonnegative("จำนวนเงินต้องไม่ติดลบ").max(999_999_999);
const code = (max: number) => optionalText(max).transform((v) => (v ? normalizeCode(v) : undefined));

export const savePurchaseInvoiceSchema = z.object({
  invoice_number: z.string().trim().min(1, "กรุณากรอกเลขที่ใบกำกับภาษี").max(50),
  supplier_name: z.string().trim().min(1, "กรุณากรอกผู้จำหน่าย").max(255),
  supplier_tax_id: optionalText(20),
  supplier_branch: optionalText(50),
  invoice_date: isoDate.nullish(),
  due_date: isoDate.nullish(),
  order_number: optionalText(100),
  notes: optionalText(2000),
  vat_rate: z.number().min(0).max(100),
  /** The prices below were typed including VAT; the supplier prints them before VAT */
  prices_include_vat: z.boolean().default(false),

  // Totals printed on the paper; leave out what was not typed
  document_subtotal: money.nullish(),
  document_vat: money.nullish(),
  document_total: money.nullish(),

  items: z
    .array(
      z.object({
        motorcycle_id: z.string().min(1).max(36),
        /** As printed on the invoice. May be missing in a draft. */
        price: money.nullish(),
        // What the invoice says about the bike; the label on the bike lacks the engine number
        engine_number: code(100),
        /** Its name on the invoice: used for a bike whose model nobody knew */
        model: optionalText(255),
        model_version: code(50),
        model_code: code(50),
        color: optionalText(50),
      })
    )
    .max(500),

  /** Write the costs to the bikes. Without it the invoice is kept as a draft. */
  confirm: z.boolean().default(false),
  /** Needed to confirm when the bikes don't add up to the paper */
  difference_reason: optionalText(500),
  /** `updated_at` as the user saw it; refused when it was edited since */
  expected_updated_at: z.string().datetime({ offset: true }).optional(),
});

export const listPurchaseInvoicesSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  status: z.enum(["draft", "confirmed", "cancelled"]).optional(),
  /** Invoice number, supplier, frame number or delivery note number */
  search: z.string().trim().max(100).optional(),
});

export const availableBikesSchema = z.object({
  /** Also list the bikes on this invoice, which is being edited */
  invoice_id: z.string().max(36).optional(),
});

export type SavePurchaseInvoiceInput = z.infer<typeof savePurchaseInvoiceSchema>;
export type ListPurchaseInvoicesInput = z.infer<typeof listPurchaseInvoicesSchema>;
