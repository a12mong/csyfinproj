import { Router, type IRouter } from "express";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
import { getShop, sampleFields, saveShop, shopSchema } from "../../lib/shop.js";
import { isSettingKey, listSettings, updateSetting } from "./settings.service.js";

export const settingsRouter: IRouter = Router();

// GET /api/v1/settings — list whitelisted system settings
settingsRouter.get("/", requireAuth, async (_req, res) => {
  try {
    const data = await listSettings();
    res.json({ data });
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/settings/shop — the shop as printed on tax invoices and contracts
settingsRouter.get("/shop", requireAuth, async (_req, res) => {
  try {
    const shop = await getShop();
    res.json({ data: { ...shop, sample_fields: sampleFields(shop) } });
  } catch (err) {
    sendError(res, err);
  }
});

// PUT /api/v1/settings/shop — admin only
settingsRouter.put("/shop", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = shopSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]!.message, details: parsed.error.flatten() });
    return;
  }
  try {
    const shop = await saveShop(parsed.data);
    res.json({ data: { ...shop, sample_fields: sampleFields(shop) } });
  } catch (err) {
    sendError(res, err);
  }
});

// PUT /api/v1/settings/:key — admin only
settingsRouter.put("/:key", requireAuth, requireRole("admin"), async (req, res) => {
  const key = req.params["key"] as string;
  if (!isSettingKey(key)) {
    res.status(404).json({ error: "ไม่พบการตั้งค่านี้" });
    return;
  }
  const value = req.body?.value;
  if (typeof value !== "string" || value.length > 500) {
    res.status(400).json({ error: "ค่าไม่ถูกต้อง: ต้องเป็นข้อความไม่เกิน 500 ตัวอักษร" });
    return;
  }

  try {
    const data = await updateSetting(key, value);
    res.json({ data });
  } catch (err) {
    sendError(res, err);
  }
});
