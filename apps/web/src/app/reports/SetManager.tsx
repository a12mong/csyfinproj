"use client";

import { useState } from "react";
import FormModal from "@/components/FormModal";
import { apiFetch } from "@/lib/api";
import { alertError, confirmDelete, toastSuccess } from "@/lib/swal";
import SetForm from "./SetForm";
import type { ReportInfo, ReportSet } from "./types";

interface SetManagerProps {
  sets: ReportSet[];
  reports: ReportInfo[];
  onChanged: () => Promise<void>;
  onClose: () => void;
}

/** The list of sets, and the form for one of them in its place. */
export default function SetManager({ sets, reports, onChanged, onClose }: SetManagerProps) {
  // Undefined = the list, null = a new set
  const [editing, setEditing] = useState<ReportSet | null | undefined>(sets.length === 0 ? null : undefined);
  const nameOf = (key: string) => reports.find((r) => r.key === key)?.name ?? "รายงานที่ไม่มีสิทธิ์ดู";

  async function remove(set: ReportSet) {
    if (!(await confirmDelete(set.name))) return;
    try {
      await apiFetch(`/reports/sets/${set.id}`, { method: "DELETE" });
      toastSuccess("ลบชุดรายงานแล้ว");
      await onChanged();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ลบชุดรายงานไม่สำเร็จ");
    }
  }

  if (editing !== undefined) {
    return (
      <FormModal open onClose={onClose} title={editing ? "แก้ไขชุดรายงาน" : "สร้างชุดรายงาน"}>
        <SetForm
          set={editing}
          reports={reports}
          onSaved={async () => {
            await onChanged();
            setEditing(undefined);
          }}
          onCancel={() => (sets.length === 0 ? onClose() : setEditing(undefined))}
        />
      </FormModal>
    );
  }
  return (
    <FormModal open onClose={onClose} title="ชุดรายงาน">
      <ul className="-mt-2 divide-y divide-gray-100">
        {sets.map((set) => (
          <li key={set.id} className="flex items-center gap-4 py-2.5">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-gray-900">
                {set.name}
                <span className="ml-2 text-xs font-normal text-gray-500">{set.period === "day" ? "รายวัน" : "รายเดือน"}</span>
              </p>
              <p className="text-xs text-gray-500">{set.reports.map(nameOf).join(" · ")}</p>
            </div>
            <button type="button" onClick={() => setEditing(set)} className="text-xs font-medium text-primary-600 hover:underline">
              แก้ไข
            </button>
            <button type="button" onClick={() => remove(set)} className="text-xs font-medium text-red-600 hover:underline">
              ลบ
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => setEditing(null)}
        className="mt-3 px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
      >
        + สร้างชุดใหม่
      </button>
    </FormModal>
  );
}
