"use client";

import Select from "@/components/Select";
import { formatDateFull, getFormatConfig, todayLocalISO } from "@/lib/format";
import { monthPeriod } from "./period";
import type { Period, ReportInfo, ReportSet } from "./types";

export const FIELD =
  "rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

const MONTHS = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2026, i, 15)).toLocaleDateString("th-TH", { month: "long", timeZone: "UTC" })
);
const YEARS_BACK = 7;

interface FieldProps {
  label: string;
  /** A day (YYYY-MM-DD) or a month (YYYY-MM) */
  value: string;
  onChange: (value: string) => void;
}

/** A day up to today. While it is being typed the value stays as it was. */
function DateField({ label, value, onChange }: FieldProps) {
  return (
    <input
      type="date"
      aria-label={label}
      value={value}
      max={todayLocalISO()}
      onChange={(e) => e.target.value && onChange(e.target.value)}
      className={FIELD}
    />
  );
}

const yearLabel = (year: number) => year + (getFormatConfig().dateFormat === "gregorian" ? 0 : 543);

/** Two lists, because not every browser draws a month input. */
function MonthField({ label, value, onChange }: FieldProps) {
  const [year, month] = value.split("-") as [string, string];
  const thisYear = Number(todayLocalISO().slice(0, 4));
  return (
    <>
      <Select aria-label={label} value={month} onChange={(e) => onChange(`${year}-${e.target.value}`)} className={FIELD}>
        {MONTHS.map((name, i) => (
          <option key={name} value={String(i + 1).padStart(2, "0")}>
            {name}
          </option>
        ))}
      </Select>
      <Select aria-label="ปี" value={year} onChange={(e) => onChange(`${e.target.value}-${month}`)} className={FIELD}>
        {Array.from({ length: YEARS_BACK + 1 }, (_, i) => thisYear - i).map((y) => (
          <option key={y} value={y}>
            {yearLabel(y)}
          </option>
        ))}
      </Select>
    </>
  );
}

/** The day or month a set is printed for. */
export function SetPeriodField({ period, ...field }: Omit<FieldProps, "label"> & { period: ReportSet["period"] }) {
  return period === "day" ? <DateField label="วันที่ของชุด" {...field} /> : <MonthField label="เดือนของชุด" {...field} />;
}

export const describePick = (period: ReportSet["period"], pick: string): string => {
  if (period === "day") return formatDateFull(pick);
  const [year, month] = pick.split("-").map(Number) as [number, number];
  return `${MONTHS[month - 1]} ${yearLabel(year)}`;
};

interface PeriodPickerProps {
  kind: ReportInfo["period"];
  period: Period;
  onChange: (period: Period) => void;
}

/** The days of one report, asked for in the way that fits it. */
export default function PeriodPicker({ kind, period, onChange }: PeriodPickerProps) {
  const { from, to } = period;
  if (kind === "month") {
    return <MonthField label="เดือนภาษี" value={to.slice(0, 7)} onChange={(month) => onChange(monthPeriod(month))} />;
  }
  if (kind === "range") {
    return (
      <>
        <DateField label="ตั้งแต่วันที่" value={from} onChange={(day) => onChange({ from: day, to: day > to ? day : to })} />
        <span className="text-sm text-gray-500">ถึง</span>
        <DateField label="ถึงวันที่" value={to} onChange={(day) => onChange({ from: day < from ? day : from, to: day })} />
      </>
    );
  }
  return (
    <>
      {kind === "until" && <span className="text-sm text-gray-500 whitespace-nowrap">ณ วันที่</span>}
      <DateField
        label={kind === "until" ? "ณ วันที่" : "วันที่"}
        value={to}
        onChange={(day) => onChange({ from: day, to: day })}
      />
    </>
  );
}
