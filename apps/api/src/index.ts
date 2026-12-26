import express, { type Application, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import helmet from "helmet";
import cookieParser from "cookie-parser";
import { resolve, extname } from "path";
import { MulterError } from "multer";
import { authRouter } from "./modules/auth/auth.router.js";
import { motorcyclesRouter } from "./modules/inventory/motorcycles.router.js";
import { bikeCardsRouter } from "./modules/bike-cards/router.js";
import { customersRouter } from "./modules/customers/customers.router.js";
import { salesRouter } from "./modules/sales/sales.router.js";
import { paymentsRouter } from "./modules/payments/payments.router.js";
import { addonsRouter } from "./modules/addons/addons.router.js";
import { installmentsRouter } from "./modules/installments/installments.router.js";
import { notificationsRouter } from "./modules/notifications/notifications.router.js";
import { deliveryNotesRouter } from "./modules/grn/delivery-notes.router.js";
import { bikeReceivingRouter } from "./modules/bike-receiving/router.js";
import { purchaseInvoicesRouter } from "./modules/purchase-invoices/router.js";
import { lineWebhookRouter } from "./modules/webhooks/line-webhook.router.js";
import { usersRouter } from "./modules/users/users.router.js";
import { permissionsRouter } from "./modules/permissions/permissions.router.js";
import { contractsRouter } from "./modules/contracts/contracts.router.js";
import { lateFeesRouter } from "./modules/late-fees/late-fees.router.js";
import { contractImportRouter } from "./modules/contract-import/router.js";
import { financialInstitutionsRouter } from "./modules/financial-institutions/financial-institutions.router.js";
import { settingsRouter } from "./modules/settings/settings.router.js";
import { rolesRouter } from "./modules/roles/roles.router.js";
import { auditRouter } from "./modules/audit/audit.router.js";
import { auditTap, startAuditRetentionJob } from "./lib/audit.js";
import { pdpaResponseMask } from "./middleware/pdpa.js";
import { financeRouter } from "./modules/finance/finance.router.js";
import { dashboardRouter } from "./modules/dashboard/dashboard.router.js";
import { reportsRouter } from "./modules/reports/reports.router.js";
import { cashDrawerRouter } from "./modules/cash-drawer/cash-drawer.router.js";
import { wholesaleRouter } from "./modules/wholesale/wholesale.router.js";
import { depositsRouter } from "./modules/deposits/deposits.router.js";
import { receiptsRouter } from "./modules/receipts/receipts.router.js";
import { requireAuth } from "./middleware/auth.js";
import { hideDatabaseErrors } from "./middleware/errors.js";
import { PRINT_SCRIPT } from "./lib/html.js";
import { fontFile } from "./lib/fonts.js";
import { sendError } from "./lib/http-error.js";
import { ensureInvoiceLockRow } from "./modules/payments/invoices.service.js";

const app: Application = express();
const PORT = process.env.PORT || 4000;

// Behind a reverse proxy (Caddy/nginx) in production: needed for correct
// client IPs in express-rate-limit and secure-cookie handling.
if (process.env.NODE_ENV === "production") {
  app.set("trust proxy", 1);
}

// Allow the web app (different origin in dev/deploy) to embed images we serve
// (payment slips, customer documents) — auth is still enforced per-endpoint.
app.use(
  helmet({
    crossOriginResourcePolicy: { policy: "cross-origin" },
    // On a plain-http address this would fetch print.js over https, which fails
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } },
  })
);

const allowedOrigins = (process.env.CORS_ORIGIN ?? "http://localhost:3000").split(",");
app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (e.g. curl, server-to-server)
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      // Answer without CORS headers (browser blocks it) instead of throwing a 500
      callback(null, false);
    }
  },
  credentials: true,
}));

// cors() lets a disallowed-origin request continue (just without CORS headers).
// Stop it here with a clean 403 so cross-site requests that need no preflight
// (e.g. a multipart form POST carrying the auth cookie) never reach a handler.
app.use((req: Request, res: Response, next: NextFunction) => {
  const origin = req.headers.origin;
  if (origin && !allowedOrigins.includes(origin)) {
    res.status(403).json({ error: "Origin not allowed" });
    return;
  }
  next();
});

app.use(cookieParser());

app.use(hideDatabaseErrors);

// Mount LINE webhook BEFORE express.json() so raw body is available for signature validation
app.use("/api/v1/webhooks/line", lineWebhookRouter);

app.use(express.json());

// Serve uploaded slip images — only to signed-in staff (the web app's <img>
// requests carry the HttpOnly auth cookie). Files are served with headers that
// stop a browser from rendering them as an active document on our origin.
const UPLOAD_DIR = process.env.UPLOAD_DIR ?? "./uploads";
const INLINE_UPLOAD_EXTENSIONS = new Set([".jpg", ".jpeg", ".png"]);
app.use(
  "/uploads",
  requireAuth,
  express.static(resolve(UPLOAD_DIR), {
    dotfiles: "deny",
    index: false,
    redirect: false,
    setHeaders: (res, filePath) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Security-Policy", "sandbox; default-src 'none'; img-src 'self'");
      res.setHeader("Cache-Control", "private, no-store");
      if (!INLINE_UPLOAD_EXTENSIONS.has(extname(filePath).toLowerCase())) {
        res.setHeader("Content-Disposition", "attachment");
      }
    },
  })
);

// Health check
app.get("/api/health", (_req, res) => {
  res.json({ status: "ok", timestamp: new Date().toISOString() });
});

// The print pages' button; no sign-in needed, it holds no data
app.get("/api/v1/static/print.js", (_req, res) => {
  res.type("application/javascript").setHeader("Cache-Control", "public, max-age=3600");
  res.send(PRINT_SCRIPT);
});

// Their font
app.get("/api/v1/static/fonts/:name", (req, res) => {
  const file = fontFile(req.params.name);
  if (!file) {
    res.sendStatus(404);
    return;
  }
  res.sendFile(file, { maxAge: "365d", immutable: true, dotfiles: "allow" });
});

// API v1 routes
app.use("/api/v1", auditTap);
// Response policy: masks ID numbers and leaves out cost prices for users without
// the right, and never sends the LINE link code — applies to all routes.
app.use("/api/v1", pdpaResponseMask);
app.use("/api/v1/auth", authRouter);
app.use("/api/v1/motorcycles", motorcyclesRouter);
app.use("/api/v1/bike-cards", bikeCardsRouter);
app.use("/api/v1/customers", customersRouter);
app.use("/api/v1/sales", salesRouter);
app.use("/api/v1/wholesale-bills", wholesaleRouter);
app.use("/api/v1/deposits", depositsRouter);
app.use("/api/v1/receipts", receiptsRouter);
app.use("/api/v1/payments", paymentsRouter);
app.use("/api/v1/addons", addonsRouter);
app.use("/api/v1/installments", installmentsRouter);
app.use("/api/v1/notifications", notificationsRouter);
app.use("/api/v1/delivery-notes", deliveryNotesRouter);
app.use("/api/v1/bike-receivings", bikeReceivingRouter);
app.use("/api/v1/purchase-invoices", purchaseInvoicesRouter);
app.use("/api/v1/users", usersRouter);
app.use("/api/v1", permissionsRouter);
app.use("/api/v1/contracts", contractsRouter);
app.use("/api/v1/contract-imports", contractImportRouter);
app.use("/api/v1/late-fees", lateFeesRouter);
app.use("/api/v1/financial-institutions", financialInstitutionsRouter);
app.use("/api/v1/settings", settingsRouter);
app.use("/api/v1/roles", rolesRouter);
app.use("/api/v1/audit-logs", auditRouter);
app.use("/api/v1/finance", financeRouter);
app.use("/api/v1/cash-drawer", cashDrawerRouter);
app.use("/api/v1/dashboard", dashboardRouter);
app.use("/api/v1/reports", reportsRouter);

// Final error handler: never leak internal error messages for 5xx.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const e = (err ?? {}) as { status?: unknown; statusCode?: unknown; message?: unknown; code?: unknown };

  let status = 500;
  let message = "";

  if (err instanceof MulterError) {
    status = 400;
    message = err.code === "LIMIT_FILE_SIZE" ? "ไฟล์มีขนาดใหญ่เกินกำหนด" : "อัปโหลดไฟล์ไม่สำเร็จ";
  } else {
    const candidate = Number(e.statusCode ?? e.status);
    if (Number.isInteger(candidate) && candidate >= 400 && candidate < 500) {
      status = candidate;
      // 4xx errors raised by our code / body parsers carry client-safe messages
      message = typeof e.message === "string" && e.message ? e.message : "Bad request";
    }
  }

  if (res.headersSent) {
    if (status >= 500) console.error("[API] Unhandled error:", err);
    _next(err); // let Express close the connection
    return;
  }
  if (status >= 500) {
    sendError(res, err);
    return;
  }
  res.status(status).json({ error: message });
});

// A stray rejected promise must not take the whole API down (Node >= 15
// terminates the process on unhandled rejections by default).
process.on("unhandledRejection", (reason) => {
  console.error("[API] Unhandled promise rejection:", reason);
});

startAuditRetentionJob();
ensureInvoiceLockRow().catch((err) => console.error("[API] invoice lock row:", err));

app.listen(PORT, () => {
  console.log(`API server running on http://localhost:${PORT}`);
});

export default app;
