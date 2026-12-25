import { z } from "zod";

export const customerTypeSchema = z.enum(["personal", "individual", "finance"]);

const required = (what: string, max: number) =>
  z
    .string({ required_error: `กรุณากรอก${what}`, invalid_type_error: `กรุณากรอก${what}` })
    .trim()
    .min(1, `กรุณากรอก${what}`)
    .max(max, `${what}ยาวเกินไป (ไม่เกิน ${max} ตัวอักษร)`);
/** Can be left empty; on update an empty value clears the field */
const optional = (what: string, max: number) =>
  z.string().trim().max(max, `${what}ยาวเกินไป (ไม่เกิน ${max} ตัวอักษร)`).optional();

const fields = {
  name: required("ชื่อ", 255),
  phone: required("เบอร์โทรศัพท์", 20),
  id_card_number: z
    .string({ required_error: "กรุณากรอกเลขบัตรประชาชน" })
    .trim()
    .regex(/^\d{13}$/, "เลขบัตรประชาชนต้องเป็นตัวเลข 13 หลัก"),
  email: z.union([z.literal(""), z.string().trim().max(255, "อีเมลยาวเกินไป").email("รูปแบบอีเมลไม่ถูกต้อง")]).optional(),
  // A handle for staff to look at. Messages only go to an account the customer linked
  line_id: optional("LINE ID", 100),
  address: optional("ที่อยู่", 2000),
  type: customerTypeSchema.optional(),
  // Of a company: printed on the sales VAT report
  tax_branch: optional("สำนักงานใหญ่หรือสาขา", 50),
  consent_accepted: z.boolean().optional(),
};

export const createCustomerSchema = z.object(fields);

export const updateCustomerSchema = z.object({
  ...fields,
  name: fields.name.optional(),
  phone: fields.phone.optional(),
  id_card_number: fields.id_card_number.optional(),
});

export type CreateCustomerInput = z.infer<typeof createCustomerSchema>;
export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
