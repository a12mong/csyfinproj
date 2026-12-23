import { Router, type IRouter, type Request, type Response } from "express";
import type { z } from "zod";
import { requireAnyPermission, requireAuth, requirePermission } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
import { computeLateFee, describeLateFee } from "./late-fee.js";
import {
  applyDefaultSchema,
  asOfSchema,
  previewQuerySchema,
  saveContractTermsSchema,
  saveDefaultSchema,
  toTerms,
  waiveSchema,
} from "./late-fees.schemas.js";
import {
  applyDefaultToContracts,
  getContractLateFees,
  getDefault,
  saveContractTerms,
  saveDefault,
  waiveLateFee,
} from "./late-fees.service.js";

export const lateFeesRouter: IRouter = Router();
lateFeesRouter.use(requireAuth);

const canView = requirePermission("contracts", "view");
const canManage = requirePermission("contracts", "late_fee");

/** Validate the input, run the handler, and turn errors into responses. */
function handle<S extends z.ZodTypeAny>(
  schema: S,
  source: "body" | "query",
  run: (input: z.output<S>, req: Request) => unknown
) {
  return async (req: Request, res: Response) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    try {
      res.json(await run(parsed.data, req));
    } catch (err: unknown) {
      sendError(res, err);
    }
  };
}

const idOf = (req: Request) => req.params["id"] as string;
const day = (s: string) => new Date(s);

// GET /api/v1/late-fees/default — terms for new contracts, and how many contracts have none
lateFeesRouter.get("/default", canView, handle(asOfSchema, "query", () => getDefault()));

// PUT /api/v1/late-fees/default
lateFeesRouter.put("/default", canManage, handle(saveDefaultSchema, "body", (b) => saveDefault(b.terms)));

// POST /api/v1/late-fees/apply-default — give running contracts without terms the default ones
lateFeesRouter.post(
  "/apply-default",
  canManage,
  handle(applyDefaultSchema, "body", (b) => applyDefaultToContracts(day(b.from)))
);

// GET /api/v1/late-fees/preview — the terms in words, and the fee on one example installment
lateFeesRouter.get(
  "/preview",
  canView,
  handle(previewQuerySchema, "query", (q) => {
    const terms = toTerms({ ...q, cap_rate: q.cap_rate ?? null });
    const due = new Date(0);
    const asOf = new Date(q.days * 86_400_000);
    const example = { dueDate: due, amountDue: q.amount, amountPaid: 0, payments: [] };
    const { fee, capped } = computeLateFee(example, terms, asOf);
    const uncapped = computeLateFee(example, { ...terms, capRate: null }, asOf).fee;
    return { data: { text: describeLateFee(terms), fee, capped, uncapped } };
  })
);

// GET /api/v1/late-fees/contracts/:id?as_of=YYYY-MM-DD
lateFeesRouter.get(
  "/contracts/:id",
  // Whoever takes the money must see what is owed
  requireAnyPermission("contracts.view", "payments.edit"),
  handle(asOfSchema, "query", (q, req) => getContractLateFees(idOf(req), q.as_of ? day(q.as_of) : undefined))
);

// PUT /api/v1/late-fees/contracts/:id
lateFeesRouter.put(
  "/contracts/:id",
  canManage,
  handle(saveContractTermsSchema, "body", (b, req) =>
    saveContractTerms(idOf(req), b.terms, b.from ? day(b.from) : null)
  )
);

// POST /api/v1/late-fees/contracts/:id/waive
lateFeesRouter.post(
  "/contracts/:id/waive",
  canManage,
  handle(waiveSchema, "body", (b, req) => waiveLateFee(idOf(req), b, req.user!.sub))
);
