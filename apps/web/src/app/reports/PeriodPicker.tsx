"use client";

import { formatDateFull, getFormatConfig, todayLocalISO } from "@/lib/format";
import { monthPeriod } from "./period";
import type { Period, ReportInfo } from "./types";

const INPUT =
  "rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2026, i, 15)).toLocaleDateString("th-TH", { month: "long", timeZone: "UTC" })
);
const YEARS_BACK = 7;

interface DateFieldProps {
  id: string;
  label: string;
  value: string;
  onChange: (day: string) => void;
}

/** A day up to today. While it is being typed the value stays as it was. */
export function DateField({ id, label, value, onChange }: DateFieldProps) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-gray-500 mb-1">
        {label}
      </label>
      <input
        id={id}
        type="date"
        value={value}
        max={todayLocalISO()}
        onChange={(e) => e.target.value && onChange(e.target.value)}
        className={INPUT}
      />
    </div>
  );
}

interface MonthFieldProps {
  id: string;
  label: string;
  /** YYYY-MM */
  value: string;
  onChange: (month: string) => void;
}

/** Two lists, because not every browser draws a month input. */
export function MonthField({ id, label, value, onChange }: MonthFieldProps) {
  const [year, month] = value.split("-") as [string, string];
  const thisYear = Number(todayLocalISO().slice(0, 4));
  const years = Array.from({ length: YEARS_BACK + 1 }, (_, i) => String(thisYear - i));
  const era = getFormatConfig().dateFormat === "gregorian" ? 0 : 543;
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-gray-500 mb-1">
        {label}
      </label>
      <div className="flex gap-2">
        <select id={id} value={month} onChange={(e) => onChange(`${year}-${e.target.value}`)} className={INPUT}>
          {MONTHS.map((name, i) => (
            <option key={name} value={String(i + 1).padStart(2, "0")}>
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="ปี"
          value={year}
          onChange={(e) => onChange(`${e.target.value}-${month}`)}
          className={INPUT}
        >
          {years.map((y) => (
            <option key={y} value={y}>
              {Number(y) + era}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

interface PeriodPickerProps {
  kind: ReportInfo["period"];
  period: Period;
  onChange: (period: Period) => void;
}

/** The days of one report, asked for in the way that fits it. */
export default function PeriodPicker({ kind, period, onChange }: PeriodPickerProps) {
  if (kind === "month") {
    return (
      <MonthField
        id="report-month"
        label="เดือนภาษี"
        value={period.to.slice(0, 7)}
        onChange={(month) => onChange(monthPeriod(month))}
      />
    );
  }
  if (kind === "range") {
    return (
      <div className="flex flex-wrap gap-3">
        <DateField
          id="report-from"
          label="ตั้งแต่วันที่"
          value={period.from}
          onChange={(from) => onChange({ from, to: from > period.to ? from : period.to })}
        />
        <DateField
          id="report-to"
          label="ถึงวันที่"
          value={period.to}
          onChange={(to) => onChange({ from: to < period.from ? to : period.from, to })}
        />
      </div>
    );
  }
  return (
    <DateField
      id="report-day"
      label={kind === "until" ? "ณ วันที่" : "วันที่"}
      value={period.to}
      onChange={(day) => onChange({ from: day, to: day })}
    />
  );
}

export const describePick = (period: "day" | "month", pick: string): string => {
  if (period === "day") return formatDateFull(pick);
  const [year, month] = pick.split("-").map(Number) as [number, number];
  return `${MONTHS[month - 1]} ${year + (getFormatConfig().dateFormat === "gregorian" ? 0 : 543)}`;
};
