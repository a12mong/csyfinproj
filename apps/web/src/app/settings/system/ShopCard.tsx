"use client";

import { useEffect, useState, type FormEvent } from "react";
import { apiFetch } from "@/lib/api";
import { alertError, toastSuccess } from "@/lib/swal";

type Shop = Record<"name" | "short_name" | "branch" | "tax_id" | "address" | "phone", string>;
type Field = keyof Shop;
type ShopAnswer = { data: Shop & { sample_fields: Field[] } };

const FIELDS: Array<{ key: Field; label: string; hint?: string; maxLength: number; wide?: boolean }> = [
  { key: "name", label: "ชื่อร้าน (ตามที่จดทะเบียน)", maxLength: 150, wide: true },
  { key: "short_name", label: "ชื่อย่อ", hint: "ใช้ในช่องลงนามและข้อความ LINE ถึงลูกค้า", maxLength: 100 },
  { key: "branch", label: "สำนักงานใหญ่หรือสาขา", hint: "เช่น สำนักงานใหญ่ หรือ สาขาที่ 00001", maxLength: 50 },
  { key: "tax_id", label: "เลขประจำตัวผู้เสียภาษี", hint: "ตัวเลข 13 หลัก", maxLength: 30 },
  { key: "phone", label: "เบอร์โทรศัพท์", hint: "มีหลายเบอร์ให้คั่นด้วยเครื่องหมายจุลภาค", maxLength: 100 },
  { key: "address", label: "ที่อยู่", maxLength: 300, wide: true },
];

const INPUT =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none disabled:bg-gray-50 disabled:text-gray-600";

/** The shop as it is printed on tax invoices and contracts. */
export function ShopCard({ canEdit }: { canEdit: boolean }) {
  const [shop, setShop] = useState<Shop | null>(null);
  const [samples, setSamples] = useState<Field[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  function show({ data: { sample_fields, ...rest } }: ShopAnswer) {
    setShop(rest);
    setSamples(sample_fields);
  }

  useEffect(() => {
    apiFetch<ShopAnswer>("/settings/shop")
      .then(show)
      .catch((err) => setError(err instanceof Error ? err.message : "โหลดข้อมูลร้านไม่สำเร็จ"));
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    try {
      show(await apiFetch<ShopAnswer>("/settings/shop", { method: "PUT", body: JSON.stringify(shop) }));
      toastSuccess("บันทึกข้อมูลร้านแล้ว");
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="bg-white rounded-xl border border-gray-200 p-5 mb-4">
      <h2 className="text-sm font-semibold text-gray-900">ข้อมูลร้าน</h2>
      <p className="text-xs text-gray-500 mt-0.5">
        พิมพ์บนใบกำกับภาษีและสัญญา รวมถึงใบเดิมที่พิมพ์ซ้ำ
      </p>
      {error ? (
        <p className="mt-4 text-sm text-red-700">{error}</p>
      ) : !shop ? (
        <p className="mt-4 text-sm text-gray-400">กำลังโหลด…</p>
      ) : (
        <>
          {samples.length > 0 && (
            <p role="status" className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              ยังเป็นข้อมูลตัวอย่าง:{" "}
              {FIELDS.filter((f) => samples.includes(f.key))
                .map((f) => f.label)
                .join(", ")}{" "}
              กรุณาแก้เป็นข้อมูลจริงก่อนออกใบกำกับภาษีให้ลูกค้า
            </p>
          )}
          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <label key={f.key} className={`block ${f.wide ? "sm:col-span-2" : ""}`}>
                <span className="block text-xs font-medium text-gray-700 mb-1">{f.label}</span>
                <input
                  type="text"
                  required
                  maxLength={f.maxLength}
                  inputMode={f.key === "tax_id" ? "numeric" : undefined}
                  disabled={!canEdit}
                  value={shop[f.key]}
                  onChange={(e) => setShop({ ...shop, [f.key]: e.target.value })}
                  className={INPUT}
                />
                {f.hint && <span className="block text-[11px] text-gray-500 mt-1">{f.hint}</span>}
              </label>
            ))}
          </div>
          {canEdit && (
            <div className="mt-4 flex justify-end">
              <button
                type="submit"
                disabled={saving}
                className="px-4 py-2 text-sm font-medium rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-50 transition-colors"
              >
                {saving ? "กำลังบันทึก…" : "บันทึกข้อมูลร้าน"}
              </button>
            </div>
          )}
        </>
      )}
    </form>
  );
}
