"use client";

import DateInput from "@/components/DateInput";
import MonthInput from "@/components/MonthInput";
import { formatDate, formatMonth, todayLocalISO } from "@/lib/format";
import { monthPeriod } from "./period";
import type { Period, ReportInfo, ReportSet } from "./types";

export const FIELD =
  "rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

interface FieldProps {
  label: string;
  /** A day (YYYY-MM-DD) or a month (YYYY-MM) */
  value: string;
  onChange: (value: string) => void;
}

/** A day up to today. While it is being typed the value stays as it was. */
function DateField({ label, value, onChange }: FieldProps) {
  return (
    <DateInput
      aria-label={label}
      value={value}
      max={todayLocalISO()}
      required
      compact
      onChange={(day) => day && onChange(day)}
      className={FIELD}
    />
  );
}

const MonthField = (props: FieldProps) => <MonthInput {...props} className={FIELD} />;

/** The day or month a set is printed for. */
export function SetPeriodField({ period, ...field }: Omit<FieldProps, "label"> & { period: ReportSet["period"] }) {
  return period === "day" ? <DateField label="วันที่ของชุด" {...field} /> : <MonthField label="เดือนของชุด" {...field} />;
}

export const describePick = (period: ReportSet["period"], pick: string): string =>
  period === "day" ? formatDate(pick) : formatMonth(pick);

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
