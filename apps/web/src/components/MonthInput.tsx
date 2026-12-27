"use client";

import Select from "@/components/Select";
import { filterClass } from "@/components/ui";
import { MONTHS, todayLocalISO } from "@/lib/format";

const YEARS_BACK = 7;

/**
 * A month up to this one, YYYY-MM, as two lists: not every browser draws a native
 * month input, and those that do follow the device's calendar.
 */
export default function MonthInput({
  label,
  value,
  onChange,
  className = filterClass,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const [year, month] = value.split("-") as [string, string];
  const thisMonth = todayLocalISO().slice(0, 7);
  const thisYear = Number(thisMonth.slice(0, 4));
  const pick = (next: string) => onChange(next > thisMonth ? thisMonth : next);
  return (
    <>
      <Select aria-label={label} value={month} onChange={(e) => pick(`${year}-${e.target.value}`)} className={className}>
        {MONTHS.map((name, i) => {
          const number = String(i + 1).padStart(2, "0");
          return (
            <option key={name} value={number} disabled={`${year}-${number}` > thisMonth}>
              {name}
            </option>
          );
        })}
      </Select>
      <Select aria-label="ปี ค.ศ." value={year} onChange={(e) => pick(`${e.target.value}-${month}`)} className={className}>
        {Array.from({ length: YEARS_BACK + 1 }, (_, i) => thisYear - i).map((y) => (
          <option key={y} value={y}>
            {y}
          </option>
        ))}
      </Select>
    </>
  );
}
