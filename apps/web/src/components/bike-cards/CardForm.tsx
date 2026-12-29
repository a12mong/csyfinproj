"use client";

import { FormEvent, useState } from "react";
import FormModal from "@/components/FormModal";
import { apiFetch } from "@/lib/api";
import type { BikeCardApi } from "@/lib/bikeCards";
import { alertError, confirm, toastSuccess } from "@/lib/swal";
import { Button, Field, Input } from "@/components/ui";

interface Props {
  /** The card to correct, or what is known of a new one */
  card: Partial<BikeCardApi> & { in_stock?: number };
  onClose: () => void;
  onSaved: () => void;
}

/** Making or correcting one item card */
export default function CardForm({ card, onClose, onSaved }: Props) {
  const [form, setForm] = useState({
    model_version: card.model_version ?? "",
    brand: card.brand ?? "Yamaha",
    model: card.model ?? "",
  });
  const [saving, setSaving] = useState(false);
  const field = (key: keyof typeof form, label: string, code = false) => (
    <Field label={label}>
      <Input
        value={form[key]}
        required
        autoComplete="off"
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={code ? "font-mono uppercase" : undefined}
      />
    </Field>
  );

  async function run(method: string, path: string, body: object | undefined, done: string) {
    setSaving(true);
    try {
      await apiFetch(`/bike-cards${path}`, { method, ...(body && { body: JSON.stringify(body) }) });
      toastSuccess(done);
      onSaved();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      setSaving(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    void run(card.id ? "PUT" : "POST", card.id ? `/${card.id}` : "", form, "บันทึกรหัสรุ่นรถแล้ว");
  }

  async function remove() {
    const ok = await confirm({
      title: "ลบรหัสรุ่นรถนี้?",
      text: `${form.model_version} ${form.model}`,
      confirmText: "ลบ",
      icon: "warning",
    });
    if (ok) await run("DELETE", `/${card.id}`, undefined, "ลบรหัสรุ่นรถแล้ว");
  }

  return (
    <FormModal open onClose={onClose} title={card.id ? `รหัสรุ่นรถ ${form.model_version}` : "เพิ่มรหัสรุ่นรถ"} fullOnPhone>
      <form onSubmit={save} className="space-y-4">
        <div>
          {field("model_version", "แบบ (SKU)", true)}
          <p className="mt-1 text-xs text-gray-500">ในใบกำกับคือช่อง Version ในใบส่งของคือรหัสสินค้าส่วนที่อยู่หน้ารหัสสี</p>
        </div>
        {field("brand", "ยี่ห้อ")}
        {field("model", "รุ่น")}
        {card.id && !!card.in_stock && (
          <p className="rounded-lg bg-gray-50 px-4 py-3 text-sm text-gray-700">
            แก้ที่นี่ครั้งเดียว รถในสต็อก {card.in_stock} คันเปลี่ยนตาม คันที่ขายแล้วคงเดิม
          </p>
        )}
        <p className="text-xs text-gray-500">สี รหัสสี และราคาไม่ได้ใส่ที่นี่ เพราะเป็นของรถแต่ละคัน</p>
        <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-4">
          {card.id && !card.in_stock ? (
            <Button onClick={remove} disabled={saving} variant="dangerLink" size="md">ลบรหัสรุ่นรถ</Button>
          ) : (
            <Button onClick={onClose} variant="quietLink" size="md">ยกเลิก</Button>
          )}
          <Button type="submit" disabled={saving} variant="primary" size="lg">{saving ? "กำลังบันทึก…" : "บันทึก"}</Button>
        </div>
      </form>
    </FormModal>
  );
}
