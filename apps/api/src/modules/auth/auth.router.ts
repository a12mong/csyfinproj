import { Router, type IRouter, type Response } from "express";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import { changePasswordSchema, loginIdentifier, loginSchema, passwordFormError, registerSchema } from "./auth.schemas.js";
import { changePassword, findByIdentifier, login, register } from "./auth.service.js";
import { requireAuth, requireRole } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";

export const authRouter: IRouter = Router();

const failuresOnly = {
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: 10,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
} as const;

const TOO_MANY_LOGINS = { error: "เข้าสู่ระบบผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่" };

// Ceiling per address over all names, against trying one password on many accounts
const addressLimiter = rateLimit({ ...failuresOnly, limit: 100, message: TOO_MANY_LOGINS });

// Counted per account as well as per address: a whole shop shares one address.
// The account rather than what was typed, since the database takes "Admin",
// "ádmin" and the e-mail for the same user.
const loginLimiter = rateLimit({
  ...failuresOnly,
  message: TOO_MANY_LOGINS,
  keyGenerator: async (req) => {
    const typed = loginIdentifier(req.body).slice(0, 255);
    const user = typed ? await findByIdentifier(typed) : null;
    return `${ipKeyGenerator(req.ip ?? "")}:${user?.id ?? typed.toLowerCase()}`;
  },
});

const changePasswordLimiter = rateLimit({
  ...failuresOnly,
  message: { error: "ลองผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่" },
  keyGenerator: (req) => req.user!.sub,
});

function setTokenCookie(res: Response, token: string): void {
  const isProduction = process.env.NODE_ENV === "production";
  res.cookie("token", token, {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
    maxAge: 8 * 60 * 60 * 1000, // 8 hours (matches JWT expiry)
    path: "/",
  });
}

// POST /api/v1/auth/login
authRouter.post("/login", addressLimiter, loginLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await login(parsed.data);
    setTokenCookie(res, result.token);
    // For the audit log and the response policy
    req.user = { sub: result.user.id, email: result.user.email, role: result.user.role, roleId: result.roleId };
    res.json({ user: result.user });
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/auth/logout
authRouter.post("/logout", (req, res) => {
  const isProduction = process.env.NODE_ENV === "production";
  res.clearCookie("token", {
    path: "/",
    secure: isProduction,
    sameSite: isProduction ? "none" : "lax",
  });
  res.json({ ok: true });
});

// POST /api/v1/auth/change-password — own password
authRouter.post("/change-password", requireAuth, changePasswordLimiter, async (req, res) => {
  const parsed = changePasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: passwordFormError(parsed.error), details: parsed.error.flatten() });
    return;
  }

  try {
    const { token } = await changePassword(req.user!.sub, parsed.data);
    setTokenCookie(res, token);
    res.json({ ok: true });
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/auth/register  (admin only)
authRouter.post("/register", requireAuth, requireRole("admin"), async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await register(parsed.data);
    res.status(201).json(result);
  } catch (err) {
    sendError(res, err);
  }
});
