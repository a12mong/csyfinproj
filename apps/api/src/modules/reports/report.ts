import { BIKE_LABELS, bikeCells, type BikeFields } from "../../lib/bike.js";
import type { DateWriter } from "../../lib/dates.js";
import type { Shop } from "../../lib/shop.js";

// A report is built once, as text ready to read, and drawn twice: by print.ts on
// paper and by the web on screen. Both therefore always show the same figures.

export const REPORT_KEYS = [
  "stock_movement",
  "stock_on_hand",
  "sales_vat",
  "purchase_vat",
  "daily_cash_flow",
  "customer_deposits",
] as const;
export type ReportKey = (typeof REPORT_KEYS)[number];

export interface Column {
  label: string;
  /** Share of the sheet's width */
  width: number;
  align?: "left" | "right" | "center";
  /** Neighbours with the same group get a shared heading above their own */
  group?: string;
}

export type Row =
  /** A line break in a cell starts a next line there */
  | { kind: "line"; cells: string[] }
  /** Heads the lines below it, up to the next group */
  | { kind: "group"; text: string }
  /** The label spans the first columns; the cells fill the last ones */
  | { kind: "total"; label: string; cells: string[] };

/** One table with its own heading. Always starts on a new page. */
export interface Sheet {
  title: string;
  /** Short name among the sheets of its report, for the pills on screen */
  tab?: string;
  /** What days it covers, in words */
  period: string;
  /** Heading lines a report must carry, e.g. the shop's tax ID on a VAT report */
  heading?: string[];
  orientation: "portrait" | "landscape";
  columns: Column[];
  rows: Row[];
  /** Said in place of the rows when there are none */
  empty: string;
  summary?: Array<{ label: string; value: string }>;
  footnotes?: string[];
}

export interface Report {
  key: ReportKey;
  title: string;
  sheets: Sheet[];
  /** What to look at before relying on the figures. Shown on screen, never printed. */
  checks: string[];
}

/** Both days inclusive, as date-only values (UTC midnight). */
export interface Period {
  from: Date;
  to: Date;
}

export interface ReportContext {
  period: Period;
  shop: Shop;
  dates: DateWriter;
  /** Whether the reader may see cost prices, and so profit */
  seesCost: boolean;
}

/** The motorcycle's columns, side by side in every report that lists any. The widths are in the order of the labels. */
export const bikeColumns = (...widths: [number, number, number, number]): Column[] =>
  BIKE_LABELS.map((label, i) => ({ label, width: widths[i]! }));
/** What stands in them: the name of the model with the supplier's code, which the shop knows it by */
export const bikeOnReport = (bike: BikeFields | null | undefined): string[] =>
  bike ? bikeCells(bike, [bike.model, bike.modelVersion].filter(Boolean).join(" ")) : BIKE_LABELS.map(() => "-");

/** Columns and cells with the hidden ones taken out. */
export function visible<T>(items: Array<T | false>): T[] {
  return items.filter((item): item is T => item !== false);
}
