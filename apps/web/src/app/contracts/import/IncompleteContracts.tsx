"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { BIKE_LABELS } from "@/lib/bike";
import { toastSuccess } from "@/lib/swal";
import { formatDate, formatPrice } from "@/lib/format";
import { confirmIdCard } from "@/lib/idCard";
import { MISSING_LABELS, type IncompleteContract } from "./types";
import { Button, Input, Notice, Th } from "@/components/ui";

/** Imported contracts whose card didn't have everything, and the form to fill the gaps. */
export default function IncompleteContracts() {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission("contracts", "canEdit");
  const [contracts, setContracts] = useState<IncompleteContract[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<IncompleteContract | null>(null);

  const load = useCallback(() => {
    apiFetch<{ data: IncompleteContract[] }>("/contract-imports/incomplete")
      .then((res) => {
        setContracts(res.data);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "โหลดข้อมูลไม่สำเร็จ"));
  }, []);
  useEffect(load, [load]);

  if (error) {
    return <Notice tone="error">{error}</Notice>;
  }
  if (!contracts) return <div className="h-24 bg-gray-100 rounded-xl animate-pulse" />;

  const q = search.trim().toLowerCase();
  const shown = contracts.filter((c) => !q || c.contract_number.toLowerCase().includes(q) || c.customer_name.toLowerCase().includes(q));

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex flex-wrap items-center gap-3">
        <div>
          <h2 className="text-sm font-semibold text-gray-900">สัญญานำเข้าที่ข้อมูลยังไม่ครบ ({contracts.length})</h2>
          <p className="text-xs text-gray-500 mt-0.5">รับชำระและแจ้งเตือนได้ตามปกติ เติมข้อมูลเมื่อไรก็ได้</p>
        </div>
        {contracts.length > 0 && (
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาเลขที่สัญญาหรือชื่อ…"
            aria-label="ค้นหาสัญญาที่ข้อมูลไม่ครบ"
            className="ml-auto !w-64"
          />
        )}
      </div>
      {shown.length === 0 ? (
        <p className="px-5 py-8 text-center text-sm text-gray-400">
          {contracts.length === 0 ? "ไม่มีสัญญาที่ต้องเติมข้อมูล" : "ไม่พบสัญญาที่ค้นหา"}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50 text-gray-500">
                <Th>เลขที่สัญญา</Th>
                <Th>ผู้เช่าซื้อ</Th>
                <Th>วันที่ทำสัญญา</Th>
                <Th align="right">คงเหลือ</Th>
                <Th>ยังขาด</Th>
                <Th />
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => (
                <tr key={c.id} className="border-b border-gray-50">
                  <td className="px-5 py-3 font-mono whitespace-nowrap">
                    <Link href={`/contracts/${c.id}`} className="text-primary-600 hover:underline">{c.contract_number}</Link>
                  </td>
                  <td className="px-5 py-3 text-gray-900">{c.customer_name}</td>
                  <td className="px-5 py-3 text-gray-600 whitespace-nowrap">{formatDate(c.contract_date)}</td>
                  <td className="px-5 py-3 text-right text-gray-900 whitespace-nowrap">{formatPrice(c.remaining)}</td>
                  <td className="px-5 py-3 text-gray-600 whitespace-normal min-w-[12rem]">{c.missing.map((m) => MISSING_LABELS[m]).join(", ")}</td>
                  <td className="px-5 py-3 text-right">
                    {canEdit && (
                      <Button onClick={() => setEditing(c)} variant="link" size="sm" className="whitespace-nowrap">
                        เติมข้อมูล
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <FormModal open={editing !== null} onClose={() => setEditing(null)} title={`เติมข้อมูลสัญญา ${editing?.contract_number ?? ""}`}>
        {editing && (
          <CompleteForm
            contract={editing}
            onSaved={() => {
              setEditing(null);
              toastSuccess("บันทึกข้อมูลแล้ว");
              load();
            }}
          />
        )}
      </FormModal>
    </div>
  );
}

function Field({ label, value, onChange, hint, ...input }: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  inputMode?: "text" | "numeric" | "decimal" | "tel";
  required?: boolean;
}) {
  return (
    <label className="block">
      <span className="block text-sm font-medium text-gray-700 mb-1">{label}</span>
      <Input {...input} value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <span className="block text-xs text-gray-500 mt-1">{hint}</span>}
    </label>
  );
}

const money = (s: string) => Number(s.replace(/[,\s]/g, ""));

function CompleteForm({ contract, onSaved }: { contract: IncompleteContract; onSaved: () => void }) {
  const needs = (m: IncompleteContract["missing"][number]) => contract.missing.includes(m);
  const [form, setForm] = useState({
    idCard: "", phone: "", brand: "Yamaha", model: "", color: "", chassis: "", engine: "",
    year: contract.contract_date.slice(0, 4),
    down: contract.down_payment === null ? "" : String(contract.down_payment),
    cashPrice: "",
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof typeof form) => (v: string) => setForm((f) => ({ ...f, [key]: v }));

  const bikeFields = [form.model, form.color, form.chassis, form.engine];
  const addsBike = needs("sale") && bikeFields.some((v) => v.trim());

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (addsBike && (bikeFields.some((v) => !v.trim()) || !form.year.trim() || !form.down.trim())) {
      setError("ข้อมูลรถต้องกรอกให้ครบ ทั้งรุ่น สี เลขตัวถัง เลขเครื่อง ปี และเงินดาวน์");
      return;
    }
    const numbers = [form.cashPrice && money(form.cashPrice), addsBike && money(form.down), addsBike && Number(form.year)];
    if (numbers.some((n) => typeof n === "number" && !Number.isFinite(n))) {
      setError("ปีรถและยอดเงินต้องเป็นตัวเลข");
      return;
    }
    const body = {
      ...(form.idCard.trim() && { id_card_number: form.idCard }),
      ...(form.phone.trim() && { phone: form.phone }),
      ...(form.cashPrice.trim() && { cash_price: money(form.cashPrice) }),
      ...(addsBike && {
        motorcycle: {
          brand: form.brand.trim() || "Yamaha", model: form.model, color: form.color, year: Number(form.year),
          chassis_number: form.chassis, engine_number: form.engine, down_payment: money(form.down),
        },
      }),
    };
    if (Object.keys(body).length === 0) {
      setError("ยังไม่ได้กรอกข้อมูล");
      return;
    }
    if (!(await confirmIdCard(form.idCard))) return;
    setSaving(true);
    try {
      await apiFetch(`/contract-imports/incomplete/${contract.id}`, { method: "PATCH", body: JSON.stringify(body) });
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <p className="text-sm text-gray-600">
        {contract.customer_name} · กรอกเฉพาะที่ทราบ ยอดค่างวดและการชำระเดิมจะไม่เปลี่ยน
      </p>
      {contract.notes && <p className="text-xs text-gray-500 whitespace-pre-line bg-gray-50 rounded-lg p-3">{contract.notes}</p>}
      {needs("id_card") && <Field label="เลขบัตรประชาชน" value={form.idCard} onChange={set("idCard")} inputMode="numeric" />}
      {needs("phone") && <Field label="เบอร์โทร" value={form.phone} onChange={set("phone")} inputMode="tel" />}
      {needs("sale") && (
        <fieldset className="space-y-3 border-t border-gray-100 pt-4">
          <legend className="text-sm font-semibold text-gray-900">ข้อมูลรถ (บันทึกแล้วระบบจะสร้างใบขายให้)</legend>
          <div className="grid grid-cols-2 gap-3">
            <Field label="ยี่ห้อ" value={form.brand} onChange={set("brand")} />
            <Field label="ปีรถ (ค.ศ.)" value={form.year} onChange={set("year")} inputMode="numeric" />
            <Field label={BIKE_LABELS[0]} value={form.model} onChange={set("model")} />
            <Field label={BIKE_LABELS[1]} value={form.color} onChange={set("color")} />
            <Field label={BIKE_LABELS[2]} value={form.chassis} onChange={set("chassis")} />
            <Field label={BIKE_LABELS[3]} value={form.engine} onChange={set("engine")} />
            <Field label="เงินดาวน์" value={form.down} onChange={set("down")} inputMode="decimal" />
          </div>
        </fieldset>
      )}
      {needs("cash_price") && (
        <Field
          label="ราคาเงินสด"
          value={form.cashPrice}
          onChange={set("cashPrice")}
          inputMode="decimal"
          hint={needs("sale") ? "ใช้แยกเงินต้นกับดอกเบี้ย ต้องกรอกข้อมูลรถพร้อมกัน" : "ใช้แยกเงินต้นกับดอกเบี้ย"}
        />
      )}
      {error && <p className="text-sm text-red-700" role="alert">{error}</p>}
      <Button type="submit" disabled={saving} variant="primary" className="w-full">{saving ? "กำลังบันทึก…" : "บันทึก"}</Button>
    </form>
  );
}
