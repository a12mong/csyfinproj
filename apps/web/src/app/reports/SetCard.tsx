"use client";

import { useState } from "react";
import { DateField, MonthField, describePick } from "./PeriodPicker";
import { defaultPick, printReports, setPeriod } from "./period";
import type { ReportInfo, ReportSet } from "./types";

interface SetCardProps {
  set: ReportSet;
  /** The reports this user may read */
  reports: ReportInfo[];
  canEdit: boolean;
  onEdit: () => void;
  onDelete: () => void;
}

/** A saved set: pick the day or month, one button prints all of it. */
export default function SetCard({ set, reports, canEdit, onEdit, onDelete }: SetCardProps) {
  const [pick, setPick] = useState(() => defaultPick(set.period));
  const names = set.reports.flatMap((key) => reports.find((r) => r.key === key)?.name ?? []);
  const hidden = set.reports.length - names.length;
  const field = { id: `set-${set.id}`, value: pick, onChange: setPick };

  return (
    <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 flex flex-col gap-4">
      <div className="flex items-start gap-3">
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-gray-900">{set.name}</h3>
          <p className="text-xs text-gray-500 mt-1">{names.join(" · ")}</p>
          {hidden > 0 && (
            <p className="text-xs text-amber-700 mt-1">อีก {hidden} รายงานบัญชีนี้ไม่มีสิทธิ์ดู จึงไม่พิมพ์รวมมาด้วย</p>
          )}
        </div>
        {canEdit && (
          <div className="flex gap-3 text-xs">
            <button type="button" onClick={onEdit} className="text-primary-600 hover:text-primary-700">
              แก้ไข
            </button>
            <button type="button" onClick={onDelete} className="text-red-600 hover:text-red-700">
              ลบ
            </button>
          </div>
        )}
      </div>
      <div className="mt-auto flex flex-wrap items-end gap-3">
        {set.period === "day" ? <DateField label="วันที่" {...field} /> : <MonthField label="เดือน" {...field} />}
        <button
          type="button"
          disabled={names.length === 0}
          onClick={() => printReports(set.reports, setPeriod(set.period, pick))}
          aria-label={`พิมพ์${set.name} ${describePick(set.period, pick)}`}
          className="px-5 py-2 text-sm font-medium rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 transition-colors"
        >
          พิมพ์ทั้งชุด
        </button>
      </div>
    </section>
  );
}
