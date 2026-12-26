"use client";

import { FormEvent, useEffect, useState } from "react";
import type { Motorcycle, PaginatedResponse } from "@csyfinproj/shared";
import FormModal from "@/components/FormModal";
import BikeFacts from "@/components/receiving/BikeFacts";
import { apiFetch } from "@/lib/api";
import { formatPrice, toNum } from "@/lib/format";
import { alertError, confirm, toastSuccess } from "@/lib/swal";

/** The owner sets a price for each bike that has none. Costs are shown to help, to those who may see them. */
export default function PricesModal({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [bikes, setBikes] = useState<Motorcycle[] | null>(null);
  const [total, setTotal] = useState(0);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch<PaginatedResponse<Motorcycle>>("/motorcycles?unpriced=true&limit=100&sort_by=model&sort_order=asc")
      .then((res) => {
        setBikes(res.data);
        setTotal(res.total);
      })
      .catch((err) => {
        alertError(err instanceof Error ? err.message : "โหลดรายการรถไม่สำเร็จ");
        onClose();
      });
    // Once, when it opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const groups = new Map<string, Motorcycle[]>();
  for (const bike of bikes ?? []) {
    const key = [bike.modelVersion, bike.model].filter(Boolean).join(" ");
    groups.set(key, [...(groups.get(key) ?? []), bike]);
  }
  const typed = Object.entries(prices).filter(([, text]) => text.trim());
  const ready = typed.filter(([, text]) => toNum(text) > 0);

  async function close() {
    if (typed.length === 0 || (await confirm({ title: "ปิดโดยไม่บันทึกราคา?", confirmText: "ปิด", icon: "warning" }))) onClose();
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (typed.length > ready.length) {
      alertError("ราคาขายต้องมากกว่า 0");
      return;
    }
    setSaving(true);
    try {
      await apiFetch("/motorcycles/prices", {
        method: "PUT",
        body: JSON.stringify({ prices: ready.map(([id, text]) => ({ id, selling_price: toNum(text) })) }),
      });
      toastSuccess(`ตั้งราคาขาย ${ready.length} คันแล้ว`);
      onSaved();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกราคาไม่สำเร็จ");
      setSaving(false);
    }
  }

  return (
    <FormModal
      open
      onClose={close}
      title={bikes ? `ตั้งราคาขาย ${total} คัน` : "ตั้งราคาขาย"}
      maxWidth="max-w-2xl"
      fullOnPhone
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm text-gray-600">
            ใส่แล้ว {ready.length} จาก {total} คัน
          </span>
          <button
            type="submit"
            form="bike-prices"
            disabled={saving || typed.length === 0}
            className="rounded-lg bg-primary-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50"
          >
            {saving ? "กำลังบันทึก…" : "บันทึกราคา"}
          </button>
        </div>
      }
    >
      <form id="bike-prices" onSubmit={save} className="space-y-3">
        <p className="text-sm text-gray-600">รถที่เข้าสต็อกแล้วแต่ยังไม่มีราคา ขายไม่ได้จนกว่าจะตั้งราคา (รวม VAT)</p>
        {!bikes && <div className="h-24 animate-pulse rounded-xl bg-gray-100" />}
        {bikes?.length === 0 && <p className="py-10 text-center text-sm text-gray-500">รถในสต็อกมีราคาครบทุกคันแล้ว</p>}
        {[...groups].map(([name, rows]) => {
          const first = rows.map((b) => prices[b.id] ?? "").find((text) => toNum(text) > 0);
          const empty = rows.filter((b) => !prices[b.id]?.trim());
          return (
            <section key={name} className="rounded-xl border border-gray-200">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-t-xl border-b border-gray-100 bg-gray-50 px-4 py-3">
                <h3 className="font-semibold text-gray-900">
                  {name} <span className="text-xs font-normal text-gray-600">{rows.length} คัน</span>
                </h3>
                {first && empty.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setPrices((all) => ({ ...all, ...Object.fromEntries(empty.map((b) => [b.id, first])) }))}
                    className="text-xs font-medium text-primary-600 hover:text-primary-700"
                  >
                    ใส่ {toNum(first).toLocaleString("th-TH")} ให้ {empty.length} คันที่ว่าง
                  </button>
                )}
              </div>
              <ul className="divide-y divide-gray-100">
                {rows.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-3 px-4 py-3">
                    <span className="min-w-0">
                      <BikeFacts
                        bike={{
                          model_version: b.modelVersion,
                          model: b.model,
                          color: b.color,
                          chassis_number: b.chassisNumber,
                          engine_number: b.engineNumber,
                        }}
                      />
                      {b.costPrice !== undefined && (
                        <span className="block text-xs text-gray-500">
                          {b.costPrice === null
                            ? "ราคาทุน รอใบกำกับ"
                            : `ราคาทุน ${formatPrice(Number(b.costPrice) + Number(b.costVat ?? 0))}${b.costVat == null ? "" : " รวม VAT"}`}
                        </span>
                      )}
                    </span>
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step={0.01}
                      value={prices[b.id] ?? ""}
                      placeholder="ราคาขาย"
                      aria-label={`ราคาขาย คัน ${b.chassisNumber.slice(-6)}`}
                      onChange={(e) => setPrices((all) => ({ ...all, [b.id]: e.target.value }))}
                      className={`w-28 shrink-0 rounded-lg border px-3 py-2 text-right text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 ${
                        toNum(prices[b.id] ?? "") > 0 ? "border-gray-300 bg-white" : "border-amber-400 bg-amber-50"
                      }`}
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {bikes && total > bikes.length && <p className="text-xs text-gray-500">แสดง {bikes.length} จาก {total} คัน บันทึกแล้วเปิดใหม่เพื่อตั้งคันที่เหลือ</p>}
      </form>
    </FormModal>
  );
}
