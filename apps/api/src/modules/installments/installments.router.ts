import { Router, type IRouter } from "express";
import { listInstallmentsQuerySchema } from "./installments.schemas.js";
import { listInstallments, getInstallmentDetail } from "./installments.service.js";
import { requireAnyPermission, requireAuth } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";

export const installmentsRouter: IRouter = Router();

// Every page that shows a schedule: payments, contracts, finance
const canView = requireAnyPermission("payments.view", "contracts.view", "finance.view");

// GET /api/v1/installments
installmentsRouter.get("/", requireAuth, canView, async (req, res) => {
  const parsed = listInstallmentsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await listInstallments(parsed.data);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/installments/:id
installmentsRouter.get("/:id", requireAuth, canView, async (req, res) => {
  try {
    const result = await getInstallmentDetail(req.params["id"] as string);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});
