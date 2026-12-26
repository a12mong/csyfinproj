import { Router, type IRouter, type Request } from "express";
import { requireAuth, requirePermission, resolveUserPermissions, userCan } from "../../middleware/auth.js";
import {
  createMotorcycleSchema,
  updateMotorcycleSchema,
  listMotorcyclesSchema,
  setPricesSchema,
} from "./motorcycles.schemas.js";
import {
  createMotorcycle,
  listMotorcycles,
  getMotorcycle,
  setPrices,
  updateMotorcycle,
} from "./motorcycles.service.js";
import { bodyWithAllowedCost, canEditCost } from "../../lib/cost-vat.js";
import { sendError } from "../../lib/http-error.js";
import { sendReceivingFile } from "../../lib/receiving-files.js";

export const motorcyclesRouter: IRouter = Router();

// All routes require authentication
motorcyclesRouter.use(requireAuth);

/**
 * Remove price fields the requesting user is not allowed to see.
 * Strips both snake_case and camelCase copies emitted by the formatter.
 */
async function stripPrices<T extends Record<string, unknown>>(
  req: Request,
  rows: T[]
): Promise<T[]> {
  if (!req.user) return rows;
  const perms = await resolveUserPermissions(req.user.sub, req.user.role);
  const hideCost = !perms["inventory.view_cost_price"];
  const hideSelling = !perms["inventory.view_selling_price"];
  if (!hideCost && !hideSelling) return rows;

  return rows.map((row) => {
    const copy: Record<string, unknown> = { ...row };
    if (hideCost) {
      delete copy["cost_price"];
      delete copy["costPrice"];
      delete copy["cost_vat"];
      delete copy["costVat"];
    }
    if (hideSelling) {
      delete copy["selling_price"];
      delete copy["sellingPrice"];
    }
    return copy as T;
  });
}

/** The body without the prices this user may not set. */
async function allowedBody(req: Request): Promise<unknown> {
  const body = await bodyWithAllowedCost(req);
  if (typeof body !== "object" || body === null || !("selling_price" in body)) return body;
  if (await userCan(req, "inventory.set_selling_price")) return body;
  const { selling_price: _price, ...allowed } = body;
  return allowed;
}

// GET /api/v1/motorcycles
motorcyclesRouter.get("/", requirePermission("inventory", "view"), async (req, res) => {
  const parsed = listMotorcyclesSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await listMotorcycles(parsed.data);
    const data = await stripPrices(req, result.data as Record<string, unknown>[]);
    res.json({ ...result, data });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PUT /api/v1/motorcycles/prices — selling prices of several bikes, each its own
motorcyclesRouter.put("/prices", requirePermission("inventory", "set_selling_price"), async (req, res) => {
  const parsed = setPricesSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }
  try {
    res.json({ data: await setPrices(parsed.data) });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/motorcycles/:id
motorcyclesRouter.get("/:id", requirePermission("inventory", "view"), async (req, res) => {
  try {
    const motorcycle = await getMotorcycle(req.params["id"] as string);
    const [data] = await stripPrices(req, [motorcycle as unknown as Record<string, unknown>]);
    res.json({ data });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/motorcycles/:id/label-photos/:fileId — a picture of its label from when it was received
motorcyclesRouter.get("/:id/label-photos/:fileId", requirePermission("inventory", "view"), async (req, res) => {
  try {
    await sendReceivingFile(res, req.params["fileId"] as string, {
      deliveryNoteBike: { motorcycleId: req.params["id"] as string },
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/motorcycles
motorcyclesRouter.post("/", requirePermission("inventory", "edit"), async (req, res) => {
  try {
    const parsed = createMotorcycleSchema.safeParse(await allowedBody(req));
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    if (parsed.data.cost_price === undefined && (await canEditCost(req))) {
      res.status(400).json({ error: "กรุณากรอกราคาทุน (ใส่ 0 ถ้าไม่มีทุน)" });
      return;
    }
    const motorcycle = await createMotorcycle(parsed.data);
    const [data] = await stripPrices(req, [motorcycle as unknown as Record<string, unknown>]);
    res.status(201).json({ data });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PATCH /api/v1/motorcycles/:id
motorcyclesRouter.patch("/:id", requirePermission("inventory", "edit"), async (req, res) => {
  try {
    const parsed = updateMotorcycleSchema.safeParse(await allowedBody(req));
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    const isAdmin = req.user!.role === "admin";
    const motorcycle = await updateMotorcycle(req.params["id"] as string, parsed.data, isAdmin);
    const [data] = await stripPrices(req, [motorcycle as unknown as Record<string, unknown>]);
    res.json({ data });
  } catch (err: unknown) {
    sendError(res, err);
  }
});
