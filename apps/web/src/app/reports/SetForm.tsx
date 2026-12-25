"use client";

import { useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { toastSuccess } from "@/lib/swal";
import type { ReportInfo, ReportSet } from "./types";

interface SetFormProps {
  /** Null when making a new one */
  set: ReportSet | null;
  reports: ReportInfo[];
  onSaved: () => void;
  onCancel: () => void;
}

const PERIODS = [
  { value: "day", label: "รายวัน", hint: "เลือกวันที่ตอนพิมพ์" },
  { value: "month", label: "รายเดือน", hint: "เลือกเดือนตอนพิมพ์" },
] as const;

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

  const small = "px-2 py-1 text-xs rounded border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40";

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      <div>
        <label htmlFor="set-name" className="block text-sm font-medium text-gray-700 mb-1">
          ชื่อชุด
        </label>
        <input
          id="set-name"
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        />
      </div>

      <fieldset>
        <legend className="block text-sm font-medium text-gray-700 mb-1">พิมพ์เป็น</legend>
        <div className="flex gap-6">
          {PERIODS.map((p) => (
            <label key={p.value} className="flex items-center gap-2 text-sm text-gray-700">
              <input type="radio" name="set-period" checked={period === p.value} onChange={() => setPeriod(p.value)} />
              {p.label} <span className="text-xs text-gray-400">{p.hint}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div>
        <p className="text-sm font-medium text-gray-700 mb-1">รายงานในชุด เรียงตามลำดับที่พิมพ์</p>
        <ol className="rounded-lg border border-gray-200 divide-y divide-gray-100">
          {chosen.length === 0 && <li className="px-3 py-3 text-sm text-gray-400">ยังไม่ได้เลือกรายงาน</li>}
          {chosen.map((key, i) => {
            const label = nameOf(key) ?? "รายงานที่บัญชีนี้ไม่มีสิทธิ์ดู";
            return (
              <li key={key} className="flex items-center gap-2 px-3 py-2 text-sm">
                <span className="flex-1 text-gray-900">
                  {i + 1}. {label}
                </span>
                <button type="button" aria-label={`เลื่อน${label}ขึ้น`} disabled={i === 0} onClick={() => move(i, -1)} className={small}>
                  ขึ้น
                </button>
                <button
                  type="button"
                  aria-label={`เลื่อน${label}ลง`}
                  disabled={i === chosen.length - 1}
                  onClick={() => move(i, 1)}
                  className={small}
                >
                  ลง
                </button>
                <button
                  type="button"
                  aria-label={`เอา${label}ออก`}
                  onClick={() => setChosen((keys) => keys.filter((k) => k !== key))}
                  className={small}
                >
                  เอาออก
                </button>
              </li>
            );
          })}
        </ol>
        {others.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2">
            {others.map((r) => (
              <button
                key={r.key}
                type="button"
                onClick={() => setChosen((keys) => [...keys, r.key])}
                className="px-3 py-1.5 text-xs font-medium rounded-full border border-primary-500 text-primary-700 hover:bg-primary-50"
              >
                + {r.name}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="flex gap-3 pt-2 border-t border-gray-100">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
        >
          ยกเลิก
        </button>
        <button
          type="submit"
          disabled={busy}
          className="flex-1 px-5 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
        >
          {busy ? "กำลังบันทึก…" : "บันทึก"}
        </button>
      </div>
    </form>
  );
}
