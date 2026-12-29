"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import PermissionGuard from "@/components/PermissionGuard";
import { Badge, Button, Card, Field, Input, Notice, PageHeader } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { messageOf } from "@/lib/bikeReceiving";
import { alertError, confirmDelete, toastSuccess } from "@/lib/swal";
import type { AdjustmentCategory } from "@/lib/taxInvoices";

type Fields = Pick<AdjustmentCategory, "name" | "active" | "is_default">;
const PATH = "/invoice-categories";

/** What adjustments of tax invoices are booked under in the reports, named by the shop. */
export default function InvoiceCategoriesPage() {
  const canManage = useAuth().hasAction("finance", "adjust_invoice");
  const [categories, setCategories] = useState<AdjustmentCategory[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Its name is being typed */
  const [naming, setNaming] = useState<AdjustmentCategory | "new" | null>(null);

  const load = useCallback(async () => {
    try {
      setCategories((await apiFetch<{ data: AdjustmentCategory[] }>(PATH)).data);
      setError(null);
    } catch (err) {
      setError(messageOf(err, "โหลดหมวดไม่สำเร็จ"));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(action: () => Promise<unknown>, done: string) {
    if (busy) return;
    setBusy(true);
    try {
      await action();
      toastSuccess(done);
    } catch (err) {
      alertError(messageOf(err, "บันทึกไม่สำเร็จ"));
    } finally {
      setBusy(false);
      void load();
    }
  }
  const update = ({ id, name, active, is_default }: AdjustmentCategory, fields: Partial<Fields>, done: string) =>
    run(() => apiFetch(`${PATH}/${id}`, { method: "PUT", body: JSON.stringify({ name, active, is_default, ...fields }) }), done);
  const remove = async (category: AdjustmentCategory) => {
    if (await confirmDelete(category.name)) await run(() => apiFetch(`${PATH}/${category.id}`, { method: "DELETE" }), "ลบหมวดแล้ว");
  };

  return (
    <PermissionGuard page="finance">
      <DashboardLayout>
        <div className="max-w-3xl px-4 py-6 sm:px-8">
          <PageHeader
            title="หมวดการปรับยอดใบกำกับภาษีขาย"
            note="ทุกครั้งที่ปรับยอดต้องเลือกหมวด รายงานแยกยอดที่ปรับตามหมวดเหล่านี้"
            trail={[
              { href: "/settings", label: "ตั้งค่า" },
              { href: "/tax-invoices", label: "ใบกำกับภาษีขาย" },
            ]}
            here="หมวดการปรับยอด"
          >
            {canManage && (
              <Button variant="primary" onClick={() => setNaming("new")}>
                + เพิ่มหมวด
              </Button>
            )}
          </PageHeader>

          {error && <Notice tone="error" className="mb-4">{error}</Notice>}
          {!canManage && <p className="mb-4 text-sm text-gray-500">บัญชีนี้ดูหมวดได้ แต่ไม่มีสิทธิ์ปรับยอดใบกำกับจึงแก้หมวดไม่ได้</p>}
          {!categories && !error && <Card className="p-6 text-sm text-gray-400">กำลังโหลด…</Card>}
          {categories && (
            <Card>
              <ul className="divide-y divide-gray-100">
                {categories.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-gray-900">
                        {c.name}
                        {c.is_default && <Badge tone="green">หมวดเริ่มต้น</Badge>}
                        {!c.active && <Badge>ปิดใช้</Badge>}
                      </p>
                      <p className="mt-0.5 text-xs text-gray-500">{c.used > 0 ? `ใช้แล้ว ${c.used} รายการ` : "ยังไม่เคยใช้"}</p>
                    </div>
                    {canManage && (
                      <div className="flex flex-wrap items-center gap-4">
                        <Button variant="link" size="sm" disabled={busy} onClick={() => setNaming(c)}>
                          แก้ชื่อ
                        </Button>
                        {!c.is_default && c.active && (
                          <Button variant="link" size="sm" disabled={busy} onClick={() => update(c, { is_default: true }, `ตั้ง "${c.name}" เป็นหมวดเริ่มต้นแล้ว`)}>
                            ตั้งเป็นหมวดเริ่มต้น
                          </Button>
                        )}
                        {!c.is_default && (
                          <Button variant="quietLink" size="sm" disabled={busy} onClick={() => update(c, { active: !c.active }, c.active ? "ปิดใช้หมวดแล้ว" : "เปิดใช้หมวดแล้ว")}>
                            {c.active ? "ปิดใช้" : "เปิดใช้"}
                          </Button>
                        )}
                        {!c.is_default && c.used === 0 && (
                          <Button variant="dangerLink" size="sm" disabled={busy} onClick={() => remove(c)}>
                            ลบ
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <p className="mt-3 text-xs text-gray-500">แก้ชื่อหมวดแล้ว รายการเดิมในหมวดนั้นเปลี่ยนชื่อตาม หมวดที่ใช้ไปแล้วลบไม่ได้ แต่ปิดใช้ได้</p>
        </div>

        {naming && (
          <NameDialog
            category={naming === "new" ? null : naming}
            onClose={() => setNaming(null)}
            onSaved={(done) => {
              setNaming(null);
              toastSuccess(done);
              void load();
            }}
          />
        )}
      </DashboardLayout>
    </PermissionGuard>
  );
}

function NameDialog({ category, onClose, onSaved }: { category: AdjustmentCategory | null; onClose: () => void; onSaved: (done: string) => void }) {
  const [name, setName] = useState(category?.name ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!name.trim()) return setError("กรุณาตั้งชื่อหมวด");
    setSaving(true);
    try {
      const fields: Fields = { name, active: category?.active ?? true, is_default: category?.is_default ?? false };
      await apiFetch(category ? `${PATH}/${category.id}` : PATH, { method: category ? "PUT" : "POST", body: JSON.stringify(fields) });
      onSaved(category ? "แก้ชื่อหมวดแล้ว" : "เพิ่มหมวดแล้ว");
    } catch (err) {
      setError(messageOf(err, "บันทึกไม่สำเร็จ"));
      setSaving(false);
    }
  }

  return (
    <FormModal open onClose={onClose} title={category ? "แก้ชื่อหมวด" : "เพิ่มหมวดการปรับยอด"} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <Field label="ชื่อหมวด" required error={error} hint="ชื่อนี้แสดงในรายงานที่ส่งสำนักงานบัญชี">
          <Input autoFocus maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="เช่น ค่ารถบันทึกผิด" />
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>ยกเลิก</Button>
          <Button type="submit" variant="primary" disabled={saving}>
            {saving ? "กำลังบันทึก…" : "บันทึก"}
          </Button>
        </div>
      </form>
    </FormModal>
  );
}
