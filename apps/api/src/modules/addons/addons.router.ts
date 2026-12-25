import { Router, type IRouter } from "express";
import { createAddonSchema, updateAddonSchema } from "./addons.schemas.js";
import { createAddon, listAddons, updateAddon } from "./addons.service.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { bodyWithAllowedCost } from "../../lib/cost-vat.js";
import { sendError } from "../../lib/http-error.js";

export const addonsRouter: IRouter = Router();

// POST /api/v1/addons
addonsRouter.post("/", requireAuth, requirePermission("inventory", "edit"), async (req, res) => {
  try {
    const parsed = createAddonSchema.safeParse(await bodyWithAllowedCost(req));
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    res.status(201).json(await createAddon(parsed.data, req.user!.sub));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/addons
addonsRouter.get("/", requireAuth, requirePermission("inventory", "view"), async (req, res) => {
  try {
    const { type, search } = req.query;
    const result = await listAddons({
      type: typeof type === "string" ? type : undefined,
      search: typeof search === "string" ? search : undefined,
    });
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PATCH /api/v1/addons/:id
addonsRouter.patch("/:id", requireAuth, requirePermission("inventory", "edit"), async (req, res) => {
  try {
    const parsed = updateAddonSchema.safeParse(await bodyWithAllowedCost(req));
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    res.json(await updateAddon(req.params.id as string, parsed.data, req.user!.sub));
  } catch (err: unknown) {
    sendError(res, err);
  }
});
