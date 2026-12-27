"use client";

import { useEffect, useState, FormEvent } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import Select from "@/components/Select";
import StatusBadge from "@/components/StatusBadge";
import CostField, {
  EMPTY_COST,
  confirmCost,
  costChanged,
  costError,
  costInput,
  costPayload,
  type CostInput,
} from "@/components/CostField";
import { useAuth } from "@/contexts/AuthContext";
import LabelPhotos from "@/components/receiving/LabelPhotos";
import { apiFetch, API_BASE_URL } from "@/lib/api";
import { BIKE_LABELS } from "@/lib/bike";
import { toastSuccess } from "@/lib/swal";
import { formatPrice, TH } from "@/lib/format";
import type { BikeCardApi } from "@/lib/bikeCards";
import type { FileApi } from "@/lib/bikeReceiving";
import type { Motorcycle } from "@csyfinproj/shared";

type MotorcycleStatus = Motorcycle["status"];

interface MotorcycleDetail extends Motorcycle {
  /** Says its brand, model and colour, which are corrected there */
  card?: BikeCardApi | null;
  /** Where the bike and its cost came from; null when it was not received by scanning */
  receiving?: { note_id: string; note_number: string; condition_note: string | null; label_photos: FileApi[] } | null;
  purchaseInvoice?: { id: string; number: string; status: "draft" | "confirmed" } | null;
}

const STATUS_OPTIONS: { value: MotorcycleStatus; label: string }[] = [
  { value: "in_stock", label: TH.motorcycleStatus.in_stock },
  { value: "reserved", label: TH.motorcycleStatus.reserved },
  { value: "sold", label: TH.motorcycleStatus.sold },
];

interface EditForm {
  model_version: string;
  model_code: string;
  model: string;
  color: string;
  chassis_number: string;
  engine_number: string;
  selling_price: string;
  status: MotorcycleStatus;
}

const INPUT =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 disabled:bg-gray-100 disabled:text-gray-500";

const formOf = (moto: Motorcycle): EditForm => ({
  model_version: moto.modelVersion ?? "",
  model_code: moto.modelCode ?? "",
  model: moto.model,
  color: moto.color,
  chassis_number: moto.chassisNumber,
  engine_number: moto.engineNumber ?? "",
  selling_price: moto.sellingPrice == null ? "" : String(moto.sellingPrice),
  status: moto.status,
});
/** Left out by the API for users who may not see costs */
const costOf = (moto: Motorcycle): CostInput =>
  moto.costPrice == null ? EMPTY_COST : costInput(moto.costPrice, moto.costVat);

export default function MotorcycleDetailPage() {
  const params = useParams<{ id: string }>();
  const { user, hasPermission, hasAction } = useAuth();
  const canEdit = hasPermission("inventory", "canEdit");
  const canSeeCost = hasAction("inventory", "view_cost_price");
  const canEditCost = canSeeCost && hasAction("inventory", "edit_cost_price");
  const canPrice = hasAction("inventory", "set_selling_price");
  const [moto, setMoto] = useState<MotorcycleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [form, setForm] = useState<EditForm>({
    model_version: "",
    model_code: "",
    model: "",
    color: "",
    chassis_number: "",
    engine_number: "",
    selling_price: "",
    status: "in_stock",
  });
  const [cost, setCost] = useState<CostInput>(EMPTY_COST);
  // The API also refuses it once the bike has a sale
  const canRenumber = user?.role === "admin" && moto !== null && moto.status !== "sold";
  const canOpenInvoice = hasAction("receiving", "purchase_invoice");
  // The cost is on the purchase invoice then, and is corrected there
  const costFromInvoice = moto?.purchaseInvoice?.status === "confirmed";

  useEffect(() => {
    async function fetchMoto() {
      try {
        const res = await apiFetch<{ data: MotorcycleDetail }>(
          `/motorcycles/${params.id}`
        );
        setMoto(res.data);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "โหลดข้อมูลรถไม่สำเร็จ"
        );
      } finally {
        setLoading(false);
      }
    }
    fetchMoto();
  }, [params.id]);

  function startEditing() {
    if (!moto) return;
    setForm(formOf(moto));
    setCost(costOf(moto));
    setSaveError(null);
    setEditing(true);
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    if (!moto) return;
    setSaveError(null);

    const sellingPrice = form.selling_price.trim() ? parseFloat(form.selling_price) : null;
    const newPrice = canPrice && sellingPrice !== (moto.sellingPrice == null ? null : Number(moto.sellingPrice));
    if (newPrice && !(sellingPrice! > 0)) {
      setSaveError("ราคาขายต้องเป็นจำนวนบวก");
      return;
    }
    const hasNewCost = canEditCost && !costFromInvoice && costChanged(cost, costOf(moto));
    if (hasNewCost) {
      const badCost = costError(cost);
      if (badCost) {
        setSaveError(badCost);
        return;
      }
      if (!(await confirmCost(cost))) return;
    }

    // Only what the user changed: someone else may have changed the rest meanwhile
    const model = form.model.trim();
    const color = form.color.trim();
    const version = form.model_version.trim();
    const code = form.model_code.trim();
    const changes = {
      ...(version !== (moto.modelVersion ?? "") && { model_version: version || null }),
      ...(code !== (moto.modelCode ?? "") && { model_code: code || null }),
      ...(model !== moto.model && { model }),
      ...(color !== moto.color && { color }),
      ...(newPrice && { selling_price: sellingPrice }),
      ...(form.status !== moto.status && { status: form.status }),
      ...(form.chassis_number !== moto.chassisNumber && { chassis_number: form.chassis_number }),
      ...(form.engine_number.trim() !== (moto.engineNumber ?? "") && { engine_number: form.engine_number.trim() }),
      ...(hasNewCost && costPayload(cost)),
    };
    if (Object.keys(changes).length === 0) {
      toastSuccess("ไม่มีการเปลี่ยนแปลง");
      setEditing(false);
      return;
    }

    setSaving(true);
    try {
      await apiFetch(`/motorcycles/${params.id}`, { method: "PATCH", body: JSON.stringify(changes) });
      // Read again: another SKU can bring another item card
      setMoto((await apiFetch<{ data: MotorcycleDetail }>(`/motorcycles/${params.id}`)).data);
      setEditing(false);
      toastSuccess("บันทึกข้อมูลรถแล้ว");
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <DashboardLayout>
        <div className="px-8 py-6">
          <div className="h-8 w-48 bg-gray-100 rounded animate-pulse mb-4" />
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 space-y-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-6 bg-gray-100 rounded animate-pulse" />
            ))}
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (error || !moto) {
    return (
      <DashboardLayout>
        <div className="px-8 py-6">
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error ?? "ไม่พบข้อมูลรถ"}
          </div>
          <Link
            href="/inventory"
            className="mt-4 inline-block text-sm text-primary-600 hover:underline"
          >
            ← กลับไปหน้าคลังสินค้า
          </Link>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="px-8 py-6 max-w-2xl">
        {/* Breadcrumb */}
        <div className="flex items-center gap-2 text-sm text-gray-500 mb-6">
          <Link href="/inventory" className="hover:text-gray-700 transition-colors">
            คลังสินค้า
          </Link>
          <span>/</span>
          <span className="text-gray-900 font-medium">
            {moto.brand} {moto.model}
          </span>
        </div>

        {/* Header */}
        <div className="flex items-start justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              {moto.brand} {moto.model}
            </h1>
            <div className="flex items-center gap-3 mt-2">
              <span className="text-sm text-gray-500">{moto.year}</span>
              <StatusBadge status={moto.status} />
            </div>
          </div>
          {!editing && canEdit && (
            <button
              onClick={startEditing}
              className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
            >
              แก้ไข
            </button>
          )}
        </div>

        {editing ? (
          /* Edit form */
          <form
            onSubmit={handleSave}
            className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 space-y-5"
          >
            <h2 className="text-sm font-semibold text-gray-700">
              แก้ไขข้อมูลรถ
            </h2>

            {saveError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {saveError}
              </div>
            )}

            <label className="block text-sm font-medium text-gray-700">
              แบบ (SKU)
              <input
                type="text"
                value={form.model_version}
                onChange={(e) => setForm((f) => ({ ...f, model_version: e.target.value }))}
                className={`${INPUT} mt-1 font-mono uppercase`}
              />
            </label>
            {moto.card && (
              <p className="text-sm text-gray-600">
                รุ่นมาจาก item card {moto.card.model_version} ถ้าจะแก้ให้แก้ที่{" "}
                <Link href="/inventory?tab=cards" className="text-primary-600 hover:underline">
                  การ์ด
                </Link>
              </p>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {BIKE_LABELS[0]}
              </label>
              <input
                type="text"
                required
                disabled={!!moto.card}
                value={form.model}
                onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                className={INPUT}
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <label className="block text-sm font-medium text-gray-700">
                {BIKE_LABELS[1]}
                <input
                  type="text"
                  required
                  value={form.color}
                  onChange={(e) => setForm((f) => ({ ...f, color: e.target.value }))}
                  className={`${INPUT} mt-1`}
                />
              </label>
              <label className="block text-sm font-medium text-gray-700">
                รหัสสี
                <input
                  type="text"
                  value={form.model_code}
                  placeholder="ถ้ามี"
                  onChange={(e) => setForm((f) => ({ ...f, model_code: e.target.value }))}
                  className={`${INPUT} mt-1 font-mono uppercase placeholder:font-sans placeholder:normal-case`}
                />
              </label>
            </div>

            {(
              [
                ["chassis_number", BIKE_LABELS[2], canRenumber],
                // Anyone who may edit can fill it in; only an admin changes one
                ["engine_number", BIKE_LABELS[3], canRenumber || !moto.engineNumber],
              ] as const
            ).map(([key, label, mayChange]) => (
                <label key={key} className="block text-sm font-medium text-gray-700">
                  {label}
                  <input
                    type="text"
                    disabled={!mayChange}
                    required={key === "chassis_number" || !!moto.engineNumber}
                    value={form[key]}
                    onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                    className={`${INPUT} mt-1 font-mono disabled:bg-gray-50 disabled:text-gray-500`}
                  />
                </label>
              ))}

            {canEditCost && costFromInvoice && (
              <p className="text-sm text-gray-600">
                ราคาทุนมาจากใบกำกับภาษีซื้อ {moto.purchaseInvoice!.number} ถ้าจะแก้ให้แก้ที่ใบกำกับ
              </p>
            )}
            {canEditCost && !costFromInvoice && (
              <CostField
                value={cost}
                onChange={(value) => {
                  setCost(value);
                  setSaveError(null);
                }}
                note={
                  moto.costPrice != null && moto.costVat == null && !costChanged(cost, costOf(moto))
                    ? "ราคาทุนเดิมไม่ได้ระบุ VAT"
                    : undefined
                }
              />
            )}

            {canPrice && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  ราคาขายรวม VAT (บาท)
                </label>
                <input
                  type="number"
                  placeholder="ยังไม่ตั้งราคา"
                  min={1}
                  step={0.01}
                  value={form.selling_price}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, selling_price: e.target.value }))
                  }
                  className={INPUT}
                />
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                สถานะ
              </label>
              <Select
                aria-label="สถานะ"
                value={form.status}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    status: e.target.value as MotorcycleStatus,
                  }))
                }
                className={INPUT}
              >
                {STATUS_OPTIONS.filter((opt) => (opt.value === "sold") === (moto.status === "sold")).map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </Select>
            </div>

            <div className="flex gap-2 pt-2">
              <button
                type="button"
                onClick={() => {
                  setEditing(false);
                  setSaveError(null);
                }}
                className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={saving}
                className="px-5 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
              >
                {saving ? "กำลังบันทึก…" : "บันทึก"}
              </button>
            </div>
          </form>
        ) : (
          /* Detail view */
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm divide-y divide-gray-100">
            {[
              { label: "ยี่ห้อ", value: moto.brand },
              { label: "ปี", value: moto.year },
              ...(moto.modelVersion
                ? [{ label: "แบบ (SKU)", value: moto.modelVersion }]
                : []),
              { label: BIKE_LABELS[0], value: moto.model },
              { label: BIKE_LABELS[1], value: moto.modelCode ? `${moto.color} (รหัสสี ${moto.modelCode})` : moto.color },
              { label: BIKE_LABELS[2], value: moto.chassisNumber },
              {
                label: BIKE_LABELS[3],
                value: moto.engineNumber ?? (
                  <span className="text-amber-700">ยังไม่มี กด แก้ไข เพื่อใส่จากตัวรถ หรือรอใบกำกับ</span>
                ),
              },
              ...(moto.receiving
                ? [
                    {
                      label: "ใบรับรถ",
                      value: (
                        <Link href={`/receiving?open=${moto.receiving.note_id}`} className="text-primary-600 hover:underline">
                          {moto.receiving.note_number}
                        </Link>
                      ),
                    },
                    ...(moto.receiving.condition_note
                      ? [{ label: "ตำหนิตอนรับ", value: moto.receiving.condition_note }]
                      : []),
                    ...(moto.receiving.label_photos.length > 0
                      ? [
                          {
                            label: "รูปป้ายตอนรับ",
                            value: (
                              <LabelPhotos
                                bike={moto}
                                photos={moto.receiving.label_photos}
                                urlOf={(photo) => `${API_BASE_URL}/motorcycles/${moto.id}/label-photos/${photo.id}`}
                              />
                            ),
                          },
                        ]
                      : []),
                    {
                      label: "ใบกำกับภาษีซื้อ",
                      value: !moto.purchaseInvoice ? (
                        <span className="text-amber-700">รอใบกำกับ</span>
                      ) : canOpenInvoice ? (
                        <Link
                          href={`/purchase-invoices?open=${moto.purchaseInvoice.id}`}
                          className="text-primary-600 hover:underline"
                        >
                          {moto.purchaseInvoice.number}
                          {moto.purchaseInvoice.status === "draft" && " (ร่าง)"}
                        </Link>
                      ) : (
                        moto.purchaseInvoice.number
                      ),
                    },
                  ]
                : []),
              {
                label:
                  moto.costPrice != null && moto.costVat == null
                    ? "ราคาทุน (ไม่ได้ระบุว่าก่อนหรือรวม VAT)"
                    : "ราคาทุนก่อน VAT",
                value:
                  moto.costPrice === undefined || !canSeeCost
                    ? "ไม่มีสิทธิ์ดู"
                    : moto.costPrice === null
                      ? "รอใบกำกับภาษีซื้อ"
                    : Number(moto.costPrice) === 0 && moto.costVat == null
                      ? "ไม่ได้ระบุ"
                      : formatPrice(moto.costPrice),
              },
              ...(moto.costPrice != null
                ? [
                    {
                      label: "ยอด VAT",
                      value: moto.costVat != null ? formatPrice(moto.costVat) : "ไม่ได้ระบุ",
                    },
                    {
                      label: "ราคาทุนรวม VAT",
                      value:
                        moto.costVat != null
                          ? formatPrice(Number(moto.costPrice) + Number(moto.costVat))
                          : "—",
                    },
                  ]
                : []),
              {
                label: "ราคาขายรวม VAT",
                value:
                  moto.sellingPrice === null ? (
                    <span className="text-amber-700">ยังไม่ตั้งราคา ขายไม่ได้จนกว่าเจ้าของร้านจะตั้ง</span>
                  ) : (
                    <span className="font-semibold text-gray-900">
                      {formatPrice(moto.sellingPrice)}
                    </span>
                  ),
              },
              {
                label: "สถานะ",
                value: <StatusBadge status={moto.status} />,
              },
            ].map(({ label, value }) => (
              <div
                key={label}
                className="flex items-center justify-between px-6 py-4"
              >
                <span className="text-sm text-gray-500">{label}</span>
                <span className="text-sm text-gray-900">{value}</span>
              </div>
            ))}
          </div>
        )}

        <div className="mt-6">
          <Link
            href="/inventory"
            className="text-sm text-gray-500 hover:text-gray-700 transition-colors"
          >
            ← กลับไปหน้าคลังสินค้า
          </Link>
        </div>
      </div>
    </DashboardLayout>
  );
}
