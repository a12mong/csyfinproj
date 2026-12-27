"use client";

import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { toastSuccess } from "@/lib/swal";
import { Pills } from "@/components/Tabs";
import type { ReportInfo, ReportSet } from "./types";
import { Button, IconButton, Input, Label, Notice } from "@/components/ui";

interface SetFormProps {
  /** Null when making a new one */
  set: ReportSet | null;
  reports: ReportInfo[];
  onSaved: () => void;
  onCancel: () => void;
}

const PERIODS = [
  { value: "day", label: "รายวัน" },
  { value: "month", label: "รายเดือน" },
];

export default function SetForm({ set, reports, onSaved, onCancel }: SetFormProps) {
  const [name, setName] = useState(set?.name ?? "");
  const [period, setPeriod] = useState<ReportSet["period"]>(set?.period ?? "day");
  const [chosen, setChosen] = useState<string[]>(set?.reports ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nameOf = (key: string) => reports.find((r) => r.key === key)?.name;
  const others = reports.filter((r) => !chosen.includes(r.key));

  function move(index: number, by: 1 | -1) {
    setChosen((keys) => {
      const next = [...keys];
      [next[index], next[index + by]] = [next[index + by]!, next[index]!];
      return next;
    });
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("กรุณาตั้งชื่อชุด");
    if (chosen.length === 0) return setError("กรุณาเลือกอย่างน้อยหนึ่งรายงาน");
    setBusy(true);
    setError(null);
    try {
      await apiFetch(set ? `/reports/sets/${set.id}` : "/reports/sets", {
        method: set ? "PUT" : "POST",
        body: JSON.stringify({ name: name.trim(), period, reports: chosen }),
      });
      toastSuccess("บันทึกชุดรายงานแล้ว");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกชุดรายงานไม่สำเร็จ");
      setBusy(false);
    }
  }


  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {error && (
        <Notice tone="error">{error}</Notice>
      )}
      <div>
        <Label htmlFor="set-name">ชื่อชุด</Label>
        <Input id="set-name" value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
      </div>

      <div>
        <p className="text-sm font-medium text-gray-700 mb-1">พิมพ์เป็น</p>
        <Pills tabs={PERIODS} value={period} onChange={(value) => setPeriod(value as ReportSet["period"])} />
      </div>

      <div>
        <p className="text-sm font-medium text-gray-700 mb-1">รายงานในชุด เรียงตามลำดับที่พิมพ์</p>
        <ol className="rounded-lg border border-gray-200 divide-y divide-gray-100">
          {chosen.length === 0 && <li className="px-3 py-3 text-sm text-gray-400">ยังไม่ได้เลือกรายงาน</li>}
          {chosen.map((key, i) => {
            const label = nameOf(key) ?? "รายงานที่บัญชีนี้ไม่มีสิทธิ์ดู";
            return (
              <li key={key} className="flex items-center gap-1 px-3 py-1.5 text-sm">
                <span className="flex-1 text-gray-900">
                  {i + 1}. {label}
                </span>
                <IconButton label={`เลื่อน${label}ขึ้น`} disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </IconButton>
                <IconButton label={`เลื่อน${label}ลง`} disabled={i === chosen.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </IconButton>
                <IconButton label={`เอา${label}ออก`} onClick={() => setChosen((keys) => keys.filter((k) => k !== key))}>
                  ✕
                </IconButton>
              </li>
            );
          })}
        </ol>
        {others.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {others.map((r) => (
              <Button key={r.key} size="sm" onClick={() => setChosen((keys) => [...keys, r.key])}>+ {r.name}</Button>
            ))}
          </div>
        )}
      </div>

      <div className="flex gap-3 pt-2 border-t border-gray-100">
        <Button onClick={onCancel}>ยกเลิก</Button>
        <Button type="submit" disabled={busy} variant="primary" size="lg" className="flex-1">
          {busy ? "กำลังบันทึก…" : "บันทึก"}
        </Button>
      </div>
    </form>
  );
}
