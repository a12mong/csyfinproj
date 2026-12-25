import { Router, type IRouter } from "express";
import { formWithSlip, invalid, slipUrl } from "../../lib/form.js";
import { parsePaging, sendError } from "../../lib/http-error.js";
import { requireAnyPermission, requireAuth, userCan } from "../../middleware/auth.js";
import {
  createDepositSchema,
  decidePayoutSchema,
  listDepositsSchema,
  payoutSchema,
  updateDepositSchema,
} from "./deposits.schemas.js";
import { createDeposit, decidePayout, getDeposit, listDeposits, payOut, updateDeposit } from "./deposits.service.js";

export const depositsRouter: IRouter = Router();
depositsRouter.use(requireAuth);

const canView = requireAnyPermission("sales.view", "payments.view");
const canTakeMoney = requireAnyPermission("sales.edit", "payments.edit");

// GET /api/v1/deposits?state=&kind=&customer_id=&q=&page=&limit=
depositsRouter.get("/", canView, async (req, res) => {
  const query = Object.fromEntries(Object.entries(req.query).filter(([, value]) => value !== ""));
  const parsed = listDepositsSchema.safeParse(query);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.json(await listDeposits(parsed.data, parsePaging(req.query)));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/deposits: JSON, or multipart with a slip (see lib/form.ts)
depositsRouter.post("/", canTakeMoney, ...formWithSlip, async (req, res) => {
  const parsed = createDepositSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.status(201).json(await createDeposit({ ...parsed.data, slip_image: slipUrl(req) }, req.user!.sub));
  } catch (err) {
    sendError(res, err);
  }
});

// GET /api/v1/deposits/:id
depositsRouter.get("/:id", canView, async (req, res) => {
  try {
    res.json(await getDeposit(req.params["id"] as string));
  } catch (err) {
    sendError(res, err);
  }
});

// PATCH /api/v1/deposits/:id: the motorcycle held, what the customer wants, the note
depositsRouter.patch("/:id", canTakeMoney, async (req, res) => {
  const parsed = updateDepositSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    res.json(await updateDeposit(req.params["id"] as string, parsed.data));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/deposits/:id/payouts: refund, pay the fee, or keep it
depositsRouter.post("/:id/payouts", canTakeMoney, ...formWithSlip, async (req, res) => {
  const parsed = payoutSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    const input = { ...parsed.data, slip_image: slipUrl(req) };
    res.status(201).json(await payOut(req.params["id"] as string, input, req.user!.sub));
  } catch (err) {
    sendError(res, err);
  }
});

// POST /api/v1/deposits/:id/payouts/:payoutId/decide: approve, reject, or take back one's own
const canDecide = requireAnyPermission("payments.approve_payment", "sales.edit", "payments.edit");
depositsRouter.post("/:id/payouts/:payoutId/decide", canDecide, async (req, res) => {
  const parsed = decidePayoutSchema.safeParse(req.body);
  if (!parsed.success) return invalid(res, parsed.error);
  try {
    const user = {
      id: req.user!.sub,
      canApprove: await userCan(req, "payments.approve_payment"),
      approvesOwn: await userCan(req, "payments.approve_own"),
    };
    res.json(await decidePayout(req.params["id"] as string, req.params["payoutId"] as string, parsed.data, user));
  } catch (err) {
    sendError(res, err);
  }
});
