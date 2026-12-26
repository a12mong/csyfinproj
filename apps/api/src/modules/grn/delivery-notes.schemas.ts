import { z } from "zod";
import { gregorianDate } from "../../lib/document-math.js";

export const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "วันที่ไม่ถูกต้อง")
  .transform(gregorianDate)
  .refine((d) => {
    const parsed = new Date(d);
    return !isNaN(parsed.getTime()) && parsed.toISOString().startsWith(d);
  }, "วันที่ไม่ถูกต้อง");

export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || undefined);

const deliveryNoteItemSchema = z
  .object({
    item_type: z.enum(["motorcycle", "part", "accessory"]),
    description: z.string().trim().min(1).max(500),
    quantity: z.number().int().positive().max(100_000),
    // Price per unit as typed: before VAT, or including it when the note says
    // prices_include_vat. unit_cost is not needed when list_price is given: it is
    // then calculated from list_price and discount_percent as the supplier does.
    unit_cost: z.number().nonnegative().optional(),
    list_price: z.number().positive().optional(),
    discount_percent: z.number().min(0).max(100).optional(),
    selling_price: z.number().positive().optional(),
    // Parts
    part_number: optionalText(100),
    /** Put the quantity on this existing stock item instead of matching by part number */
    addon_id: optionalText(36),
    // Motorcycles: one chassis and one engine number per unit
    chassis_numbers: z.array(z.string().trim().min(1).max(100)).optional(),
    engine_numbers: z.array(z.string().trim().min(1).max(100)).optional(),
    model_version: optionalText(50),
    model_code: optionalText(50),
    color: optionalText(50),
    year: z.number().int().min(1900).max(2100).optional(),
  })
  .superRefine((item, ctx) => {
    if (item.list_price === undefined && !item.unit_cost) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["unit_cost"],
        message: "กรุณากรอกราคาของทุกรายการ",
      });
    }
  });

export const createDeliveryNoteSchema = z.object({
  /** Our own running number. Generated (GRN-YYYYMMDD-001) when left out. */
  note_number: optionalText(50),
  supplier_name: z.string().trim().min(1).max(255),
  received_date: isoDate,
  notes: z.string().optional(),

  // Header of the supplier's document
  document_type: z.enum(["motorcycle", "parts"]).optional(),
  supplier_doc_number: optionalText(50),
  document_date: isoDate.nullish(),
  due_date: isoDate.nullish(),
  payment_terms: optionalText(50),
  supplier_tax_id: optionalText(20),
  supplier_branch: optionalText(50),
  supplier_account_code: optionalText(50),
  order_number: optionalText(100),
  order_date: isoDate.nullish(),
  picking_slip_number: optionalText(50),
  carrier: optionalText(255),
  vat_rate: z.number().min(0).max(100).optional(),

  /** The item prices include VAT */
  prices_include_vat: z.boolean().optional(),

  // Totals printed on the paper: before VAT, VAT, including VAT. They are stored
  // as given, so VAT the supplier rounded differently stays as on the paper.
  document_subtotal: z.number().nonnegative().nullish(),
  document_vat: z.number().nonnegative().nullish(),
  document_total: z.number().positive().nullish(),
  /** Needed when the goods on the paper add up to something else than the items */
  accept_total_mismatch: z.boolean().optional(),

  /** Goods were checked on arrival: verify the note and add to stock right away */
  verify_now: z.boolean().optional(),

  items: z.array(deliveryNoteItemSchema).min(1).max(500),
});

/** Correcting a note: the same contents, checked against what the user opened */
export const replaceDeliveryNoteSchema = createDeliveryNoteSchema.extend({
  /** `updated_at` of the note as the user saw it; refused when it was edited since */
  expected_updated_at: z.string().datetime({ offset: true }).optional(),
});

export const listDeliveryNotesSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  status: z.enum(["pending", "verified", "cancelled"]).optional(),
  /** Only notes with motorcycles, or only the others */
  goods: z.enum(["motorcycle", "parts"]).optional(),
  /** Pending notes only: bikes still being scanned, or waiting for a manager */
  stage: z.enum(["receiving", "submitted"]).optional(),
  supplier: z.string().optional(),
  /** Supplier, note number, supplier document number, part number or chassis number */
  search: z.string().trim().max(100).optional(),
  date_from: isoDate.optional(),
  date_to: isoDate.optional(),
});

export const updateDeliveryNoteSchema = z.object({
  status: z.enum(["verified", "cancelled"]),
  /** `updated_at` of the note as the user saw it; refused when it was edited since */
  expected_updated_at: z.string().datetime({ offset: true }).optional(),
  notes: z.string().optional(),
});

const codeList = z
  .string()
  .optional()
  .transform((v) =>
    (v ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 200)
  );

export const lookupSchema = z.object({
  part_numbers: codeList,
  part_names: z
    .union([z.string(), z.array(z.string())])
    .optional()
    .transform((v) => (v === undefined ? [] : [v].flat()).filter(Boolean).slice(0, 200)),
  model_versions: codeList,
});

export const readTextSchema = z.object({
  text: z.string().min(1).max(200_000),
});

export type CreateDeliveryNoteInput = z.infer<typeof createDeliveryNoteSchema>;
export type ReplaceDeliveryNoteInput = z.infer<typeof replaceDeliveryNoteSchema>;
export type DeliveryNoteItemInput = CreateDeliveryNoteInput["items"][number];
export type ListDeliveryNotesInput = z.infer<typeof listDeliveryNotesSchema>;
export type UpdateDeliveryNoteInput = z.infer<typeof updateDeliveryNoteSchema>;
