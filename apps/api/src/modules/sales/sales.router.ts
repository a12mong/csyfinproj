import { Router, type IRouter } from "express";
import { createSaleSchema, financeMoneySchema, listSalesSchema, updateSaleSchema } from "./sales.schemas.js";
import { receiveFinanceMoney } from "../payments/index.js";
import { createSale, listSales, getSaleDetail, updateSale } from "./sales.service.js";
import { formWithSlip, invalid, slipUrl } from "../../lib/form.js";
import { requireAnyPermission, requireAuth, requirePermission, userCan } from "../../middleware/auth.js";
import { parsePaging, sendError } from "../../lib/http-error.js";

export const salesRouter: IRouter = Router();

// POST /api/v1/sales: JSON, or multipart with a slip (see lib/form.ts). Wholesale has its own: /wholesale-bills
salesRouter.post("/", requireAuth, requirePermission("sales", "edit"), ...formWithSlip, async (req, res) => {
  const parsed = createSaleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const approvesOwn =
      (await userCan(req, "payments.approve_payment")) && (await userCan(req, "payments.approve_own"));
    const input = { ...parsed.data, slip_image: slipUrl(req) };
    res.status(201).json(await createSale(input, { id: req.user!.sub, approvesOwn }));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/sales?q=&status=&payment_method=&customer_id=&page=&limit=
salesRouter.get("/", requireAuth, requirePermission("sales", "view"), async (req, res) => {
  // An empty filter means no filter
  const query = Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== ""));
  const parsed = listSalesSchema.safeParse(query);
  if (!parsed.success) {
    res.status(400).json({ error: "ตัวกรองรายการขายไม่ถูกต้อง", details: parsed.error.flatten() });
    return;
  }

  try {
    res.json(await listSales(parsed.data, parsePaging(req.query, 10)));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/sales/:id/finance-money: the finance company's transfer is in the bank
salesRouter.post(
  "/:id/finance-money",
  requireAuth,
  requireAnyPermission("sales.edit", "payments.edit"),
  ...formWithSlip,
  async (req, res) => {
    const parsed = financeMoneySchema.safeParse(req.body);
    if (!parsed.success) return invalid(res, parsed.error);
    try {
      const input = { ...parsed.data, slip_image: slipUrl(req) };
      const id = req.params["id"] as string;
      const { warnings } = await receiveFinanceMoney(id, input, req.user!.sub);
      res.status(201).json({ ...(await getSaleDetail(id)), ...(warnings.length > 0 && { warnings }) });
    } catch (err: unknown) {
      sendError(res, err);
    }
  }
);

// GET /api/v1/sales/:id
salesRouter.get("/:id", requireAuth, requirePermission("sales", "view"), async (req, res) => {
  try {
    res.json(await getSaleDetail(req.params["id"] as string));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PATCH /api/v1/sales/:id
salesRouter.patch("/:id", requireAuth, requirePermission("sales", "edit"), async (req, res) => {
  const parsed = updateSaleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const user = { id: req.user!.sub, isAdmin: req.user!.role === "admin" };
    res.json(await updateSale(req.params["id"] as string, parsed.data, user));
  } catch (err: unknown) {
    sendError(res, err);
  }
});
