"use client";

import { useState } from "react";
import Select from "@/components/Select";
import { FIELD, SetPeriodField, describePick } from "./PeriodPicker";
import { defaultPick, printReports, setPeriod } from "./period";
import type { ReportInfo, ReportSet } from "./types";

interface SetPrinterProps {
  sets: ReportSet[];
  /** The reports this user may read */
  reports: ReportInfo[];
  /** Null for who may not change the sets */
  onManage: (() => void) | null;
}

/** Pick a set and its day or month; one button prints all of it. */
export default function SetPrinter({ sets, reports, onManage }: SetPrinterProps) {
  const namesIn = (set: ReportSet) => set.reports.flatMap((key) => reports.find((r) => r.key === key)?.name ?? []);
  const [chosen, setChosen] = useState<string | null>(null);
  // Kept apart, so that going back to a daily set finds its day again
  const [picks, setPicks] = useState({ day: defaultPick("day"), month: defaultPick("month") });

  const set = sets.find((s) => s.id === chosen) ?? sets.find((s) => namesIn(s).length > 0) ?? sets[0];
  const manage = onManage && (
    <button type="button" onClick={onManage} className="font-medium text-primary-600 hover:underline">
      {set ? "จัดการชุด" : "สร้างชุดรายงาน"}
    </button>
  );
  if (!set) return manage && <p className="text-sm">{manage}</p>;

  const names = namesIn(set);
  const hidden = set.reports.length - names.length;
  const pick = picks[set.period];
  return (
    <div className="space-y-1 lg:text-right">
      <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 lg:justify-end">
        <Select aria-label="ชุดรายงาน" value={set.id} onChange={(e) => setChosen(e.target.value)} className={FIELD}>
          {sets.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <SetPeriodField
          period={set.period}
          value={pick}
          onChange={(value) => setPicks((old) => ({ ...old, [set.period]: value }))}
        />
        <button
          type="button"
          disabled={names.length === 0}
          aria-label={`พิมพ์${set.name} ${describePick(set.period, pick)}`}
          onClick={() => printReports(set.reports, setPeriod(set.period, pick))}
          className="px-4 py-1.5 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors shadow-sm whitespace-nowrap"
        >
          พิมพ์ทั้งชุด
        </button>
      </div>
      <p className="text-xs text-gray-500">
        {names.join(" · ")}
        {hidden > 0 && <span className="text-amber-700"> (อีก {hidden} รายงานบัญชีนี้ไม่มีสิทธิ์ดู จึงไม่พิมพ์)</span>}
        {manage && <span className="ml-3">{manage}</span>}
      </p>
    </div>
  );
}
