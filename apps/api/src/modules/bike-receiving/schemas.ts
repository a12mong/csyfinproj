import { z } from "zod";
import { cardSchema } from "../bike-cards/index.js";
import { normalizeCode } from "../../lib/document-math.js";
import { isoDate, optionalText } from "../grn/index.js";

/** Text that may be cleared: "" and null both store nothing. Left out = unchanged. */
const clearable = (max: number) =>
  z
    .string()
    .trim()
    .max(max, "ข้อความยาวเกินกำหนด")
    .nullable()
    .transform((v) => v || null);
const clearableCode = (max: number) => clearable(max).transform((v) => (v ? normalizeCode(v) : null));

const expectedCount = z.number().int().positive().max(500).nullable();
const stamp = z.string().datetime({ offset: true });

export const createBikeNoteSchema = z.object({
  supplier_name: z.string().trim().min(1, "กรุณากรอกผู้จำหน่าย").max(255),
  received_date: isoDate,
  supplier_doc_number: optionalText(50),
  expected_count: expectedCount.optional(),
});

export const updateBikeNoteSchema = z
  .object({
    supplier_name: z.string().trim().min(1, "กรุณากรอกผู้จำหน่าย").max(255),
    received_date: isoDate,
    supplier_doc_number: clearable(50),
    /** Number of bikes the paper says are on the truck */
    expected_count: expectedCount,
    notes: clearable(2000),
  })
  .partial();

/** What can be written about one bike */
const bikeFields = {
  engine_number: clearableCode(100),
  model: clearable(255),
  /** SKU: the "Version" column of the supplier's invoice */
  model_version: clearableCode(50),
  model_code: clearableCode(50),
  color: clearable(50),
  year: z.number().int().min(1900).max(2100).nullable(),
  condition_note: clearable(500),
};

const chassis = z
  .string()
  .trim()
  .min(5, "เลขตัวถังสั้นเกินไป")
  .max(100)
  .transform(normalizeCode);

export const addBikeSchema = z.object({ chassis_number: chassis, ...z.object(bikeFields).partial().shape });

export const updateBikesSchema = z.object({
  bikes: z
    .array(z.object({ id: z.string().max(36), chassis_number: chassis.optional(), ...z.object(bikeFields).partial().shape }))
    .min(1)
    .max(500),
});

export const scanSchema = z.object({
  /** What the barcode says */
  code: z.string().trim().min(1).max(300),
  method: z.enum(["camera", "scanner", "manual"]),
  /** After the answer `choose`: the row of the note that this bike is */
  bike_id: z.string().max(36).optional(),
  /** After the answer `choose`: its frame number, for a bike that is not on the list */
  chassis_number: chassis.optional(),
});

export const receiveSchema = z.object({ received: z.boolean() });
export const missingSchema = z.object({ missing: z.boolean() });

export const submitSchema = z.object({
  /** Needed when bikes on the paper were not found */
  accept_missing: z.boolean().optional(),
  /**
   * Scanned bikes whose number was not found on the paper, but which are on it:
   * as the row `paper_id`, read wrongly from the photo, or (null) not read at all
   */
  on_paper: z
    .array(z.object({ id: z.string().max(36), paper_id: z.string().max(36).nullable() }))
    .max(500)
    .optional(),
  /** Scanned bikes that are not on the paper. Each one whose number is not found there is in this list or the one above */
  not_on_paper: z.array(z.string().max(36)).max(500).optional(),
  expected_updated_at: stamp.optional(),
});

export const returnSchema = z.object({ reason: z.string().trim().min(1, "กรุณาบอกเหตุผล").max(500) });

export const approveSchema = z.object({
  /** Last corrections, saved together with the approval */
  bikes: z
    .array(updateBikesSchema.shape.bikes.element.extend({ brand: z.string().trim().min(1, "กรุณาใส่ยี่ห้อ").max(100).optional() }))
    .max(500)
    .optional(),
  /** Item cards to make from codes on this note that have none. Needs inventory.edit_card */
  cards: z.array(cardSchema).max(100).optional(),
  /** `updated_at` as the manager saw it; refused when the note changed since */
  expected_updated_at: stamp,
});

export type CreateBikeNoteInput = z.infer<typeof createBikeNoteSchema>;
export type UpdateBikeNoteInput = z.infer<typeof updateBikeNoteSchema>;
export type AddBikeInput = z.infer<typeof addBikeSchema>;
export type BikeUpdate = z.infer<typeof updateBikesSchema>["bikes"][number];
export type ScanInput = z.infer<typeof scanSchema>;
export type SubmitInput = z.infer<typeof submitSchema>;
export type ApproveInput = z.infer<typeof approveSchema>;
