"use client";

import { useState } from "react";
import FormModal from "@/components/FormModal";
import { apiFetch } from "@/lib/api";
import { alertError, confirmDelete, toastSuccess } from "@/lib/swal";
import SetForm from "./SetForm";
import type { ReportInfo, ReportSet } from "./types";
import { Button } from "@/components/ui";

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
            <Button onClick={() => setEditing(set)} variant="link" size="sm">แก้ไข</Button>
            <Button onClick={() => remove(set)} variant="dangerLink" size="sm">ลบ</Button>
          </li>
        ))}
      </ul>
      <Button onClick={() => setEditing(null)} className="mt-3">+ สร้างชุดใหม่</Button>
    </FormModal>
  );
}
