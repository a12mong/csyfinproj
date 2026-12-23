"use client";

import { useState, FormEvent } from "react";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { newPasswordError } from "./rules";
import { toastSuccess } from "@/lib/swal";

const EMPTY = { current: "", next: "", repeat: "" };

const FIELDS: Array<{ key: keyof typeof EMPTY; label: string; autoComplete: string }> = [
  { key: "current", label: "รหัสผ่านปัจจุบัน", autoComplete: "current-password" },
  { key: "next", label: "รหัสผ่านใหม่ (อย่างน้อย 8 ตัวอักษร)", autoComplete: "new-password" },
  { key: "repeat", label: "รหัสผ่านใหม่อีกครั้ง", autoComplete: "new-password" },
];

/** One's own password: open to everyone who is signed in, whatever their rights. */
export default function ChangePasswordPage() {
  const { user, hasPermission } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    const invalid = newPasswordError(form.next, form.repeat);
    setError(invalid);
    if (invalid) return;
    setSubmitting(true);
    try {
      await apiFetch("/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ current_password: form.current, new_password: form.next }),
      });
      setForm(EMPTY);
      toastSuccess("เปลี่ยนรหัสผ่านแล้ว");
    } catch (err) {
      setError(err instanceof Error ? err.message : "เปลี่ยนรหัสผ่านไม่สำเร็จ");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <DashboardLayout>
      <div className="px-8 py-8 max-w-lg">
        {hasPermission("settings", "canView") && (
          <div className="flex items-center gap-2 text-sm text-gray-500 mb-1">
            <Link href="/settings" className="hover:text-primary-600 transition-colors">ตั้งค่า</Link>
            <span>/</span>
            <span className="text-gray-700 font-medium">เปลี่ยนรหัสผ่าน</span>
          </div>
        )}
        <h1 className="text-2xl font-bold text-gray-900">เปลี่ยนรหัสผ่าน</h1>
        <p className="text-sm text-gray-500 mt-1 mb-6">
          บัญชี {user?.email} · เครื่องอื่นที่เข้าสู่ระบบด้วยบัญชีนี้อยู่จะต้องเข้าสู่ระบบใหม่
        </p>

        <form onSubmit={handleSubmit} className="bg-white rounded-xl border border-gray-200 p-5 space-y-4">
          {FIELDS.map(({ key, label, autoComplete }) => (
            <div key={key}>
              <label htmlFor={`password-${key}`} className="block text-sm font-medium text-gray-700 mb-1">
                {label}
              </label>
              <input
                id={`password-${key}`}
                type="password"
                required
                autoComplete={autoComplete}
                value={form[key]}
                onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
                className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
            </div>
          ))}

          {error && (
            <div className="rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 transition-colors"
          >
            {submitting ? "กำลังบันทึก…" : "เปลี่ยนรหัสผ่าน"}
          </button>
        </form>
      </div>
    </DashboardLayout>
  );
}
