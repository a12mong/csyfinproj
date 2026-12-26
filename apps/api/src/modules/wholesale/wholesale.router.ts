import { Router, type IRouter } from "express";
import { formWithSlip, invalid, slipUrl } from "../../lib/form.js";
import { parsePaging, sendError } from "../../lib/http-error.js";
import { copiesOf } from "../../lib/print-page.js";
import { getShop } from "../../lib/shop.js";
import { requireAnyPermission, requireAuth, requirePermission } from "../../middleware/auth.js";
import { getPaperDates } from "../settings/settings.service.js";
import { printBill } from "./wholesale-print.js";
import { cancelBillSchema, createBillSchema, listBillsSchema, updateBillSchema } from "./wholesale.schemas.js";
import {
  cancelBikes,
  createBill,
  getBill,
  issueBillInvoice,
  listBills,
  loadBill,
  updateBill,
} from "./wholesale.service.js";

export const wholesaleRouter: IRouter = Router();
wholesaleRouter.use(requireAuth);

const canView = requireAnyPermission("sales.view", "payments.view");
const canSell = requirePermission("sales", "edit");

// GET /api/v1/wholesale-bills?state=&q=&customer_id=&page=&limit=
wholesaleRouter.get("/", canView, async (req, res) => {
  const query = Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== ""));
  const parsed = listBillsSchema.safeParse(query);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.json(await listBills(parsed.data, parsePaging(req.query)));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/wholesale-bills: one or several motorcycles to another shop, on credit.
// JSON, or multipart with a slip (see lib/form.ts)
wholesaleRouter.post("/", canSell, ...formWithSlip, async (req, res) => {
  const parsed = createBillSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.status(201).json(await createBill({ ...parsed.data, slip_image: slipUrl(req) }, req.user!.sub));
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/wholesale-bills/:id
wholesaleRouter.get("/:id", canView, async (req, res) => {
  try {
    res.json(await getBill(req.params["id"] as string));
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/wholesale-bills/:id/print
wholesaleRouter.get("/:id/print", canView, async (req, res) => {
  try {
    const bill = await loadBill(req.params["id"] as string);
    res.type("html").send(printBill(bill, await getShop(), await getPaperDates(), copiesOf(req.query)));
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    if (status !== 404) console.error("[wholesale] print:", err);
    res.status(status ?? 500).send(status === 404 ? "ไม่พบบิลขายส่ง" : "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่");
  }
});

// PATCH /api/v1/wholesale-bills/:id: credit days and note
wholesaleRouter.patch("/:id", canSell, async (req, res) => {
  const parsed = updateBillSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.json(await updateBill(req.params["id"] as string, parsed.data));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/wholesale-bills/:id/cancel: some of the motorcycles, or all
wholesaleRouter.post("/:id/cancel", canSell, async (req, res) => {
  const parsed = cancelBillSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    const user = { id: req.user!.sub, isAdmin: req.user!.role === "admin" };
    res.json(await cancelBikes(req.params["id"] as string, parsed.data, user));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/wholesale-bills/:id/tax-invoice
wholesaleRouter.post("/:id/tax-invoice", requirePermission("payments", "approve_payment"), async (req, res) => {
  try {
    res.status(201).json(await issueBillInvoice(req.params["id"] as string));
  } catch (err) {
    sendError(res, err);
  }
});
