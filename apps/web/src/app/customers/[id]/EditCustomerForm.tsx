"use client";

import { useState, type FormEvent } from "react";
import Select from "@/components/Select";
import { apiFetch } from "@/lib/api";
import { confirmIdCard } from "@/lib/idCard";
import { toastSuccess } from "@/lib/swal";
import type { CustomerDetail } from "./types";
import { Button, Input, Label, Notice, Textarea } from "@/components/ui";


interface EditCustomerFormProps {
  customer: CustomerDetail;
  /** ID card number and type can only be changed by someone who sees the full number */
  canViewPii: boolean;
  onSaved: () => void;
  onCancel: () => void;
}

export default function EditCustomerForm({ customer, canViewPii, onSaved, onCancel }: EditCustomerFormProps) {
  const initial = {
    name: customer.name,
    phone: customer.phone,
    email: customer.email ?? "",
    address: customer.address ?? "",
    line_id: customer.lineId ?? "",
    id_card_number: customer.idCardNumber,
    // "individual" is an older name for the same kind of customer
    type: customer.type === "finance" ? "finance" : "personal",
    tax_branch: customer.taxBranch ?? "",
  };
  const [form, setForm] = useState(initial);
  const [consent, setConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const set = (field: keyof typeof initial, value: string) => setForm((f) => ({ ...f, [field]: value }));

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return setError("กรุณากรอกชื่อ");
    if (!form.phone.trim()) return setError("กรุณากรอกเบอร์โทรศัพท์");

    // Only what was changed, so a field this user cannot change is never sent
    const changes: Record<string, string | boolean> = {};
    for (const key of Object.keys(initial) as Array<keyof typeof initial>) {
      const value = form[key].trim();
      if (value !== initial[key]) changes[key] = value;
    }
    if (consent) changes.consent_accepted = true;
    if (Object.keys(changes).length === 0) return onCancel();
    // A stored number is not questioned, only a newly typed one
    if (typeof changes.id_card_number === "string" && !(await confirmIdCard(changes.id_card_number))) return;

    setSubmitting(true);
    setError(null);
    try {
      await apiFetch(`/customers/${customer.id}`, { method: "PATCH", body: JSON.stringify(changes) });
      toastSuccess("บันทึกข้อมูลลูกค้าแล้ว");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกข้อมูลลูกค้าไม่สำเร็จ");
      setSubmitting(false);
    }
  }

  // Tax IDs of companies start with 0
  const isCompany = form.type === "finance" || form.id_card_number.startsWith("0");

  const input = (field: keyof typeof initial, label: string, options: { type?: string; required?: boolean; hint?: string } = {}) => (
    <div>
      <Label htmlFor={`customer-${field}`} required={options.required}>{label}</Label>
      <Input
        id={`customer-${field}`}
        type={options.type ?? "text"}
        value={form[field]}
        onChange={(e) => set(field, e.target.value)}
      />
      {options.hint && <p className="mt-1 text-xs text-gray-400">{options.hint}</p>}
    </div>
  );

  return (
    <form onSubmit={handleSubmit} className="space-y-4" noValidate>
      {error && (
        <Notice tone="error">{error}</Notice>
      )}
      {input("name", "ชื่อ-นามสกุล", { required: true })}
      {input("phone", "เบอร์โทรศัพท์", { type: "tel", required: true })}
      {canViewPii && input("id_card_number", "เลขบัตรประชาชน", { required: true })}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {input("email", "อีเมล", { type: "email" })}
        {!customer.isLineLinked &&
          input("line_id", "LINE ID", { hint: "จดไว้ดูเท่านั้น ข้อความจะส่งได้หลังลูกค้าเชื่อมบัญชี LINE" })}
      </div>
      <div>
        <Label htmlFor="customer-address">ที่อยู่</Label>
        <Textarea
          id="customer-address"
          rows={2}
          value={form.address}
          onChange={(e) => set("address", e.target.value)}
          className="resize-none"
        />
      </div>
      {canViewPii && (
        <div>
          <Label htmlFor="customer-type">ประเภทลูกค้า</Label>
          <Select id="customer-type" value={form.type} onChange={(e) => set("type", e.target.value)}>
            <option value="personal">บุคคลทั่วไป</option>
            <option value="finance">ไฟแนนซ์/สถาบันการเงิน</option>
          </Select>
        </div>
      )}
      {isCompany &&
        input("tax_branch", "สำนักงานใหญ่หรือสาขา", {
          hint: 'ตามใบกำกับภาษีของบริษัท เช่น "สำนักงานใหญ่" หรือ "สาขาที่ 00001" ใช้ในรายงานภาษีขาย',
        })}
      {!customer.consentAcceptedAt && (
        <label className="flex items-start gap-2 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg p-3">
          <input
            type="checkbox"
            checked={consent}
            onChange={(e) => setConsent(e.target.checked)}
            className="mt-0.5 rounded border-gray-300"
          />
          <span>
            ลูกค้ายินยอมให้เก็บและใช้ข้อมูลส่วนบุคคลเพื่อการซื้อขาย สัญญาเช่าซื้อ และการแจ้งเตือนการชำระเงิน ตาม{" "}
            <a href="/privacy-policy" target="_blank" className="text-primary-600 underline">
              นโยบายความเป็นส่วนตัว
            </a>{" "}
            (PDPA)
          </span>
        </label>
      )}
      <div className="flex gap-3 pt-2">
        <Button onClick={onCancel} size="lg">ยกเลิก</Button>
        <Button type="submit" disabled={submitting} variant="primary" size="lg" className="flex-1">
          {submitting ? "กำลังบันทึก…" : "บันทึก"}
        </Button>
      </div>
    </form>
  );
}
