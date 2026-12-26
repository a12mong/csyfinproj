import { Router, type IRouter, type Request, type Response } from "express";
import {
  createContractSchema,
  updateContractSchema,
  listContractsQuerySchema,
  previewScheduleSchema,
  previewScheduleEditSchema,
  editScheduleSchema,
} from "./contracts.schemas.js";
import {
  createContract,
  listContracts,
  getContractDetail,
  updateContract,
  generateContractInstallments,
  previewSchedule,
} from "./contracts.service.js";
import { previewScheduleEdit, editSchedule } from "./schedule-edit.service.js";
import { generateCoverPageHtml, generateFullAgreementHtml } from "./contracts-print.js";
import { parsePaging, sendError } from "../../lib/http-error.js";
import { esc } from "../../lib/html.js";
import { prisma } from "../../lib/prisma.js";
import { saleReceivables } from "../../lib/sale-receivables.js";
import { getShop } from "../../lib/shop.js";
import { requireAuth, requirePermission, userCan } from "../../middleware/auth.js";
import { getPaperDates } from "../settings/settings.service.js";

export const contractsRouter: IRouter = Router();

// POST /api/v1/contracts
// Without late_fee in the body the shop's default terms apply; setting others needs its own permission
const canSetLateFee = requirePermission("contracts", "late_fee");
contractsRouter.post("/", requireAuth, requirePermission("contracts", "edit"), (req, res, next) => {
  if (req.body?.late_fee === undefined) next();
  else canSetLateFee(req, res, next);
}, async (req, res) => {
  const parsed = createContractSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const userId = req.user?.sub || "unknown";
    const result = await createContract(parsed.data, userId);
    res.status(201).json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/contracts
contractsRouter.get("/", requireAuth, requirePermission("contracts", "view"), async (req, res) => {
  const parsed = listContractsQuerySchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await listContracts(parsed.data, parsePaging(req.query));
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/contracts/schedule-preview — the schedule a new contract would get
contractsRouter.get("/schedule-preview", requireAuth, requirePermission("contracts", "edit"), (req, res) => {
  const parsed = previewScheduleSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    res.json(previewSchedule(parsed.data));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/contracts/:id/schedule/preview — dry run of an edit
contractsRouter.get("/:id/schedule/preview", requireAuth, requirePermission("contracts", "edit_schedule"), async (req, res) => {
  const parsed = previewScheduleEditSchema.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    res.json(await previewScheduleEdit(req.params["id"] as string, parsed.data));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// PUT /api/v1/contracts/:id/schedule — edit the schedule before the first installment starts
contractsRouter.put("/:id/schedule", requireAuth, requirePermission("contracts", "edit_schedule"), async (req, res) => {
  const parsed = editScheduleSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const user = { id: req.user!.sub, name: req.user!.email ?? null };
    res.json(await editSchedule(req.params["id"] as string, parsed.data, user));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/contracts/:id
contractsRouter.get("/:id", requireAuth, requirePermission("contracts", "view"), async (req, res) => {
  try {
    const result = await getContractDetail(req.params["id"] as string);
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

/** Answer a printable page of the contract. */
function print(render: typeof generateCoverPageHtml) {
  return async (req: Request, res: Response) => {
    res.type("html");
    try {
      const { data } = await getContractDetail(req.params["id"] as string);
      // Whoever makes contracts needs the number on the paper; people who only look don't
      const fullId = (await userCan(req, "customers.view_pii")) || (await userCan(req, "contracts.edit"));
      const receivables = await Promise.all(data.contractSales.map((cs) => saleReceivables(prisma, cs.saleId)));
      const downPaid = receivables.flat().reduce((sum, r) => sum + (r.purpose === "down_payment" ? r.approved : 0), 0);
      res.send(render(data, { maskId: !fullId, downPaid, shop: await getShop(), dates: await getPaperDates() }));
    } catch (err: unknown) {
      const { statusCode, message } = err as { statusCode?: number; message?: string };
      if (!statusCode) console.error("[contracts] print:", err);
      res.status(statusCode ?? 500).send(esc(statusCode ? message : "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่"));
    }
  };
}

// GET /api/v1/contracts/:id/print/cover
contractsRouter.get("/:id/print/cover", requireAuth, requirePermission("contracts", "view"), print(generateCoverPageHtml));

// GET /api/v1/contracts/:id/print/full
contractsRouter.get("/:id/print/full", requireAuth, requirePermission("contracts", "view"), print(generateFullAgreementHtml));

// PATCH /api/v1/contracts/:id
contractsRouter.patch("/:id", requireAuth, requirePermission("contracts", "edit"), async (req, res) => {
  const parsed = updateContractSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Validation failed", details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await updateContract(req.params["id"] as string, parsed.data, {
      isAdmin: req.user!.role === "admin",
    });
    res.json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/contracts/:id/generate-installments
contractsRouter.post("/:id/generate-installments", requireAuth, requirePermission("contracts", "edit"), async (req, res) => {
  try {
    const result = await generateContractInstallments(req.params["id"] as string);
    res.status(201).json(result);
  } catch (err: unknown) {
    sendError(res, err);
  }
});
