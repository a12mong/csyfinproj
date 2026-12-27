"use client";

import { useState, FormEvent } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { newPasswordError } from "./rules";
import { toastSuccess } from "@/lib/swal";
import { Button, Card, Input, Label, Notice, PageHeader } from "@/components/ui";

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
      <div className="px-8 py-6 max-w-lg">
        <PageHeader
          title="เปลี่ยนรหัสผ่าน"
          note={`บัญชี ${user?.email} · เครื่องอื่นที่เข้าสู่ระบบด้วยบัญชีนี้อยู่จะต้องเข้าสู่ระบบใหม่`}
          trail={hasPermission("settings", "canView") ? [{ href: "/settings", label: "ตั้งค่า" }] : []}
        />

        <Card>
          <form onSubmit={handleSubmit} className="space-y-4 p-5">
            {FIELDS.map(({ key, label, autoComplete }) => (
              <div key={key}>
                <Label htmlFor={`password-${key}`}>{label}</Label>
                <Input
                  id={`password-${key}`}
                  type="password"
                  required
                  autoComplete={autoComplete}
                  value={form[key]}
                  onChange={(e) => setForm((prev) => ({ ...prev, [key]: e.target.value }))}
                />
              </div>
            ))}

            {error && (
              <Notice tone="error">{error}</Notice>
            )}

            <Button type="submit" disabled={submitting} variant="primary">{submitting ? "กำลังบันทึก…" : "เปลี่ยนรหัสผ่าน"}</Button>
          </form>
        </Card>
      </div>
    </DashboardLayout>
  );
}
