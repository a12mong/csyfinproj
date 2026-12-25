import fs from "fs";
import path from "path";
import multer from "multer";
import type { RequestHandler, Response } from "express";
import { prisma } from "./prisma.js";
import { httpError } from "./http-error.js";
import { SECURE_UPLOAD_DIR, UploadValidationError, secureStorage } from "./upload.js";

/**
 * Photos and PDFs of delivery notes and purchase tax invoices. They show what
 * the shop pays, so they are kept outside the public folder and only sent by
 * the endpoints that check the right to see them.
 */

const TYPES = new Set(["image/jpeg", "image/png", "application/pdf"]);

/** Multer middleware for one file in the field "file". Follow it with verifyUploadedFiles. */
export const uploadReceivingFile: RequestHandler = multer({
  storage: secureStorage,
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => {
    if (TYPES.has(file.mimetype)) cb(null, true);
    else cb(new UploadValidationError("รองรับเฉพาะไฟล์ JPG, PNG และ PDF"));
  },
}).single("file");

/** Delete an uploaded file that nothing points at. */
export async function discardFile(fileName: string): Promise<void> {
  await fs.promises.unlink(path.join(SECURE_UPLOAD_DIR, path.basename(fileName))).catch(() => undefined);
}

export function saveReceivingFile(
  file: Express.Multer.File,
  owner: { deliveryNoteId: string } | { purchaseInvoiceId: string },
  userId: string
) {
  return prisma.receivingFile.create({
    data: { ...owner, fileName: file.filename, mimeType: file.mimetype, uploadedByUserId: userId },
  });
}

export const formatFile = (f: { id: string; mimeType: string; createdAt: Date }) => ({
  id: f.id,
  mime_type: f.mimeType,
  created_at: f.createdAt,
});

/** Send a stored file that belongs to the given note or invoice. */
export async function sendReceivingFile(
  res: Response,
  fileId: string,
  owner: { deliveryNoteId: string } | { purchaseInvoiceId: string }
): Promise<void> {
  const file = await prisma.receivingFile.findFirst({ where: { id: fileId, ...owner } });
  const filePath = file && path.resolve(SECURE_UPLOAD_DIR, path.basename(file.fileName));
  if (!filePath || !fs.existsSync(filePath)) throw httpError(404, "ไม่พบไฟล์");
  res.setHeader("Content-Type", file.mimeType);
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (file.mimeType === "application/pdf") res.setHeader("Content-Disposition", "attachment; filename=document.pdf");
  res.sendFile(filePath);
}
