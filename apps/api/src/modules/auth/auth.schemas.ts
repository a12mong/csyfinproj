import { z } from "zod";

// Login accepts a username or an email in either field; username is the
// primary form, email is kept for backward compatibility with older clients
export const loginSchema = z
  .object({
    username: z.string().min(1).optional(),
    email: z.string().min(1).optional(),
    password: z.string().min(1),
  })
  .refine((data) => data.username || data.email, {
    message: "username or email is required",
    path: ["username"],
  });

/** What was typed as the user: a username or an email, in either field */
export function loginIdentifier(body: unknown): string {
  const { username, email } = (body ?? {}) as { username?: unknown; email?: unknown };
  const typed = username || email;
  return typeof typed === "string" ? typed.trim() : "";
}

export const usernameSchema = z
  .string()
  .min(3, "ต้องมีอย่างน้อย 3 ตัวอักษร")
  .max(100, "ยาวเกิน 100 ตัวอักษร")
  .regex(/^[a-zA-Z0-9._-]+$/, "ใช้ได้เฉพาะ a-z 0-9 . _ -");

export const nameSchema = z.string().trim().min(1, "กรุณากรอกชื่อ").max(255, "ยาวเกิน 255 ตัวอักษร");
export const emailSchema = z.string().email("รูปแบบอีเมลไม่ถูกต้อง").max(255, "ยาวเกิน 255 ตัวอักษร");

/** A password being set. Signing in accepts whatever was set before these rules. */
export const newPasswordSchema = z
  .string({ required_error: "กรุณากรอก" })
  .min(8, "ต้องมีอย่างน้อย 8 ตัวอักษร")
  .refine((value) => value.trim() !== "", "ต้องไม่เป็นช่องว่างทั้งหมด");

export const changePasswordSchema = z.object({
  current_password: z.string({ required_error: "กรุณากรอก" }).min(1, "กรุณากรอก"),
  new_password: newPasswordSchema,
});

/** What is wrong with a password form, as one sentence */
export function passwordFormError(error: z.ZodError): string {
  const { path, message } = error.issues[0]!;
  return `${path[0] === "current_password" ? "รหัสผ่านปัจจุบัน" : "รหัสผ่านใหม่"}: ${message}`;
}

export const registerSchema = z.object({
  username: usernameSchema.optional(),
  email: emailSchema,
  password: newPasswordSchema,
  name: nameSchema,
  role: z.enum(["admin", "staff", "viewer"]).default("staff"),
});

export type LoginInput = z.infer<typeof loginSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
