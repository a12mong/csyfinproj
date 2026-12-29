import { Router, type IRouter, type Request, type RequestHandler } from "express";
import type { ZodTypeAny, output } from "zod";
import { invalid } from "../../lib/form.js";
import { parsePaging, sendError } from "../../lib/http-error.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { adjustInvoice, reverseAdjustment } from "./adjust.js";
import { listAdjustments } from "./adjustments.js";
import { createCategory, deleteCategory, listCategories, updateCategory } from "./categories.js";
import { getInvoice, listInvoices } from "./invoices.js";
import { adjustmentListSchema, adjustSchema, categorySchema, listSchema, reverseSchema } from "./schemas.js";

const readsFinance = [requireAuth, requirePermission("finance", "view")];
export const taxInvoicesRouter: IRouter = Router();
taxInvoicesRouter.use(readsFinance);
export const invoiceCategoriesRouter: IRouter = Router();
invoiceCategoriesRouter.use(readsFinance);

/** Its own right: it changes what the shop's tax documents say. Also for the categories */
const canAdjust = requirePermission("finance", "adjust_invoice");

type Handler<T> = (input: T, req: Request) => Promise<unknown>;

/** Answers what `handler` returns, or in Thai what is wrong with the request. */
function answer<S extends ZodTypeAny>(schema: S, source: "query" | "body", handler: Handler<output<S>>, status = 200): RequestHandler {
  return async (req, res) => {
    // An empty box of a filter means that it isn't used
    const sent = source === "body" ? req.body : Object.fromEntries(Object.entries(req.query).filter(([, v]) => v !== ""));
    const parsed = schema.safeParse(sent);
    if (!parsed.success) return invalid(res, parsed.error);
    try {
      res.status(status).json(await handler(parsed.data, req));
    } catch (err) {
      sendError(res, err);
    }
  };
}
const idOf = (req: Request) => req.params["id"] as string;

// GET /api/v1/tax-invoices?from=&to=&q=&state=&page=&limit= — the invoices of a day or a month
taxInvoicesRouter.get("/", answer(listSchema, "query", (filter, req) => listInvoices(filter, parsePaging(req.query))));

// GET /api/v1/tax-invoices/adjustments?from=&to=&q=&category_id= — by the day they were made
taxInvoicesRouter.get(
  "/adjustments",
  answer(adjustmentListSchema, "query", (filter, req) => listAdjustments(filter, parsePaging(req.query)))
);

// GET /api/v1/tax-invoices/:id — with everything that was ever changed on it
taxInvoicesRouter.get("/:id", (req, res) => {
  getInvoice(idOf(req))
    .then((result) => res.json(result))
    .catch((err: unknown) => sendError(res, err));
});

// POST /api/v1/tax-invoices/:id/adjustments
taxInvoicesRouter.post(
  "/:id/adjustments",
  canAdjust,
  answer(
    adjustSchema,
    "body",
    async (input, req) => {
      await adjustInvoice(idOf(req), input, req.user!.sub);
      return getInvoice(idOf(req));
    },
    201
  )
);

// POST /api/v1/tax-invoices/:id/adjustments/:adjustmentId/reverse
taxInvoicesRouter.post(
  "/:id/adjustments/:adjustmentId/reverse",
  canAdjust,
  answer(
    reverseSchema,
    "body",
    async ({ reason }, req) => {
      await reverseAdjustment(idOf(req), req.params["adjustmentId"] as string, reason, req.user!.sub);
      return getInvoice(idOf(req));
    },
    201
  )
);

// ─── Categories of adjustments: /api/v1/invoice-categories ────────────────────

invoiceCategoriesRouter.get("/", (_req, res) => {
  listCategories()
    .then((data) => res.json({ data }))
    .catch((err: unknown) => sendError(res, err));
});
invoiceCategoriesRouter.post(
  "/",
  canAdjust,
  answer(categorySchema, "body", async (input) => ({ data: await createCategory(input) }), 201)
);
invoiceCategoriesRouter.put(
  "/:id",
  canAdjust,
  answer(categorySchema, "body", async (input, req) => ({ data: await updateCategory(idOf(req), input) }))
);
invoiceCategoriesRouter.delete("/:id", canAdjust, (req, res) => {
  deleteCategory(idOf(req))
    .then((data) => res.json({ data }))
    .catch((err: unknown) => sendError(res, err));
});
