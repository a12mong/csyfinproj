import { Router, type IRouter, type Request } from "express";
import multer from "multer";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { httpError, sendError } from "../../lib/http-error.js";
import { discardFile, saveReceivingFile, sendReceivingFile, uploadReceivingFile } from "../../lib/receiving-files.js";
import { verifyUploadedFiles } from "../../lib/upload.js";
import { prisma } from "../../lib/prisma.js";
import { availableBikesSchema, listPurchaseInvoicesSchema, savePurchaseInvoiceSchema } from "./schemas.js";
import {
  availableBikes,
  cancelPurchaseInvoice,
  getPurchaseInvoice,
  listPurchaseInvoices,
  readPurchaseInvoice,
  savePurchaseInvoice,
} from "./service.js";

// Purchase tax invoices for motorcycles. They show what the shop pays, so every
// route needs the right to them.
export const purchaseInvoicesRouter: IRouter = Router();
purchaseInvoicesRouter.use(requireAuth, requirePermission("receiving", "purchase_invoice"));

const id = (req: Request) => req.params["id"] as string;

purchaseInvoicesRouter.get("/", async (req, res) => {
  const parsed = listPurchaseInvoicesSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json(await listPurchaseInvoices(parsed.data));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/purchase-invoices/available-bikes — received bikes on no invoice, per delivery note
purchaseInvoicesRouter.get("/available-bikes", async (req, res) => {
  const parsed = availableBikesSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json({ data: await availableBikes(parsed.data.invoice_id) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// The file is only held in memory while it is read; it is stored with the saved invoice
const documentInMemory = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
}).single("file");

// POST /api/v1/purchase-invoices/read — read a photo or PDF (multipart field "file"). Saves nothing.
purchaseInvoicesRouter.post("/read", documentInMemory, async (req, res) => {
  try {
    if (!req.file) throw httpError(400, "กรุณาแนบรูปหรือไฟล์ PDF");
    res.json({ data: await readPurchaseInvoice(req.file.buffer) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

purchaseInvoicesRouter.get("/:id", async (req, res) => {
  try {
    res.json({ data: await getPurchaseInvoice(id(req)) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST creates, PUT replaces; `confirm: true` gives the bikes their costs
for (const [method, path, status] of [["post", "/", 201], ["put", "/:id", 200]] as const) {
  purchaseInvoicesRouter[method](path, async (req, res) => {
    const parsed = savePurchaseInvoiceSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    try {
      const target = method === "put" ? id(req) : null;
      res.status(status).json({ data: await savePurchaseInvoice(target, parsed.data, req.user!.sub) });
    } catch (err: unknown) {
      sendError(res, err);
    }
  });
}

purchaseInvoicesRouter.post("/:id/cancel", async (req, res) => {
  try {
    res.json({ data: await cancelPurchaseInvoice(id(req)) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

purchaseInvoicesRouter.post("/:id/files", uploadReceivingFile, verifyUploadedFiles, async (req, res) => {
  try {
    if (!req.file) throw httpError(400, "กรุณาแนบรูปหรือไฟล์ PDF");
    const exists = await prisma.purchaseInvoice.count({ where: { id: id(req) } });
    if (!exists) throw httpError(404, "ไม่พบใบกำกับภาษีซื้อ");
    await saveReceivingFile(req.file, { purchaseInvoiceId: id(req) }, req.user!.sub);
    res.status(201).json({ data: await getPurchaseInvoice(id(req)) });
  } catch (err: unknown) {
    if (req.file) await discardFile(req.file.filename);
    sendError(res, err);
  }
});
purchaseInvoicesRouter.get("/:id/files/:fileId", async (req, res) => {
  try {
    await sendReceivingFile(res, req.params["fileId"] as string, { purchaseInvoiceId: id(req) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});
