import { Router, type IRouter, type Request, type Response } from "express";
import { sendRemindersBodySchema, getLogsQuerySchema, sendGreetingBodySchema } from "./notifications.schemas.js";
import { sendReminders, getNotificationLogs, sendGreetingMessage } from "./notifications.service.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";

export const notificationsRouter: IRouter = Router();

// POST /api/v1/notifications/send-reminders
notificationsRouter.post("/send-reminders", requireAuth, requirePermission("finance", "send_reminder"), async (req: Request, res: Response) => {
  const parsed = sendRemindersBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await sendReminders(parsed.data);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/notifications/logs
notificationsRouter.get("/logs", requireAuth, requirePermission("settings", "view"), async (req: Request, res: Response) => {
  const parsed = getLogsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await getNotificationLogs(parsed.data);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/notifications/send-greeting
notificationsRouter.post("/send-greeting", requireAuth, requirePermission("customers", "edit"), async (req: Request, res: Response) => {
  const parsed = sendGreetingBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await sendGreetingMessage(parsed.data);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});
