import { Router, type IRouter, type Request } from "express";
import multer from "multer";
import { requireAuth, requirePermission, resolveUserPermissions, userCan } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
import {
  createDeliveryNoteSchema,
  listDeliveryNotesSchema,
  lookupSchema,
  readTextSchema,
  replaceDeliveryNoteSchema,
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

const PRICE_FIELDS = [
  "unit_cost",
  "list_price",
  "discount_percent",
  "amount",
  "vat_amount",
  "total",
  "subtotal",
  "grand_total",
  "document_total",
  "last_unit_cost",
  "last_unit_vat",
  "last_list_price",
  "last_discount_percent",
];

/**
 * What the supplier charged is our cost. It is shown to those who may see costs
 * and to those who type these documents in; for others it is left out of the
 * notes, items or known goods in `rows`.
 */
async function hidePrices(req: Request, ...rows: object[][]): Promise<void> {
  const perms = await resolveUserPermissions(req.user!.sub, req.user!.role);
  if (perms["receiving.edit"] || perms["inventory.view_cost_price"]) return;
  for (const row of rows.flat() as Record<string, unknown>[]) {
    for (const field of PRICE_FIELDS) delete row[field];
  }
}

/** The selling price of a motorcycle is the owner's to set: left out of notes of anyone else. */
async function bodyWithAllowedPrices(req: Request): Promise<unknown> {
  const body = req.body as { items?: unknown };
  if (!Array.isArray(body?.items) || (await userCan(req, "inventory.set_selling_price"))) return body;
  return {
    ...body,
    items: body.items.map((item: unknown) => {
      if ((item as { item_type?: unknown } | null)?.item_type !== "motorcycle") return item;
      const { selling_price: _price, ...rest } = item as Record<string, unknown>;
      return rest;
    }),
  };
}

// GET /api/v1/delivery-notes
deliveryNotesRouter.get("/", requirePermission("receiving", "view"), async (req, res) => {
  const parsed = listDeliveryNotesSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await listDeliveryNotes(parsed.data);
    await hidePrices(req, result.data);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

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
    const data = await lookupItems(parsed.data);
    await hidePrices(req, data.parts, data.bikes);
    res.json({ data });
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
    await hidePrices(req, [result.data], result.data.items);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/delivery-notes
deliveryNotesRouter.post("/", requirePermission("receiving", "edit"), async (req, res) => {
  const parsed = createDeliveryNoteSchema.safeParse(await bodyWithAllowedPrices(req));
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
  const parsed = replaceDeliveryNoteSchema.safeParse(await bodyWithAllowedPrices(req));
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
