import { Router, type IRouter, type Request, type Response } from "express";
import type { ZodTypeAny, output } from "zod";
import { httpError, sendError } from "../../lib/http-error.js";
import { sampleFields, type Shop } from "../../lib/shop.js";
import { requireAnyPermission, requireAuth, requirePermission, resolveUserPermissions } from "../../middleware/auth.js";
import { invoicePapers, seesFullId } from "../tax-invoices/index.js";
import { monthOf } from "./format.js";
import { reportsHtml } from "./print.js";
import { periodSchema, reportListSchema, reportSetSchema } from "./reports.schemas.js";
import {
  buildReports,
  createReportSet,
  deleteReportSet,
  listReportSets,
  listReports,
  reportName,
  updateReportSet,
  type Can,
} from "./reports.service.js";

export const reportsRouter: IRouter = Router();

reportsRouter.use(requireAuth, requireAnyPermission("inventory.view", "finance.view", "cash_drawer.view"));

async function rightsOf(req: Request): Promise<Can> {
  const rights = await resolveUserPermissions(req.user!);
  return (key) => rights[key] === true;
}

function parse<S extends ZodTypeAny>(schema: S, value: unknown): output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw httpError(400, parsed.error.issues[0]!.message);
  return parsed.data;
}

type Handler = (req: Request, res: Response) => Promise<void>;
const answer = (handler: Handler) => (req: Request, res: Response) => {
  handler(req, res).catch((err: unknown) => sendError(res, err));
};

/** A page to print; what is wrong is said in plain text. */
const printed = (page: (req: Request) => Promise<string>) => async (req: Request, res: Response) => {
  try {
    const html = await page(req);
    res.type("html").setHeader("Cache-Control", "no-store");
    res.send(html);
  } catch (err: unknown) {
    const { statusCode, message } = err as { statusCode?: number; message?: string };
    if (!statusCode) console.error("[reports] print:", err);
    res.status(statusCode ?? 500).type("text/plain; charset=utf-8");
    res.send(statusCode ? message : "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่");
  }
};

const sampleNotice = (shop: Shop): string[] =>
  sampleFields(shop).length > 0
    ? ["ข้อมูลร้านบนหัวรายงานยังเป็นข้อมูลตัวอย่าง ให้ผู้ดูแลระบบแก้ที่หน้าตั้งค่าระบบก่อนใช้จริง"]
    : [];

const keysOf = (value: unknown) => parse(reportListSchema, String(value ?? "").split(",").filter(Boolean));

// GET /api/v1/reports — what this user can read, and the sets
reportsRouter.get(
  "/",
  answer(async (req, res) => {
    const [can, sets] = await Promise.all([rightsOf(req), listReportSets()]);
    res.json({ data: { reports: listReports(can), sets } });
  })
);

// GET /api/v1/reports/print?reports=a,b&from=&to=&now=1
// One page with every report. now=1 opens the print dialog at once.
reportsRouter.get("/print", printed(async (req) => {
    const keys = keysOf(req.query["reports"]);
    const { shop, dates, reports, refused } = await buildReports(keys, parse(periodSchema, req.query), await rightsOf(req));
    const notices = [
      ...(refused.length > 0
        ? [`บัญชีนี้ไม่มีสิทธิ์ดู ${refused.map(reportName).join(", ")} จึงไม่ได้พิมพ์รวมมาด้วย`]
        : []),
      ...sampleNotice(shop),
    ];
    return reportsHtml(reports, { shop, dates, notices, printNow: req.query["now"] === "1" });
}));

// GET /api/v1/reports/sales-invoices/print?from=&to=&now=1
// For the accounting office, once a month: the sales VAT report with its list of
// adjusted amounts, and behind it every tax invoice of the month. The invoices are
// never printed together without that report.
reportsRouter.get("/sales-invoices/print", printed(async (req) => {
  const period = parse(periodSchema, req.query);
  const { shop, dates, reports } = await buildReports(["sales_vat"], period, await rightsOf(req));
  const papers = await invoicePapers(monthOf(period.to), { shop, dates, maskId: !(await seesFullId(req)) });
  return reportsHtml(reports, { shop, dates, notices: sampleNotice(shop), papers, printNow: req.query["now"] === "1" });
}));

// POST /api/v1/reports/sets
reportsRouter.post(
  "/sets",
  requirePermission("finance", "edit"),
  answer(async (req, res) => {
    res.status(201).json({ data: await createReportSet(parse(reportSetSchema, req.body)) });
  })
);

// PUT /api/v1/reports/sets/:id
reportsRouter.put(
  "/sets/:id",
  requirePermission("finance", "edit"),
  answer(async (req, res) => {
    res.json({ data: await updateReportSet(req.params["id"] as string, parse(reportSetSchema, req.body)) });
  })
);

// DELETE /api/v1/reports/sets/:id
reportsRouter.delete(
  "/sets/:id",
  requirePermission("finance", "edit"),
  answer(async (req, res) => {
    res.json({ data: await deleteReportSet(req.params["id"] as string) });
  })
);

// GET /api/v1/reports/:key?from=&to=
reportsRouter.get(
  "/:key",
  answer(async (req, res) => {
    const { reports } = await buildReports(
      keysOf(req.params["key"]),
      parse(periodSchema, req.query),
      await rightsOf(req)
    );
    res.json({ data: reports[0] });
  })
);
