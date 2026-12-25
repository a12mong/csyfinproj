import multer from "multer";
import fs from "fs";
import type { Request, Response, NextFunction } from "express";

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? "./uploads";

// Ensure upload directory exists at startup
if (!fs.existsSync(UPLOAD_DIR)) {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

/**
 * The stored extension is ALWAYS derived from this map (never from the
 * client-supplied originalname), so a file can never be stored as .html/.svg.
 */
const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "application/pdf": ".pdf",
};

const ALLOWED_MIME_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "application/pdf",
]);

/** Error thrown by fileFilter — carries a 4xx status for the error handler. */
export class UploadValidationError extends Error {
  statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = "UploadValidationError";
  }
}

function safeFilename(mimetype: string): string {
  const ext = EXTENSION_BY_MIME[mimetype] ?? ".bin";
  return `${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    cb(null, safeFilename(file.mimetype));
  },
});

export const uploadSlip = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_MIME_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new UploadValidationError("รองรับเฉพาะไฟล์ JPG, PNG และ PDF"));
    }
  },
});

// ─── Customer identity documents (PDPA-protected) ─────────────────────────────
// Stored OUTSIDE the public /uploads static root so originals are never
// reachable without going through the permission-checked endpoint.

export const SECURE_UPLOAD_DIR = process.env.SECURE_UPLOAD_DIR ?? "./secure-uploads";

if (!fs.existsSync(SECURE_UPLOAD_DIR)) {
  fs.mkdirSync(SECURE_UPLOAD_DIR, { recursive: true });
}

const IMAGE_MIME_TYPES = new Set(["image/jpeg", "image/png"]);

/** Files that only permission-checked endpoints send */
export const secureStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, SECURE_UPLOAD_DIR);
  },
  filename: (_req, file, cb) => {
    cb(null, safeFilename(file.mimetype));
  },
});

export const uploadCustomerDocs = multer({
  storage: secureStorage,
  limits: { fileSize: 8 * 1024 * 1024 }, // 8MB
  fileFilter: (_req, file, cb) => {
    if (IMAGE_MIME_TYPES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new UploadValidationError("รองรับเฉพาะไฟล์ JPG และ PNG"));
    }
  },
});

// ─── Content verification (magic bytes) ───────────────────────────────────────
// The MIME type above is only the client's claim. After multer has written the
// file we check that its first bytes really match that type.

const MAGIC_BY_MIME: Record<string, number[]> = {
  "image/jpeg": [0xff, 0xd8, 0xff],
  "image/png": [0x89, 0x50, 0x4e, 0x47],
  "application/pdf": [0x25, 0x50, 0x44, 0x46], // %PDF
};

/** True when the file at `filePath` starts with the magic bytes of `mimetype`. */
export async function fileMatchesMimeType(filePath: string, mimetype: string): Promise<boolean> {
  const magic = MAGIC_BY_MIME[mimetype];
  if (!magic) return false;
  const handle = await fs.promises.open(filePath, "r");
  try {
    const buf = Buffer.alloc(magic.length);
    const { bytesRead } = await handle.read(buf, 0, magic.length, 0);
    if (bytesRead < magic.length) return false;
    return magic.every((byte, i) => buf[i] === byte);
  } finally {
    await handle.close();
  }
}

/** Collect every file multer stored for this request (single, array or fields). */
function collectUploadedFiles(req: Request): Express.Multer.File[] {
  const files: Express.Multer.File[] = [];
  if (req.file) files.push(req.file);
  if (Array.isArray(req.files)) {
    files.push(...req.files);
  } else if (req.files && typeof req.files === "object") {
    for (const list of Object.values(req.files)) files.push(...list);
  }
  return files;
}

async function removeQuietly(filePath: string): Promise<void> {
  try {
    await fs.promises.unlink(filePath);
  } catch {
    /* already gone */
  }
}

/**
 * Express middleware — place it directly AFTER a multer middleware
 * (uploadSlip / uploadCustomerDocs). If any stored file's content does not
 * match its declared type, every file of the request is deleted and the
 * request is rejected with 400.
 */
export function verifyUploadedFiles(req: Request, res: Response, next: NextFunction): void {
  const files = collectUploadedFiles(req);
  if (files.length === 0) {
    next();
    return;
  }

  Promise.all(files.map((f) => fileMatchesMimeType(f.path, f.mimetype).catch(() => false)))
    .then(async (results) => {
      if (results.every(Boolean)) {
        next();
        return;
      }
      await Promise.all(files.map((f) => removeQuietly(f.path)));
      res.status(400).json({ error: "ไฟล์เสียหายหรือไม่ใช่ JPG, PNG หรือ PDF" });
    })
    .catch(next);
}
