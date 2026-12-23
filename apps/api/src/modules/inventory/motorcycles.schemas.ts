import { z } from "zod";
import { checkCostVat } from "../../lib/cost-vat.js";
import { normalizeCode } from "../grn/document-math.js";

const requiredText = (message: string, max = 255) =>
  z.string().trim().min(1, message).max(max, "ข้อความยาวเกินกำหนด");

/** Frame and engine numbers are stored the way receiving stores them, so one bike is never two. */
const code = (message: string) => requiredText(message, 100).transform(normalizeCode);

const fields = {
  brand: requiredText("กรุณากรอกยี่ห้อ", 100),
  model: requiredText("กรุณากรอกรุ่น"),
  year: z.number().int().min(1900, "กรุณากรอกปี ค.ศ. ที่ถูกต้อง").max(2100, "กรุณากรอกปี ค.ศ. ที่ถูกต้อง"),
  chassis_number: code("กรุณากรอกเลขตัวถัง"),
  engine_number: code("กรุณากรอกเลขเครื่องยนต์"),
  color: requiredText("กรุณากรอกสี", 50),
  /** Before VAT */
  cost_price: z.number().nonnegative("ราคาทุนต้องไม่ติดลบ"),
  /** VAT paid on top of cost_price; leave out when unknown */
  cost_vat: z.number().nonnegative("ยอด VAT ต้องไม่ติดลบ").nullish(),
  selling_price: z.number().positive("ราคาขายต้องมากกว่า 0"),
};

export const createMotorcycleSchema = z
  .object({
    ...fields,
    brand: fields.brand.default("Yamaha"),
    // Required by the router from users who may see costs
    cost_price: fields.cost_price.optional(),
  })
  .superRefine(checkCostVat);

export const updateMotorcycleSchema = z
  .object({ ...fields, status: z.enum(["in_stock", "reserved", "sold"]) })
  .partial()
  .superRefine(checkCostVat);

export const listMotorcyclesSchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
  status: z.enum(["in_stock", "reserved", "sold"]).optional(),
  search: z.string().trim().max(100).optional(),
  sort_by: z.enum(["createdAt", "model", "sellingPrice"]).optional(),
  sort_order: z.enum(["asc", "desc"]).optional(),
});

export type CreateMotorcycleInput = z.infer<typeof createMotorcycleSchema>;
export type UpdateMotorcycleInput = z.infer<typeof updateMotorcycleSchema>;
export type ListMotorcyclesInput = z.infer<typeof listMotorcyclesSchema>;
