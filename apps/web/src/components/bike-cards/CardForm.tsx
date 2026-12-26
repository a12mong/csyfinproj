"use client";

import { FormEvent, useState } from "react";
import FormModal from "@/components/FormModal";
import { apiFetch } from "@/lib/api";
import type { BikeCardApi } from "@/lib/bikeCards";
import { alertError, confirm, toastSuccess } from "@/lib/swal";

const INPUT =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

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
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
      <input
        type="text"
        value={form[key]}
        required
        autoComplete="off"
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
        className={`${INPUT} ${code ? "font-mono uppercase" : ""}`}
      />
    </label>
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
    void run(card.id ? "PUT" : "POST", card.id ? `/${card.id}` : "", form, "บันทึก item card แล้ว");
  }

  async function remove() {
    const ok = await confirm({
      title: "ลบ item card นี้?",
      text: `${form.model_version} ${form.model}`,
      confirmText: "ลบ",
      icon: "warning",
    });
    if (ok) await run("DELETE", `/${card.id}`, undefined, "ลบ item card แล้ว");
  }

  return (
    <FormModal open onClose={onClose} title={card.id ? `Item card ${form.model_version}` : "เพิ่ม item card"} fullOnPhone>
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
        <p className="text-xs text-gray-500">สี รหัสสี และราคาไม่อยู่ในการ์ด เพราะเป็นของรถแต่ละคัน</p>
        <div className="flex items-center justify-between gap-3 border-t border-gray-100 pt-4">
          {card.id && !card.in_stock ? (
            <button type="button" onClick={remove} disabled={saving} className="text-sm font-medium text-red-600 hover:text-red-700">
              ลบการ์ด
            </button>
          ) : (
            <button type="button" onClick={onClose} className="text-sm font-medium text-gray-700 hover:text-gray-900">
              ยกเลิก
            </button>
          )}
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-primary-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50"
          >
            {saving ? "กำลังบันทึก…" : "บันทึก"}
          </button>
        </div>
      </form>
    </FormModal>
  );
}
