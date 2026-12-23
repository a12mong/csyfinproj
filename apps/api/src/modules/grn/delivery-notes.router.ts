import { Router, type IRouter, type Response } from "express";
import multer from "multer";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import {
  createDeliveryNoteSchema,
  listDeliveryNotesSchema,
  lookupSchema,
  readTextSchema,
  updateDeliveryNoteSchema,
} from "./delivery-notes.schemas.js";
import {
  createDeliveryNote,
  listDeliveryNotes,
  getDeliveryNote,
  updateDeliveryNote,
  replaceDeliveryNote,
  listSuppliers,
  lookupItems,
  readDocument,
} from "./delivery-notes.service.js";

export const deliveryNotesRouter: IRouter = Router();

deliveryNotesRouter.use(requireAuth);

// GET /api/v1/delivery-notes
deliveryNotesRouter.get("/", requirePermission("receiving", "view"), async (req, res) => {
  const parsed = listDeliveryNotesSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await listDeliveryNotes(parsed.data);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

/** Send the message of a deliberate error; hide the details of any other. */
function sendError(res: Response, err: unknown) {
  const e = err as { statusCode?: number; message?: string };
  if (!e.statusCode) console.error("[API] delivery-notes:", err);
  res
    .status(e.statusCode ?? 500)
    .json({ error: e.statusCode ? e.message : "Internal server error" });
}

// The photo is only held in memory while it is read
const documentPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 1 },
}).single("photo");

// GET /api/v1/delivery-notes/suppliers — details to pre-fill per supplier
deliveryNotesRouter.get("/suppliers", requirePermission("receiving", "view"), async (_req, res) => {
  try {
    res.json(await listSuppliers());
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/delivery-notes/lookup?part_numbers=a,b&model_versions=c
deliveryNotesRouter.get("/lookup", requirePermission("receiving", "view"), async (req, res) => {
  const parsed = lookupSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json({ data: await lookupItems(parsed.data) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/delivery-notes/read — read a document photo (multipart field
// "photo") or pasted text ({ text }) into form fields. Saves nothing.
deliveryNotesRouter.post(
  "/read",
  requirePermission("receiving", "edit"),
  documentPhoto,
  async (req, res) => {
    const text = req.file ? null : readTextSchema.safeParse(req.body);
    if (text && !text.success) {
      res.status(400).json({ error: "กรุณาแนบรูปหรือวางข้อความจากเอกสาร" });
      return;
    }
    try {
      res.json(await readDocument(req.file ? { photo: req.file.buffer } : text!.data!));
    } catch (err: unknown) {
      sendError(res, err);
    }
  }
);

// GET /api/v1/delivery-notes/:id
deliveryNotesRouter.get("/:id", requirePermission("receiving", "view"), async (req, res) => {
  try {
    const result = await getDeliveryNote(req.params["id"] as string);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/delivery-notes
deliveryNotesRouter.post("/", requirePermission("receiving", "edit"), async (req, res) => {
  const parsed = createDeliveryNoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await createDeliveryNote(parsed.data, req.user!.sub);
    res.status(201).json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PUT /api/v1/delivery-notes/:id — correct a note that is not in stock yet
deliveryNotesRouter.put("/:id", requirePermission("receiving", "edit"), async (req, res) => {
  const parsed = createDeliveryNoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    res.json(await replaceDeliveryNote(req.params["id"] as string, parsed.data, req.user!.sub));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PATCH /api/v1/delivery-notes/:id
deliveryNotesRouter.patch("/:id", requirePermission("receiving", "edit"), async (req, res) => {
  const parsed = updateDeliveryNoteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await updateDeliveryNote(req.params["id"] as string, parsed.data, req.user!.sub);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});
