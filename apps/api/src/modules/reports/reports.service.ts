import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";
import { getShop } from "../../lib/shop.js";
import type { PermissionKey } from "../../middleware/auth.js";
import { getSetting } from "../settings/settings.service.js";
import { dailyCashFlow } from "./cash-flow.js";
import { customerDeposits } from "./customer-deposits.js";
import type { Period, Report, ReportContext, ReportKey } from "./report.js";
import type { ReportSetInput } from "./reports.schemas.js";
import { stockMovement, stockOnHand } from "./stock.js";
import { purchaseVat, salesVat } from "./vat.js";

interface Definition {
  name: string;
  description: string;
  /** What days the reader picks for the report on its own */
  period: "range" | "until" | "month" | "day";
  /** All of these are needed to read it */
  rights: PermissionKey[];
  build: (context: ReportContext) => Promise<Report>;
}

const COST: PermissionKey = "inventory.view_cost_price";

/** In the order the web lists them. */
const REPORTS: Record<ReportKey, Definition> = {
  stock_movement: {
    name: "สินค้าเคลื่อนไหว",
    description: "รับเข้า ขาย และปรับยอดในช่วงที่เลือก พร้อมยอดยกมาและคงเหลือ",
    period: "range",
    rights: ["inventory.view"],
    build: stockMovement,
  },
  stock_on_hand: {
    name: "สต็อกคงเหลือ",
    description: "รถและอะไหล่ที่มีอยู่ ณ วันที่เลือก และรถที่ขายในเดือนนั้น",
    period: "until",
    rights: ["inventory.view"],
    build: stockOnHand,
  },
  sales_vat: {
    name: "ภาษีขาย",
    description: "ใบกำกับภาษีที่ร้านออกในเดือนภาษี ช่องตามแบบกรมสรรพากร",
    period: "month",
    rights: ["finance.view"],
    build: salesVat,
  },
  purchase_vat: {
    name: "ภาษีซื้อ",
    description: "ใบกำกับภาษีที่ได้รับในเดือนภาษี ช่องตามแบบกรมสรรพากร",
    period: "month",
    rights: ["finance.view", COST],
    build: purchaseVat,
  },
  daily_cash_flow: {
    name: "เงินสดประจำวัน",
    description: "ยอดยกมา เงินเข้า เงินออก เงินสดคงเหลือ และกำไรขั้นต้นของวัน",
    period: "day",
    rights: ["cash_drawer.view"],
    build: dailyCashFlow,
  },
  customer_deposits: {
    name: "มัดจำและเงินฝาก",
    description: "เงินที่ลูกค้าฝากไว้กับร้าน รับ หักค่ารถ คืน ริบ และยอดที่ยังถืออยู่",
    period: "range",
    rights: ["finance.view"],
    build: customerDeposits,
  },
};

/** A signed-in user's answer to "may you do this?" */
export type Can = (key: PermissionKey) => boolean;

const mayRead = (key: ReportKey, can: Can) => REPORTS[key].rights.every(can);

export const reportName = (key: ReportKey): string => REPORTS[key].name;

/** The reports this user may read. */
export function listReports(can: Can) {
  return (Object.keys(REPORTS) as ReportKey[])
    .filter((key) => mayRead(key, can))
    .map((key) => {
      const { name, description, period } = REPORTS[key];
      return { key, name, description, period };
    });
}

export async function buildReports(keys: ReportKey[], period: Period, can: Can) {
  const allowed = keys.filter((key) => mayRead(key, can));
  if (allowed.length === 0) throw httpError(403, "ไม่มีสิทธิ์ดูรายงานนี้");
  const [shop, dateFormat] = await Promise.all([getShop(), getSetting("date_format")]);
  const context: ReportContext = { period, shop, buddhist: dateFormat !== "gregorian", seesCost: can(COST) };

  // One after another: each reads a lot, and other screens need the database too
  const reports: Report[] = [];
  for (const key of allowed) reports.push(await REPORTS[key].build(context));
  return { shop, reports, refused: keys.filter((key) => !allowed.includes(key)) };
}

// ─── Sets ─────────────────────────────────────────────────────────────────────

const NAME_TAKEN = "มีชุดรายงานชื่อนี้อยู่แล้ว";

function saved<T>(action: Promise<T>): Promise<T> {
  return action.catch((err: { code?: string }) => {
    throw err.code === "P2002" ? httpError(409, NAME_TAKEN) : err.code === "P2025" ? httpError(404, "ไม่พบชุดรายงาน") : err;
  });
}

const setFields = { id: true, name: true, period: true, reports: true } as const;

export const listReportSets = () =>
  prisma.reportSet.findMany({ select: setFields, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });

export const createReportSet = (input: ReportSetInput) =>
  saved(prisma.reportSet.create({ data: input, select: setFields }));

export const updateReportSet = (id: string, input: ReportSetInput) =>
  saved(prisma.reportSet.update({ where: { id }, data: input, select: setFields }));

export const deleteReportSet = (id: string) => saved(prisma.reportSet.delete({ where: { id }, select: setFields }));
