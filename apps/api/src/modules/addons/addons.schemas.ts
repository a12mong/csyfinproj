import { z } from "zod";
import { checkCostVat } from "../../lib/cost-vat.js";
import { normalizeCode } from "../../lib/document-math.js";

const name = z.string().trim().min(1, "กรุณากรอกชื่อ").max(255, "ชื่อยาวเกินกำหนด");
const price = z.number().nonnegative("ราคาต้องไม่ติดลบ");

/** Empty text and null both mean "none"; left out means "no change". */
const description = z
  .string()
  .nullish()
  .transform((v) => (v === undefined ? undefined : v?.trim() || null));
const sku = z
  .string()
  .max(100, "รหัสสินค้ายาวเกินกำหนด")
  .nullish()
  .transform((v) => (v === undefined ? undefined : (v && normalizeCode(v)) || null));

const MAX_STOCK = 1_000_000;
const stockQty = z
  .number()
  .int("จำนวนต้องเป็นจำนวนเต็ม")
  .nonnegative("จำนวนต้องไม่ติดลบ")
  .max(MAX_STOCK, "จำนวนมากเกินกำหนด");

export const createAddonSchema = z
  .object({
    name,
    description,
    price,
    /** Before VAT */
    cost_price: z.number().nonnegative().optional(),
    /** VAT paid on top of cost_price; leave out when unknown */
    cost_vat: z.number().nonnegative().nullish(),
    stock_qty: stockQty.optional(),
    type: z.enum(["part", "accessory", "service"]).optional(),
    sku,
  })
  .superRefine(checkCostVat);

export const updateAddonSchema = z
  .object({
    name: name.optional(),
    description,
    price: price.optional(),
    cost_price: z.number().nonnegative().optional(),
    cost_vat: z.number().nonnegative().nullish(),
    /** Pieces to add or take away, whatever is in stock at that moment */
    stock_delta: z
      .number()
      .int("จำนวนต้องเป็นจำนวนเต็ม")
      .min(-MAX_STOCK)
      .max(MAX_STOCK)
      .refine((n) => n !== 0, "จำนวนที่ปรับต้องไม่เป็น 0")
      .optional(),
    /** A counted figure. Only accepted while stock is still what the user saw. */
    stock_qty: stockQty.optional(),
    expected_stock_qty: z.number().int().optional(),
    type: z.enum(["part", "accessory", "service"]).optional(),
    sku,
    active: z.boolean().optional(),
  })
  .superRefine(checkCostVat)
  .superRefine((input, ctx) => {
    const refuse = (message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["stock_qty"], message });
    if (input.stock_qty === undefined) return;
    if (input.stock_delta !== undefined) refuse("ปรับสต็อกได้ทีละวิธี");
    else if (input.expected_stock_qty === undefined) refuse("กรุณาโหลดหน้าใหม่แล้วปรับสต็อกอีกครั้ง");
  });

export type CreateAddonInput = z.infer<typeof createAddonSchema>;
export type UpdateAddonInput = z.infer<typeof updateAddonSchema>;
