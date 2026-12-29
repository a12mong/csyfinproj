import { randomUUID } from "crypto";
import fs from "fs";
import path from "path";
import multer from "multer";
import sharp from "sharp";
import type { Prisma } from "@prisma/client";
import type { RequestHandler, Response } from "express";
import { prisma } from "./prisma.js";
import { httpError } from "./http-error.js";
import { SECURE_UPLOAD_DIR, UploadValidationError, secureStorage } from "./upload.js";

/**
 * Photos and PDFs of delivery notes and purchase tax invoices, and pictures of
 * received bikes and their labels. They show what the shop pays and which bikes it
 * has, so they are kept outside the public folder and only sent by the endpoints
 * that check the right to see them.
 */

const TYPES = new Set(["image/jpeg", "image/png", "application/pdf"]);

const oneFile = (types: Set<string>, refusal: string): RequestHandler =>
  multer({
    storage: secureStorage,
    limits: { fileSize: 15 * 1024 * 1024, files: 1 },
    fileFilter: (_req, file, cb) => {
      if (types.has(file.mimetype)) cb(null, true);
      else cb(new UploadValidationError(refusal));
    },
  }).single("file");

/** Multer middleware for one file in the field "file". Follow it with verifyUploadedFiles. */
export const uploadReceivingFile: RequestHandler = oneFile(TYPES, "รองรับเฉพาะไฟล์ JPG, PNG และ PDF");
export const uploadPicture: RequestHandler = oneFile(new Set(["image/jpeg", "image/png"]), "รองรับเฉพาะไฟล์ JPG และ PNG");

/**
 * Replace an uploaded picture by a small upright JPEG: a few hundred KB however
 * large the original is, and without what a phone writes into a photo, such as
 * where it was taken.
 */
export async function shrinkPicture(file: Express.Multer.File): Promise<void> {
  const fileName = `${path.parse(file.filename).name}-s.jpg`;
  try {
    await sharp(file.path, { failOn: "truncated" })
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: 75 })
      .toFile(path.join(SECURE_UPLOAD_DIR, fileName));
  } catch {
    await discardFile(fileName);
    throw httpError(400, "เปิดรูปนี้ไม่ได้ กรุณาถ่ายใหม่");
  }
  await discardFile(file.filename);
  Object.assign(file, { filename: fileName, mimetype: "image/jpeg", path: path.join(SECURE_UPLOAD_DIR, fileName) });
}

/** Delete an uploaded file that nothing points at. */
export async function discardFile(fileName: string): Promise<void> {
  await fs.promises.unlink(path.join(SECURE_UPLOAD_DIR, path.basename(fileName))).catch(() => undefined);
}

export function saveReceivingFile(
  file: Express.Multer.File,
  owner: { deliveryNoteId: string; deliveryNoteBikeId?: string } | { purchaseInvoiceId: string },
  userId: string
) {
  return prisma.receivingFile.create({
    data: { ...owner, fileName: file.filename, mimeType: file.mimetype, uploadedByUserId: userId },
  });
}

/** Keep a picture that was made from an uploaded page, for the same note. */
export async function saveMadePicture(
  picture: Buffer,
  page: { id: string; deliveryNoteId: string | null },
  unread: Prisma.InputJsonValue | null,
  userId: string
) {
  const fileName = `${randomUUID()}-t.jpg`;
  await fs.promises.writeFile(path.join(SECURE_UPLOAD_DIR, fileName), picture);
  try {
    return await prisma.receivingFile.create({
      data: { deliveryNoteId: page.deliveryNoteId, madeFromId: page.id, unread: unread ?? undefined, fileName, mimeType: "image/jpeg", uploadedByUserId: userId },
    });
  } catch (err) {
    await discardFile(fileName);
    throw err;
  }
}

/** Keep with a page the bikes on it that were left off the note's list. */
export async function keepElsewhere(tx: Prisma.TransactionClient, pageId: string, bikes: Prisma.InputJsonValue): Promise<void> {
  await tx.receivingFile.update({ where: { id: pageId }, data: { elsewhere: bikes } });
}

/**
 * Forget the pictures of a bike, or one of them. Delete the files whose
 * names it returns with discardFile once the transaction is through.
 */
export async function forgetLabelPhotos(
  tx: Prisma.TransactionClient,
  photos: { deliveryNoteId: string; deliveryNoteBikeId: string; id?: string }
): Promise<string[]> {
  const found = await tx.receivingFile.findMany({ where: photos, select: { fileName: true } });
  await tx.receivingFile.deleteMany({ where: photos });
  return found.map((f) => f.fileName);
}

/** Two rows of a note turned out to be one bike: its pictures go to the row that stays. */
export async function moveLabelPhotos(tx: Prisma.TransactionClient, fromBikeId: string, toBikeId: string): Promise<void> {
  await tx.receivingFile.updateMany({ where: { deliveryNoteBikeId: fromBikeId }, data: { deliveryNoteBikeId: toBikeId } });
}

export const formatFile = (f: { id: string; mimeType: string; createdAt: Date }) => ({
  id: f.id,
  mime_type: f.mimeType,
  created_at: f.createdAt,
});

/** Send a stored file that belongs to the given note, invoice or bike. */
export async function sendReceivingFile(
  res: Response,
  fileId: string,
  owner: Pick<Prisma.ReceivingFileWhereInput, "deliveryNoteId" | "purchaseInvoiceId" | "deliveryNoteBike">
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
