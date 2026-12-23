import { Router, type IRouter } from "express";
import { z } from "zod";
import { createCustomerSchema, customerTypeSchema, updateCustomerSchema } from "./customers.schemas.js";
import {
  anonymizeCustomer,
  blurredName,
  createCustomer,
  findCustomerByLinkCode,
  getCustomerDetail,
  getLineLinkCode,
  linkCustomerLine,
  listCustomers,
  removeDocumentFiles,
  replaceDocuments,
  unlinkCustomerLine,
  updateCustomer,
} from "./customers.service.js";
import { requireAuth, requirePermission, requireRole, userCan } from "../../middleware/auth.js";
import { getSetting } from "../settings/settings.service.js";
import { httpError, parsePaging, sendError } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { uploadCustomerDocs, SECURE_UPLOAD_DIR, verifyUploadedFiles } from "../../lib/upload.js";
import sharp from "sharp";
import path from "path";
import fs from "fs";

export const customersRouter: IRouter = Router();

// GET /api/v1/customers/:id/link-status?code=XXXXXX (public, needs the link code)
customersRouter.get("/:id/link-status", async (req, res) => {
  try {
    const code = typeof req.query["code"] === "string" ? req.query["code"] : undefined;
    const customer = await findCustomerByLinkCode(req.params["id"] as string, code);
    res.json({
      name: customer.name,
      isLineLinked: customer.isLineLinked,
      linePictureUrl: customer.linePictureUrl,
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/customers/:id/link-line (public, needs the link code)
customersRouter.post("/:id/link-line", async (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : undefined);
    const lineId = str(body["lineId"])?.trim();
    if (!lineId || !/^U[0-9a-f]{32}$/i.test(lineId)) {
      res.status(400).json({ error: "LINE user ID ไม่ถูกต้อง" });
      return;
    }
    const pictureUrl = str(body["linePictureUrl"]);
    await linkCustomerLine(req.params["id"] as string, lineId, {
      code: str(body["code"]),
      idToken: str(body["idToken"]),
      // Only keep LINE's own profile image URLs
      linePictureUrl: pictureUrl && /^https:\/\/[a-z0-9.-]+\.line-scdn\.net\//i.test(pictureUrl) ? pictureUrl : undefined,
    });
    res.json({ success: true });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/customers/:id/line-link-code (requires auth)
// The short-lived code the customer sends to the LINE OA: the current one while
// it still works, a new one with { renew: true }
customersRouter.post("/:id/line-link-code", requireAuth, requirePermission("customers", "edit"), async (req, res) => {
  try {
    const result = await getLineLinkCode(req.params["id"] as string, {
      renew: (req.body as Record<string, unknown> | undefined)?.["renew"] === true,
    });
    const oaBasicId = await getSetting("line_oa_basic_id");
    res.json({
      data: {
        ...result.data,
        oa_basic_id: oaBasicId,
      },
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/customers/:id/unlink-line (requires auth)
customersRouter.post("/:id/unlink-line", requireAuth, requirePermission("customers", "edit"), async (req, res) => {
  try {
    const result = await unlinkCustomerLine(req.params["id"] as string);
    res.json({ success: true, data: result.data });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/customers
customersRouter.post("/", requireAuth, requirePermission("customers", "edit"), async (req, res) => {
  const parsed = createCustomerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await createCustomer(parsed.data);
    res.status(201).json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/customers
customersRouter.get("/", requireAuth, requirePermission("customers", "view"), async (req, res) => {
  try {
    const search = typeof req.query.search === "string" ? req.query.search : undefined;
    const types = z
      .array(customerTypeSchema)
      .safeParse(String(req.query.type ?? "").split(",").map((t) => t.trim()).filter(Boolean));
    if (!types.success) throw httpError(400, "ประเภทลูกค้าไม่ถูกต้อง");
    const { page, limit } = parsePaging(req.query, 10);

    const canViewPii = await userCan(req, "customers.view_pii");
    const result = await listCustomers({ search, types: types.data, page, limit, canViewPii });
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/customers/:id
customersRouter.get("/:id", requireAuth, requirePermission("customers", "view"), async (req, res) => {
  try {
    const result = await getCustomerDetail(req.params["id"] as string);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// ─── Identity documents (รูปบัตรประชาชน / รูปคู่บัตร) — PDPA protected ──────────

const DOC_FIELDS = {
  id_card: "idCardImagePath",
  selfie: "idCardSelfiePath",
} as const;

/** Pre-render a heavily blurred copy at upload time for non-PII viewers. */
async function createBlurredCopy(filename: string): Promise<void> {
  const src = path.join(SECURE_UPLOAD_DIR, filename);
  const dest = path.join(SECURE_UPLOAD_DIR, blurredName(filename));
  try {
    await sharp(src).resize(600).blur(18).jpeg({ quality: 60 }).toFile(dest);
  } catch (err) {
    console.error("[Customers] Unreadable document picture:", err);
    throw httpError(400, "เปิดไฟล์รูปไม่ได้ ไฟล์อาจเสีย กรุณาเลือกรูปใหม่");
  }
}

// POST /api/v1/customers/:id/documents — upload id card / selfie images
customersRouter.post(
  "/:id/documents",
  requireAuth,
  requirePermission("customers", "edit"),
  uploadCustomerDocs.fields([
    { name: "id_card_image", maxCount: 1 },
    { name: "id_card_selfie", maxCount: 1 },
  ]),
  verifyUploadedFiles,
  async (req, res) => {
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const idCard = files?.["id_card_image"]?.[0]?.filename;
    const selfie = files?.["id_card_selfie"]?.[0]?.filename;
    try {
      if (!idCard && !selfie) throw httpError(400, "กรุณาแนบรูปอย่างน้อย 1 รูป");
      if (idCard) await createBlurredCopy(idCard);
      if (selfie) await createBlurredCopy(selfie);
      await replaceDocuments(req.params["id"] as string, {
        idCardImagePath: idCard,
        idCardSelfiePath: selfie,
      });
      res.json({ success: true });
    } catch (err: unknown) {
      // Nothing points at the new files, so they would stay on disk for ever
      removeDocumentFiles([idCard, selfie]);
      sendError(res, err);
    }
  }
);

// GET /api/v1/customers/:id/documents/:type — stream image; blurred without view_pii
customersRouter.get(
  "/:id/documents/:type",
  requireAuth,
  requirePermission("customers", "view"),
  async (req, res) => {
    try {
      const type = req.params["type"] as string;
      const field = DOC_FIELDS[type as keyof typeof DOC_FIELDS];
      if (!field) {
        res.status(404).json({ error: "ไม่รู้จักประเภทเอกสาร" });
        return;
      }
      const customer = await prisma.customer.findUnique({
        where: { id: req.params["id"] as string },
        select: { idCardImagePath: true, idCardSelfiePath: true, name: true },
      });
      const filename = customer?.[field];
      if (!customer || !filename) {
        res.status(404).json({ error: "ไม่พบรูปเอกสาร" });
        return;
      }

      const canViewPii = await userCan(req, "customers.view_pii");
      const fileToServe = canViewPii ? filename : blurredName(filename);
      const filePath = path.join(SECURE_UPLOAD_DIR, path.basename(fileToServe));
      if (!fs.existsSync(filePath)) {
        res.status(404).json({ error: "ไม่พบไฟล์รูป" });
        return;
      }

      // PDPA: viewing the full (unblurred) document is itself audited
      if (canViewPii) {
        prisma.auditLog
          .create({
            data: {
              userId: req.user!.sub,
              userName: req.user!.email,
              action: "view",
              entity: "customers",
              entityId: req.params["id"] as string,
              summary: `ดูรูปเอกสารยืนยันตัวตน (${type}) ของลูกค้า "${customer.name}" แบบไม่เบลอ`,
            },
          })
          .catch(() => {});
      }

      res.setHeader("Cache-Control", "private, max-age=60");
      res.sendFile(path.resolve(filePath));
    } catch (err: unknown) {
      sendError(res, err);
    }
  }
);

// POST /api/v1/customers/:id/anonymize — PDPA right to erasure (admin only)
// Blocked while the customer has activity within the configured lock period.
customersRouter.post("/:id/anonymize", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    // A stored value below 1 (saved before the setting was validated) must not lift the lock
    const lockYears = Math.max(1, parseInt((await getSetting("customer_erasure_lock_years")) ?? "5") || 5);
    const result = await anonymizeCustomer(req.params["id"] as string, lockYears);
    res.json({ success: true, data: result.data });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PATCH /api/v1/customers/:id
customersRouter.patch("/:id", requireAuth, requirePermission("customers", "edit"), async (req, res) => {
  const parsed = updateCustomerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await updateCustomer(
      req.params["id"] as string,
      parsed.data,
      await userCan(req, "customers.view_pii")
    );
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});
