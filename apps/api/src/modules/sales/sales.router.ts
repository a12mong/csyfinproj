import { Router, type IRouter } from "express";
import { createSaleSchema, listSalesSchema, updateSaleSchema } from "./sales.schemas.js";
import { createSale, listSales, getSaleDetail, updateSale } from "./sales.service.js";
import { requireAuth, requirePermission, userCan } from "../../middleware/auth.js";
import { parsePaging, sendError } from "../../lib/http-error.js";

export const salesRouter: IRouter = Router();

// POST /api/v1/sales
salesRouter.post("/", requireAuth, requirePermission("sales", "edit"), async (req, res) => {
  const parsed = createSaleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const approvesOwn =
      (await userCan(req, "payments.approve_payment")) && (await userCan(req, "payments.approve_own"));
    res.status(201).json(await createSale(parsed.data, { id: req.user!.sub, approvesOwn }));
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
