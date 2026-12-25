import { Router, type IRouter, type Request, type Response } from "express";
import type { z } from "zod";
import { requireAuth, requirePermission, userCan } from "../../middleware/auth.js";
import { sendError } from "../../lib/http-error.js";
import {
  createEntriesSchema,
  decideCountSchema,
  decideEntriesSchema,
  entryLineSchema,
  historyQuerySchema,
  roundQuerySchema,
  startSchema,
  submitCountSchema,
} from "./cash-drawer.schemas.js";
import {
  createEntries,
  decideCount,
  decideEntries,
  getCount,
  getDrawer,
  listCounts,
  startDrawer,
  submitCount,
  updateEntry,
  type DrawerUser,
} from "./cash-drawer.service.js";

export const cashDrawerRouter: IRouter = Router();
cashDrawerRouter.use(requireAuth);

const canView = requirePermission("cash_drawer", "view");
const canEdit = requirePermission("cash_drawer", "edit");
const canApprove = requirePermission("cash_drawer", "approve_cash");

/** Validate the input, run the handler, and turn errors into responses. */
function handle<S extends z.ZodTypeAny>(
  schema: S,
  source: "body" | "query",
  run: (input: z.output<S>, req: Request) => unknown,
  status = 200
) {
  return async (req: Request, res: Response) => {
    const parsed = schema.safeParse(req[source]);
    if (!parsed.success) {
      res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
      return;
    }
    try {
      res.status(status).json(await run(parsed.data, req));
    } catch (err: unknown) {
      sendError(res, err);
    }
  };
}

const idOf = (req: Request) => req.params["id"] as string;

async function drawerUser(req: Request): Promise<DrawerUser> {
  const [approves, approvesOwn] = await Promise.all([
    userCan(req, "cash_drawer.approve_cash"),
    userCan(req, "cash_drawer.approve_own"),
  ]);
  return { id: req.user!.sub, canApprove: approves, approvesOwn };
}

// GET /api/v1/cash-drawer?date=YYYY-MM-DD — since the last count, up to that day (default today)
cashDrawerRouter.get("/", canView, handle(roundQuerySchema, "query", (q) => getDrawer(q.date)));

// POST /api/v1/cash-drawer/start — the amount the drawer starts with
cashDrawerRouter.post("/start", canApprove, handle(startSchema, "body", (b, req) => startDrawer(b, req.user!.sub), 201));

// POST /api/v1/cash-drawer/entries — money in or out, several lines on one document
cashDrawerRouter.post(
  "/entries",
  canEdit,
  handle(createEntriesSchema, "body", (b, req) => createEntries(b, req.user!.sub), 201)
);

// POST /api/v1/cash-drawer/entries/decide — approve or reject; the recorder may take back their own
cashDrawerRouter.post(
  "/entries/decide",
  canView,
  handle(decideEntriesSchema, "body", async (b, req) => decideEntries(b, await drawerUser(req)))
);

// PATCH /api/v1/cash-drawer/entries/:id — the recorder corrects a line that is not approved
cashDrawerRouter.patch(
  "/entries/:id",
  canEdit,
  handle(entryLineSchema, "body", (b, req) => updateEntry(idOf(req), b, req.user!.sub))
);

// GET /api/v1/cash-drawer/counts?month=YYYY-MM
cashDrawerRouter.get("/counts", canView, handle(historyQuerySchema, "query", (q) => listCounts(q.month)));

// POST /api/v1/cash-drawer/counts — count the drawer; waits for approval
cashDrawerRouter.post(
  "/counts",
  canEdit,
  handle(submitCountSchema, "body", (b, req) => submitCount(b, req.user!.sub), 201)
);

// GET /api/v1/cash-drawer/counts/:id
cashDrawerRouter.get("/counts/:id", canView, async (req, res) => {
  try {
    res.json(await getCount(idOf(req)));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/cash-drawer/counts/:id/decide — approve it, or send it back to be counted again
cashDrawerRouter.post(
  "/counts/:id/decide",
  canView,
  handle(decideCountSchema, "body", async (b, req) => decideCount(idOf(req), b, await drawerUser(req)))
);
