import { API_BASE_URL } from "@/lib/api";
import { todayLocalISO } from "@/lib/format";
import type { Period, ReportInfo, ReportSet } from "./types";

/** A month as YYYY-MM; `offset` months away from the given one. */
export function shiftMonth(month: string, offset: number): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(year, number - 1 + offset, 1)).toISOString().slice(0, 7);
}

const lastDayOf = (month: string) => {
  const nextMonth = new Date(`${shiftMonth(month, 1)}-01T00:00:00Z`);
  return new Date(nextMonth.getTime() - 86_400_000).toISOString().slice(0, 10);
};

/** The whole month, or up to today while it is still running. */
export function monthPeriod(month: string): Period {
  const today = todayLocalISO();
  const last = lastDayOf(month);
  return { from: `${month}-01`, to: last < today ? last : today };
}

/**
 * The month a monthly set is most likely wanted for: the one before while the
 * shop is still preparing its VAT return (due by the 15th), then this one.
 */
export function defaultMonth(): string {
  const today = todayLocalISO();
  const month = today.slice(0, 7);
  return Number(today.slice(8)) <= 15 ? shiftMonth(month, -1) : month;
}

/** What a set starts with: a day (YYYY-MM-DD) or a month (YYYY-MM). */
export const defaultPick = (period: ReportSet["period"]) => (period === "day" ? todayLocalISO() : defaultMonth());

export const setPeriod = (period: ReportSet["period"], pick: string): Period =>
  period === "day" ? { from: pick, to: pick } : monthPeriod(pick);

export function defaultPeriod(kind: ReportInfo["period"]): Period {
  const today = todayLocalISO();
  if (kind === "month") return monthPeriod(defaultMonth());
  return { from: kind === "range" ? `${today.slice(0, 7)}-01` : today, to: today };
}

/** Opens one page with all the reports and the print dialog on top. */
export function printReports(reports: string[], { from, to }: Period) {
  const query = new URLSearchParams({ reports: reports.join(","), from, to, now: "1" });
  window.open(`${API_BASE_URL}/reports/print?${query}`, "_blank");
}
