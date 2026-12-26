"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { SavedLateFeeTerms } from "@csyfinproj/shared";
import DashboardLayout from "@/components/DashboardLayout";
import DateInput from "@/components/DateInput";
import LateFeeFields, { fromLateFeeForm, lateFeeError, toLateFeeForm } from "@/components/LateFeeFields";
import PermissionGuard from "@/components/PermissionGuard";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatDate, todayLocalISO } from "@/lib/format";
import { alertError, confirm, toastSuccess } from "@/lib/swal";

interface DefaultLateFee {
  terms: SavedLateFeeTerms | null;
  contracts_without: number;
}

export default function LateFeeSettingsPage() {
  const { hasAction } = useAuth();
  const canManage = hasAction("contracts", "late_fee");
  const [saved, setSaved] = useState<DefaultLateFee | null>(null);
  const [form, setForm] = useState(() => toLateFeeForm(null));
  const [from, setFrom] = useState(todayLocalISO());
  const [busy, setBusy] = useState(false);

  const show = useCallback((data: DefaultLateFee) => {
    setSaved(data);
    setForm(toLateFeeForm(data.terms));
  }, []);

  useEffect(() => {
    apiFetch<{ data: DefaultLateFee }>("/late-fees/default")
      .then((res) => show(res.data))
      .catch((err) => alertError(err instanceof Error ? err.message : "โหลดการตั้งค่าไม่สำเร็จ"));
  }, [show]);

  const error = lateFeeError(form);
  const unsaved =
    saved !== null && JSON.stringify(form) !== JSON.stringify(toLateFeeForm(saved.terms));

  async function save() {
    setBusy(true);
    try {
      const res = await apiFetch<{ data: DefaultLateFee }>("/late-fees/default", {
        method: "PUT",
        body: JSON.stringify({ terms: fromLateFeeForm(form) }),
      });
      show(res.data);
      toastSuccess("บันทึกค่าปรับแล้ว");
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  async function applyToExisting() {
    if (!saved?.terms) return;
    const ok = await confirm({
      title: `ใช้ค่าปรับกับสัญญาเดิม ${saved.contracts_without} สัญญา?`,
      text: `คิด ${saved.terms.text} เฉพาะงวดที่ครบกำหนดตั้งแต่ ${formatDate(from)} ใช้เมื่อสัญญาที่ลูกค้าเซ็นมีข้อตกลงค่าปรับนี้อยู่แล้วเท่านั้น`,
      confirmText: "ใช้กับสัญญาเดิม",
      icon: "warning",
    });
    if (!ok) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ data: { updated: number } }>("/late-fees/apply-default", {
        method: "POST",
        body: JSON.stringify({ from }),
      });
      toastSuccess(`ตั้งค่าปรับให้ ${res.data.updated} สัญญาแล้ว`);
      show((await apiFetch<{ data: DefaultLateFee }>("/late-fees/default")).data);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ตั้งค่าไม่สำเร็จ");
    } finally {
      setBusy(false);
    }
  }

  return (
    <PermissionGuard page="settings">
      <DashboardLayout>
        <div className="px-8 py-8 max-w-3xl">
          <div className="flex items-center gap-2 text-sm text-gray-500 mb-1">
            <Link href="/settings" className="hover:text-primary-600 transition-colors">ตั้งค่า</Link>
            <span>/</span>
            <span className="text-gray-700 font-medium">ค่าปรับ</span>
          </div>
          <h1 className="text-2xl font-bold text-gray-900">ตั้งค่าค่าปรับชำระล่าช้า</h1>
          <p className="text-sm text-gray-500 mt-1 mb-6">
            เป็นค่าเริ่มต้นของสัญญาใหม่ และแก้เฉพาะสัญญาได้ตอนสร้างสัญญา
          </p>

          {!saved ? (
            <div className="bg-white rounded-xl border border-gray-200 p-6 text-sm text-gray-400">กำลังโหลด…</div>
          ) : (
            <div className="space-y-4">
              <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
                <LateFeeFields form={form} onChange={setForm} />
                <button
                  type="button"
                  onClick={save}
                  disabled={!canManage || busy || error !== null || !unsaved}
                  className="px-4 py-2 text-sm font-medium rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 transition-colors"
                >
                  บันทึก
                </button>
                {!canManage && <p className="text-xs text-gray-500">บัญชีนี้ไม่มีสิทธิ์ตั้งค่าปรับ</p>}
              </div>

              <div className="bg-white rounded-xl border border-gray-200 p-5 space-y-3">
                <h2 className="text-sm font-semibold text-gray-900">สัญญาเดิมที่ยังไม่มีค่าปรับ</h2>
                <p className="text-sm text-gray-600">
                  มี {saved.contracts_without} สัญญาที่กำลังผ่อนอยู่และยังไม่ได้ตั้งค่าปรับ (ไม่รวมสัญญาที่กำหนดว่าไม่คิดค่าปรับ)
                  รวมสัญญาที่นำเข้าจาก Excel
                </p>
                <div className="flex flex-wrap items-end gap-3">
                  <div>
                    <label htmlFor="late-fee-from" className="block text-sm text-gray-700 mb-1">
                      คิดกับงวดที่ครบกำหนดตั้งแต่
                    </label>
                    <DateInput
                      id="late-fee-from"
                      required
                      compact
                      value={from}
                      onChange={setFrom}
                      className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={applyToExisting}
                    disabled={!canManage || busy || !saved.terms || unsaved || !from || saved.contracts_without === 0}
                    className="px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-50 transition-colors"
                  >
                    ใช้ค่าที่บันทึกไว้กับสัญญาเหล่านี้
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </DashboardLayout>
    </PermissionGuard>
  );
}
