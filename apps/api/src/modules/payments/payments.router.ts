import { Router, type IRouter, type Request, type Response } from "express";
import multer from "multer";
import path from "path";
import {
  createPaymentBodySchema,
  verifyPaymentSchema,
  listPaymentsQuerySchema,
  listBillsQuerySchema,
} from "./payments.schemas.js";
import {
  listPayments,
  recordPayment,
  verifyPayment,
  getPaymentDetail,
} from "./payments.service.js";
import { listPaymentBills } from "./payment-bills.service.js";
import { requireAnyPermission, requireAuth, requirePermission, userCan } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
import { uploadSlip, verifyUploadedFiles } from "../../lib/upload.js";
import { copiesOf } from "../../lib/print-page.js";
import { invoicePage, seesFullId } from "../tax-invoices/index.js";
import { getShop } from "../../lib/shop.js";
import { getPaperDates } from "../settings/index.js";

export const paymentsRouter: IRouter = Router();

// GET /api/v1/payments — list payments with optional filters
paymentsRouter.get("/", requireAuth, requirePermission("payments", "view"), async (req: Request, res: Response) => {
  const parsed = listPaymentsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await listPayments(parsed.data);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/payments/bills — the same payments, put together by the sale or contract they belong to
paymentsRouter.get("/bills", requireAuth, requirePermission("payments", "view"), async (req: Request, res: Response) => {
  const parsed = listBillsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    res.json(await listPaymentBills(parsed.data));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/payments — multipart/form-data with optional slip image
paymentsRouter.post(
  "/",
  requireAuth,
  requirePermission("payments", "edit"),
  (req: Request, res: Response, next) => {
    uploadSlip.single("slip_image")(req, res, (err) => {
      if (err instanceof multer.MulterError) {
        if (err.code === "LIMIT_FILE_SIZE") {
          res.status(400).json({ error: "ไฟล์สลิปใหญ่เกิน 5 MB" });
          return;
        }
        res.status(400).json({ error: "อัปโหลดสลิปไม่สำเร็จ" });
        return;
      }
      if (err) {
        res.status(400).json({ error: "ไฟล์สลิปต้องเป็น JPG, PNG หรือ PDF" });
        return;
      }
      next();
    });
  },
  // Check the saved file's bytes really are a JPG/PNG/PDF
  verifyUploadedFiles,
  async (req: Request, res: Response) => {
    const parsed = createPaymentBodySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }

    try {
      const slipImageUrl = req.file
        ? `/uploads/${path.basename(req.file.path)}`
        : undefined;

      const result = await recordPayment({ ...parsed.data, slip_image: slipImageUrl }, req.user!.sub);
      res.status(201).json(result);
    } catch (err: unknown) {
      sendError(res, err);
    }
  }
);

// PATCH /api/v1/payments/:id/verify
paymentsRouter.patch("/:id/verify", requireAuth, requirePermission("payments", "approve_payment"), async (req, res) => {
  const parsed = verifyPaymentSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await verifyPayment(req.params["id"] as string, parsed.data, {
      id: req.user!.sub,
      approvesOwn: await userCan(req, "payments.approve_own"),
    });
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/payments/invoices/:id/print. The list of tax invoices (finance.view) leads here too
paymentsRouter.get("/invoices/:id/print", requireAuth, requireAnyPermission("payments.view", "finance.view"), async (req, res) => {
  try {
    const html = await invoicePage(req.params["id"] as string, {
      maskId: !(await seesFullId(req)),
      shop: await getShop(),
      dates: await getPaperDates(),
      copies: copiesOf(req.query),
    });
    if (!html) {
      res.status(404).send("ไม่พบใบกำกับภาษี");
      return;
    }
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.send(html);
  } catch (err: unknown) {
    console.error("[payments] invoice print:", err);
    res.status(500).send("เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่");
  }
});

// GET /api/v1/payments/:id
paymentsRouter.get("/:id", requireAuth, requirePermission("payments", "view"), async (req, res) => {
  try {
    const result = await getPaymentDetail(req.params["id"] as string);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});
