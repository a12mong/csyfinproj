import { Router, type IRouter } from "express";
import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { invalid, shortText } from "../../lib/form.js";
import { parsePaging, sendError } from "../../lib/http-error.js";
import { getShop } from "../../lib/shop.js";
import { requireAnyPermission, requireAuth, requirePermission } from "../../middleware/auth.js";
import { getPaperDates } from "../settings/settings.service.js";
import { printReceipt } from "./receipts-print.js";
import { getReceipt, issueReceipt, listReceipts, loadReceipt, voidReceipt } from "./receipts.service.js";

export const receiptsRouter: IRouter = Router();
receiptsRouter.use(requireAuth);

const canView = requireAnyPermission("payments.view", "sales.view");

const issueSchema = z
  .object({
    payment_ids: z.array(z.string().uuid()).min(1, "กรุณาเลือกรายการที่จะออกใบเสร็จ").max(60, "ใบเสร็จหนึ่งใบมีได้ไม่เกิน 60 รายการ"),
    batch_id: z.string().uuid(),
  })
  .partial()
  .refine((d) => d.payment_ids || d.batch_id, "กรุณาเลือกรายการที่จะออกใบเสร็จ");
const voidSchema = z.object({
  reason: shortText(500).refine((v) => (v ?? "").length >= 3, "กรุณาระบุเหตุผลที่ยกเลิก (อย่างน้อย 3 ตัวอักษร)"),
});
const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  state: z.enum(["valid", "void", "all"]).default("all"),
  customer_id: z.string().uuid().optional(),
  date: businessDate({ maxFutureDays: 0 }).optional(),
});

// GET /api/v1/receipts?q=&state=&date=&customer_id=&page=&limit=
receiptsRouter.get("/", canView, async (req, res) => {
  const parsed = listSchema.safeParse(Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== "")));
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.json(await listReceipts(parsed.data, parsePaging(req.query)));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/receipts {payment_ids} or {batch_id}: one receipt for payments of one payer.
// Whoever may take money or sell
receiptsRouter.post("/", requireAnyPermission("payments.edit", "sales.edit"), async (req, res) => {
  const parsed = issueSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.status(201).json(await issueReceipt(parsed.data, req.user!.sub));
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/receipts/:id
receiptsRouter.get("/:id", canView, async (req, res) => {
  try {
    res.json(await getReceipt(req.params["id"] as string));
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/receipts/:id/print
receiptsRouter.get("/:id/print", canView, async (req, res) => {
  try {
    const receipt = await loadReceipt(req.params["id"] as string);
    res.type("html").send(printReceipt(receipt, await getShop(), await getPaperDates()));
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    if (status !== 404) console.error("[receipts] print:", err);
    res.status(status ?? 500).send(status === 404 ? "ไม่พบใบเสร็จ" : "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่");
  }
});

// POST /api/v1/receipts/:id/void
receiptsRouter.post("/:id/void", requirePermission("payments", "approve_payment"), async (req, res) => {
  const parsed = voidSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.json(await voidReceipt(req.params["id"] as string, parsed.data.reason!, req.user!.sub));
  } catch (err) {
    sendError(res, err);
  }
});
