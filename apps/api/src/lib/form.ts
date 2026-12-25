import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import path from "path";
import { z } from "zod";
import { uploadSlip, verifyUploadedFiles } from "./upload.js";

// Forms that can carry a transfer slip. Without a slip they arrive as plain JSON,
// with one as multipart: the same JSON in the field `data`, the file in `slip_image`.

function readSlip(req: Request, res: Response, next: NextFunction): void {
  uploadSlip.single("slip_image")(req, res, (err: unknown) => {
    if (err) {
      const tooLarge = err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE";
      const error = tooLarge
        ? "ไฟล์สลิปใหญ่เกิน 5 MB"
        : err instanceof multer.MulterError
          ? "อัปโหลดสลิปไม่สำเร็จ"
          : "ไฟล์สลิปต้องเป็น JPG, PNG หรือ PDF";
      res.status(400).json({ error });
      return;
    }
    next();
  });
}

function readData(req: Request, res: Response, next: NextFunction): void {
  const data: unknown = (req.body as { data?: unknown } | undefined)?.data;
  if (req.is("multipart/form-data") && typeof data === "string") {
    try {
      req.body = JSON.parse(data);
    } catch {
      res.status(400).json({ error: "ข้อมูลที่ส่งมาไม่ถูกต้อง" });
      return;
    }
  }
  next();
}

export const formWithSlip = [readSlip, verifyUploadedFiles, readData];

export const slipUrl = (req: Request): string | undefined =>
  req.file ? `/uploads/${path.basename(req.file.path)}` : undefined;

const INVALID_AMOUNT = "จำนวนเงินไม่ถูกต้อง";

/** Baht with at most 2 decimals, from 0 up */
export const bahtAmount = z
  .number({ required_error: INVALID_AMOUNT, invalid_type_error: INVALID_AMOUNT })
  .nonnegative(INVALID_AMOUNT)
  .max(9_999_999.99, INVALID_AMOUNT)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, { message: INVALID_AMOUNT });

export const positiveBaht = bahtAmount.refine((v) => v > 0, { message: "กรุณาระบุจำนวนเงินมากกว่า 0" });

export const shortText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `ข้อความยาวเกิน ${max} ตัวอักษร`)
    .transform((v) => v || undefined)
    .optional();

/** How money is handed over at the counter */
export const counterChannel = z.enum(["cash", "bank_transfer"]);

export const NEEDS_SLIP = "รับชำระแบบโอนธนาคารต้องแนบรูปสลิป";

/** Answers a refused form with its first message in Thai. */
export function invalid(res: Response, error: z.ZodError): void {
  const thai = error.issues.find((i) => /[ก-๙]/.test(i.message));
  res.status(400).json({ error: thai?.message ?? "Validation failed", details: error.flatten() });
}
