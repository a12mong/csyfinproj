import { Router, type IRouter, type Request, type RequestHandler, type Response } from "express";
import type { ZodTypeAny, output } from "zod";
import { formWithSlip, invalid, slipUrl } from "../../lib/form.js";
import { httpError, parsePaging, sendError } from "../../lib/http-error.js";
import { requireAnyPermission, requireAuth, requirePermission, userCan } from "../../middleware/auth.js";
import { receiveFeeMoney } from "../payments/index.js";
import { cancelFeeSchema, createFeeSchema, feeMoneySchema, feeSalesSchema, listFeesSchema, updateFeeSchema } from "./promotion-fees.schemas.js";
import { cancelFee, createFee, feeOptions, getFee, invoiceFee, listFees, setFeeSales, updateFee } from "./promotion-fees.service.js";

export const promotionFeesRouter: IRouter = Router();
promotionFeesRouter.use(requireAuth);

const canView = requireAnyPermission("sales.view", "payments.view");
// As for commissions, which are money of the same companies
const canRecord = requireAnyPermission("sales.edit", "payments.edit");
const canInvoice = requirePermission("payments", "approve_payment");

const send = (res: Response, work: Promise<unknown>, status = 200): void => {
  work.then((result) => res.status(status).json(result)).catch((err: unknown) => sendError(res, err));
};
const answer =
  (handler: (req: Request) => Promise<unknown>, status = 200): RequestHandler =>
  (req, res) =>
    send(res, handler(req), status);
/** For a request that carries data. What is wrong with it is answered in Thai. */
const answerForm =
  <S extends ZodTypeAny>(schema: S, handler: (input: output<S>, req: Request) => Promise<unknown>, status = 200): RequestHandler =>
  (req, res) => {
    // An empty box of a filter means that it isn't used
    const sent = req.method === "GET" ? Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== "")) : req.body;
    const parsed = schema.safeParse(sent);
    if (!parsed.success) return invalid(res, parsed.error);
    send(res, handler(parsed.data, req), status);
  };
const idOf = (req: Request) => req.params["id"] as string;

// GET /api/v1/promotion-fees?state=&q=&customer_id=&month=YYYY-MM&page=&limit=
promotionFeesRouter.get("/", canView, answerForm(listFeesSchema, (filter, req) => listFees(filter, parsePaging(req.query))));

// GET /api/v1/promotion-fees/options: the finance companies for the form, with the sales that wait for their commission
promotionFeesRouter.get("/options", canRecord, answer(feeOptions));

// POST /api/v1/promotion-fees: with `issue_invoice` its tax invoice too, which takes the right to make one
promotionFeesRouter.post(
  "/",
  canRecord,
  answerForm(
    createFeeSchema,
    async (input, req) => {
      if (input.issue_invoice && !(await userCan(req, "payments.approve_payment"))) {
        throw httpError(403, "ไม่มีสิทธิ์ออกใบกำกับภาษี ให้บันทึกไว้ก่อนแล้วให้ผู้มีสิทธิ์ออกให้");
      }
      return createFee(input, req.user!.sub);
    },
    201
  )
);

// GET /api/v1/promotion-fees/:id
promotionFeesRouter.get("/:id", canView, answer((req) => getFee(idOf(req))));

// PUT /api/v1/promotion-fees/:id: until it has a tax invoice
promotionFeesRouter.put("/:id", canRecord, answerForm(updateFeeSchema, (input, req) => updateFee(idOf(req), input)));

// PUT /api/v1/promotion-fees/:id/sales: whose commission is in it. Also with a tax invoice, which names none of them
promotionFeesRouter.put("/:id/sales", canRecord, answerForm(feeSalesSchema, ({ sale_ids }, req) => setFeeSales(idOf(req), sale_ids)));

// POST /api/v1/promotion-fees/:id/tax-invoice
promotionFeesRouter.post("/:id/tax-invoice", canInvoice, answer((req) => invoiceFee(idOf(req)), 201));

// POST /api/v1/promotion-fees/:id/money: the transfer is in the bank. JSON, or multipart with a slip (see lib/form.ts)
promotionFeesRouter.post(
  "/:id/money",
  canRecord,
  ...formWithSlip,
  answerForm(
    feeMoneySchema,
    async (input, req) => {
      const { warnings } = await receiveFeeMoney(idOf(req), { ...input, slip_image: slipUrl(req) }, req.user!.sub);
      return { ...(await getFee(idOf(req))), ...(warnings.length > 0 && { warnings }) };
    },
    201
  )
);

// POST /api/v1/promotion-fees/:id/cancel
promotionFeesRouter.post(
  "/:id/cancel",
  canRecord,
  answerForm(cancelFeeSchema, ({ reason }, req) => cancelFee(idOf(req), reason, { id: req.user!.sub, isAdmin: req.user!.role === "admin" }))
);
