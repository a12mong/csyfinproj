import { Router, type IRouter } from "express";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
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
