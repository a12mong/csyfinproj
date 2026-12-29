import { Router, type IRouter, type Request } from "express";
import { z } from "zod";
import { requireAuth, requirePermission, requireRole } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
import { changeLineCredentials, checkLine } from "./line-check.js";
import { deployCredentials, forgetLineCredentials, lineCredentials } from "./line-credentials.js";

export const lineAccountRouter: IRouter = Router();

/**
 * Where LINE has to send what customers write, for pasting into the LINE Developers
 * Console. PUBLIC_API_URL wins (for deployments behind proxies); otherwise
 * the address by which the staff's browser reached this API.
 */
function webhookUrl(req: Request): string {
  const forwardedProto = (req.headers["x-forwarded-proto"] as string | undefined)?.split(",")[0];
  const base = process.env.PUBLIC_API_URL ?? `${forwardedProto ?? req.protocol}://${req.get("host")}`;
  return `${base.replace(/\/+$/, "")}/api/v1/webhooks/line`;
}

/** Which values are in use. Never the values themselves, not even in part */
async function accountStatus(req: Request) {
  const { source, savedAt, token, secret } = await lineCredentials();
  const deploy = deployCredentials();
  return {
    source,
    saved_at: savedAt,
    has_token: token !== null,
    has_secret: secret !== null,
    /** Whether going back to the default leaves LINE working */
    deploy_complete: deploy.token !== null && deploy.secret !== null,
    webhook_url: webhookUrl(req),
  };
}

/** Left empty = keep the one in use */
const typed = (rule: RegExp, message: string) =>
  z
    .string({ invalid_type_error: message })
    .trim()
    .refine((value) => value === "" || rule.test(value), message)
    .transform((value) => value || undefined)
    .optional();

const credentialsSchema = z
  .object({
    channel_access_token: typed(
      /^[\w+/=.-]{40,280}$/,
      "Channel Access Token ไม่ถูกต้อง กรุณาคัดลอกแบบ long-lived จากแท็บ Messaging API มาทั้งหมด"
    ),
    channel_secret: typed(/^[0-9a-f]{32}$/i, "Channel Secret ไม่ถูกต้อง ต้องเป็นตัวเลขและตัวอักษร a ถึง f รวม 32 ตัว"),
  })
  .refine((body) => body.channel_access_token || body.channel_secret, "กรุณาใส่ Channel Access Token หรือ Channel Secret ที่ต้องการเปลี่ยน");

// GET /api/v1/line-account
lineAccountRouter.get("/", requireAuth, requirePermission("settings", "view"), async (req, res) => {
  try {
    res.json({ data: await accountStatus(req) });
  } catch (err) {
    sendError(res, err);
  }
});

// PUT /api/v1/line-account — admin only
lineAccountRouter.put("/", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = credentialsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]!.message });
    return;
  }
  try {
    await changeLineCredentials({ token: parsed.data.channel_access_token, secret: parsed.data.channel_secret });
    res.json({ data: await accountStatus(req) });
  } catch (err) {
    sendError(res, err);
  }
});

// DELETE /api/v1/line-account — admin only: back to the values of the deploy
lineAccountRouter.delete("/", requireAuth, requireRole("admin"), async (req, res) => {
  try {
    await forgetLineCredentials();
    res.json({ data: await accountStatus(req) });
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/line-account/check — asks LINE, sends nothing to customers
lineAccountRouter.post("/check", requireAuth, requirePermission("settings", "view"), async (req, res) => {
  try {
    res.json({ data: await checkLine(webhookUrl(req)) });
  } catch (err) {
    sendError(res, err);
  }
});
