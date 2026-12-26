"use client";

import { useEffect, useState } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import PermissionGuard from "@/components/PermissionGuard";
import Select from "@/components/Select";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { toastSuccess, alertError } from "@/lib/swal";
import { ShopCard } from "./ShopCard";

interface SettingRow {
  key: string;
  label: string;
  description: string;
  value: string;
}

// Keys managed on this page (LINE OA is on the LINE settings page)
const SYSTEM_KEYS = [
  "wholesale_credit_days",
  "receipt_next_number",
  "date_format",
  "audit_retention_days",
  "customer_erasure_lock_years",
];

// Same limits as the API
const LIMITS: Record<string, { min: number; max: number; placeholder: string }> = {
  wholesale_credit_days: { min: 0, max: 365, placeholder: "30" },
  audit_retention_days: { min: 30, max: 3650, placeholder: "365" },
  customer_erasure_lock_years: { min: 1, max: 30, placeholder: "5" },
};

/** Chosen from a list, so what applies until someone saves it has to show */
const DEFAULTS: Record<string, string> = { date_format: "gregorian" };

export default function SystemSettingsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";
  const [settings, setSettings] = useState<SettingRow[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ data: SettingRow[] }>("/settings")
      .then((res) => {
        const rows = res.data.filter((s) => SYSTEM_KEYS.includes(s.key));
        setSettings(rows);
        setValues(Object.fromEntries(rows.map((r) => [r.key, r.value || (DEFAULTS[r.key] ?? "")])));
      })
      .catch((err) => setLoadError(err instanceof Error ? err.message : "โหลดการตั้งค่าไม่สำเร็จ"))
      .finally(() => setLoading(false));
  }, []);

  async function save(key: string) {
    setSavingKey(key);
    try {
      const res = await apiFetch<{ data: { value: string } }>(`/settings/${key}`, {
        method: "PUT",
        body: JSON.stringify({ value: values[key] ?? "" }),
      });
      setValues((prev) => ({ ...prev, [key]: res.data.value }));
      toastSuccess("บันทึกแล้ว");
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSavingKey(null);
    }
  }

  function inputFor(row: SettingRow) {
    const v = values[row.key] ?? "";
    const set = (val: string) => setValues((prev) => ({ ...prev, [row.key]: val }));

    if (row.key === "date_format") {
      return (
        <Select
          aria-label={row.label}
          value={v}
          onChange={(e) => set(e.target.value)}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:border-primary-500 focus:outline-none"
        >
          <option value="gregorian">ค.ศ. (เช่น 26/12/2026)</option>
          <option value="buddhist">พ.ศ. (เช่น 26/12/2569)</option>
        </Select>
      );
    }
    return (
      <input
        // Without limits it is not a number, such as the receipt number "69W-1456"
        type={LIMITS[row.key] ? "number" : "text"}
        {...(LIMITS[row.key] ?? { placeholder: "69W-0001", maxLength: 10 })}
        aria-label={row.label}
        value={v}
        onChange={(e) => set(e.target.value)}
        className="w-32 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none"
      />
    );
  }

  return (
    <PermissionGuard page="settings">
      <DashboardLayout>
        <div className="px-8 py-8 max-w-3xl">
          <div className="mb-6">
            <div className="flex items-center gap-2 text-sm text-gray-500 mb-1">
              <a href="/settings" className="hover:text-primary-600 transition-colors">
                ตั้งค่า
              </a>
              <span>/</span>
              <span className="text-gray-700 font-medium">ระบบ</span>
            </div>
            <h1 className="text-2xl font-bold text-gray-900">ตั้งค่าระบบ</h1>
            <p className="text-sm text-gray-500 mt-1">
              ข้อมูลร้าน การขายและใบเสร็จ วันที่ในเอกสาร และนโยบายการเก็บข้อมูล (PDPA)
            </p>
          </div>

          <ShopCard canEdit={isAdmin} />

          {loading ? (
            <div className="bg-white rounded-xl border border-gray-200 p-6 text-sm text-gray-400">
              กำลังโหลด…
            </div>
          ) : loadError ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{loadError}</div>
          ) : (
            <div className="space-y-4">
              {settings.map((row) => (
                <div
                  key={row.key}
                  className="bg-white rounded-xl border border-gray-200 p-5 flex flex-wrap items-center gap-4"
                >
                  <div className="flex-1 min-w-[240px]">
                    <p className="text-sm font-semibold text-gray-900">{row.label}</p>
                    <p className="text-xs text-gray-500 mt-0.5">{row.description}</p>
                  </div>
                  {inputFor(row)}
                  <button
                    onClick={() => save(row.key)}
                    disabled={!isAdmin || savingKey === row.key}
                    className="px-4 py-2 text-sm font-medium rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 transition-colors"
                  >
                    {savingKey === row.key ? "กำลังบันทึก…" : "บันทึก"}
                  </button>
                </div>
              ))}
              {!isAdmin && <p className="text-xs text-gray-500">เฉพาะ Admin เท่านั้นที่แก้การตั้งค่าได้</p>}
              <p className="text-sm text-gray-600">ยอดเงินแสดงสตางค์เสมอเมื่อมีเศษสตางค์</p>
              <p className="text-[11px] text-gray-400">audit log เก่ากว่ากำหนดจะถูกลบอัตโนมัติวันละครั้ง</p>
            </div>
          )}
        </div>
      </DashboardLayout>
    </PermissionGuard>
  );
}
