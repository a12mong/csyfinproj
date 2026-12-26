"use client";

import { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError, apiFetch } from "@/lib/api";
import { confirm, toastSuccess, alertError } from "@/lib/swal";
import { formatPrice, formatDate, formatDateTime, TH, sumMoney, todayLocalISO } from "@/lib/format";
import { amountText, correctionDeadline, type DeliveryNoteDetailApi } from "@/lib/receiving";
import { sameMoney } from "@/lib/document-math";

// ─── Constants ────────────────────────────────────────────────────────────────

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-yellow-50 text-yellow-700",
  verified: "bg-green-50 text-green-700",
  cancelled: "bg-red-50 text-red-700",
};

const MOTO_STATUS_STYLES: Record<string, string> = {
  in_stock: "bg-green-50 text-green-700",
  reserved: "bg-yellow-50 text-yellow-700",
  sold: "bg-red-50 text-red-700",
};

const ITEM_TYPE_STYLES: Record<string, string> = {
  motorcycle: "bg-indigo-50 text-indigo-700",
  part: "bg-orange-50 text-orange-700",
  accessory: "bg-purple-50 text-purple-700",
};

const ITEM_TYPE_TH: Record<string, string> = {
  motorcycle: "รถจักรยานยนต์",
  part: "อะไหล่",
  accessory: "อุปกรณ์เสริม",
};

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ReceivingDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const mayEdit = useAuth().hasPermission("receiving", "canEdit");
  const [note, setNote] = useState<DeliveryNoteDetailApi | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState(false);

  const fetchNote = useCallback(async () => {
    setLoading(true);
    setError(null);
    let moved = false;
    try {
      const res = await apiFetch<{ data: DeliveryNoteDetailApi }>(
        `/delivery-notes/${params.id}`
      );
      if (res.data.bike_scan) {
        moved = true;
        router.replace(`/receiving?open=${params.id}`);
        return;
      }
      setNote(res.data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "โหลดใบรับสินค้าไม่สำเร็จ"
      );
    } finally {
      if (!moved) setLoading(false);
    }
  }, [params.id, router]);

  useEffect(() => {
    fetchNote();
  }, [fetchNote]);

  async function changeStatus(status: "verified" | "cancelled", done: string, failed: string) {
    setActionLoading(true);
    try {
      const res = await apiFetch<{ data: DeliveryNoteDetailApi }>(
        `/delivery-notes/${params.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ status, expected_updated_at: note?.updated_at }),
        }
      );
      setNote(res.data);
      toastSuccess(done);
    } catch (err) {
      alertError(err instanceof Error ? err.message : failed);
      // Edited, received or cancelled by someone else: show the note as it is now
      if (err instanceof ApiError && (err.status === 409 || err.status === 422)) fetchNote();
    } finally {
      setActionLoading(false);
    }
  }

  async function handleVerify() {
    const hasBikes = note?.items.some((item) => item.item_type === "motorcycle");
    const ok = await confirm({
      title: "ยืนยันการตรวจรับใบรับสินค้า?",
      text: note?.stock_posted
        ? "ใบรับสินค้าจะถูกทำเครื่องหมายว่าตรวจรับแล้ว"
        : hasBikes
          ? "นับของครบ และเทียบเลขตัวถังกับเลขเครื่องของรถทุกคันแล้วใช่ไหม? ของจะเข้าสต็อกและขายได้ทันที หลังจากนี้จะแก้ใบรับไม่ได้"
          : "นับของครบตามใบแล้วใช่ไหม? ของจะเข้าสต็อกและขายได้ทันที หลังจากนี้จะแก้ใบรับไม่ได้",
      confirmText: "ตรวจรับเข้าสต็อก",
      icon: "question",
    });
    if (ok) await changeStatus("verified", "ตรวจรับใบรับสินค้าเรียบร้อยแล้ว", "ตรวจรับใบรับสินค้าไม่สำเร็จ");
  }

  async function handleCancel() {
    const ok = await confirm({
      title: "ยกเลิกใบรับสินค้า?",
      text: note?.stock_posted
        ? "รถและอะไหล่จากใบนี้ที่ยังไม่ถูกขายจะถูกนำออกจากสต็อก และย้อนกลับไม่ได้"
        : "ของในใบนี้ยังไม่เข้าสต็อก ยกเลิกแล้วจะไม่มีผลกับสต็อก และย้อนกลับไม่ได้",
      confirmText: "ยกเลิกใบรับ",
      icon: "warning",
    });
    if (ok) await changeStatus("cancelled", "ยกเลิกใบรับสินค้าแล้ว", "ยกเลิกใบรับสินค้าไม่สำเร็จ");
  }

  // ── Loading skeleton ───────────────────────────────────────────────────────

  if (loading) {
    return (
      <DashboardLayout>
        <div className="px-4 sm:px-8 py-6 max-w-5xl">
          <div className="h-5 w-40 bg-gray-100 rounded animate-pulse mb-6" />
          <div className="h-8 w-64 bg-gray-100 rounded animate-pulse mb-4" />
          <div className="grid grid-cols-4 gap-4 mb-6">
            {Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="bg-white rounded-xl border border-gray-200 shadow-sm p-4 h-16 animate-pulse"
              />
            ))}
          </div>
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-6 space-y-4">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-5 bg-gray-100 rounded animate-pulse" />
            ))}
          </div>
        </div>
      </DashboardLayout>
    );
  }

  // ── Error ──────────────────────────────────────────────────────────────────

  if (error || !note) {
    return (
      <DashboardLayout>
        <div className="px-4 sm:px-8 py-6 max-w-5xl">
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 mb-4">
            {error ?? "ไม่พบใบรับสินค้า"}
          </div>
          <Link
            href="/receiving"
            className="text-sm text-primary-600 hover:underline"
          >
            ← กลับไปหน้ารับสินค้าเข้า
          </Link>
        </div>
      </DashboardLayout>
    );
  }

  const isPending = note.status === "pending";
  const waitsForStock = isPending && !note.stock_posted;
  const bikesWithoutPrice = waitsForStock
    ? note.items.filter((it) => it.item_type === "motorcycle" && !it.selling_price)
    : [];
  // The API leaves prices out for users who may not see them
  const hasPrices = note.items.some((it) => it.amount !== undefined);
  const subtotal = note.subtotal ?? sumMoney(note.items, (it) => it.amount);
  // Saved with totals from the paper that the items don't add up to
  const itemsTotal = sumMoney(note.items, (it) => it.total ?? it.amount);
  const totalDiffers = note.grand_total != null && !sameMoney(itemsTotal, note.grand_total);
  const deadline = correctionDeadline(note);
  const deadlinePassed = deadline !== null && deadline < todayLocalISO();
  const details = [
    { label: "เลขที่เอกสาร", value: note.supplier_doc_number },
    { label: "วันที่เอกสาร", value: note.document_date && formatDate(note.document_date) },
    { label: "ครบกำหนดชำระ", value: note.due_date && formatDate(note.due_date) },
    { label: "เงื่อนไขชำระเงิน", value: note.payment_terms },
    { label: "เลขที่ใบสั่ง", value: note.order_number },
    { label: "วันที่สั่ง", value: note.order_date && formatDate(note.order_date) },
    { label: "เลขผู้เสียภาษีผู้จำหน่าย", value: note.supplier_tax_id },
    { label: "สาขาผู้จำหน่าย", value: note.supplier_branch },
    { label: "รหัสร้านกับผู้จำหน่าย", value: note.supplier_account_code },
    { label: "Picking slip", value: note.picking_slip_number },
    { label: "ผู้ส่งของ", value: note.carrier },
    {
      label: "ผู้ตรวจรับ",
      value: note.verified_by && `${note.verified_by.name} · ${formatDateTime(note.verified_at)}`,
    },
  ].filter((d) => d.value);

  return (
    <DashboardLayout>
      <div className="px-4 sm:px-8 py-6 max-w-5xl">
        {/* Breadcrumb */}
        <div className="flex items-center gap-2 text-sm text-gray-500 mb-6">
          <Link href="/receiving" className="hover:text-gray-700 transition-colors">
            รับสินค้าเข้า
          </Link>
          <span>/</span>
          <span className="text-gray-900 font-medium">{note.note_number}</span>
        </div>

        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
          <div>
            <div className="flex items-center gap-3 flex-wrap">
              <h1 className="text-2xl font-bold text-gray-900">
                {note.note_number}
              </h1>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                  STATUS_STYLES[note.status] ?? "bg-gray-100 text-gray-500"
                }`}
              >
                {TH.grnStatus[note.status] ?? note.status}
              </span>
            </div>
            <p className="text-sm text-gray-500 mt-1">{note.supplier_name}</p>
          </div>

          {isPending && mayEdit && (
            <div className="flex flex-wrap gap-2 shrink-0">
              {waitsForStock && (
                <Link
                  href={`/receiving/${note.id}/edit`}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
                >
                  แก้ไข
                </Link>
              )}
              <button
                onClick={handleCancel}
                disabled={actionLoading}
                className="px-4 py-2 text-sm font-medium text-red-600 bg-white border border-red-300 rounded-lg hover:bg-red-50 disabled:opacity-50 transition-colors"
              >
                ยกเลิกใบรับ
              </button>
              <button
                onClick={handleVerify}
                disabled={actionLoading}
                className="px-4 py-2 text-sm font-medium text-white bg-green-600 border border-green-600 rounded-lg hover:bg-green-700 disabled:opacity-50 transition-colors"
              >
                {note.stock_posted ? "ตรวจรับ" : "ตรวจรับเข้าสต็อก"}
              </button>
            </div>
          )}
        </div>

        {waitsForStock && (
          <div className="mb-4 rounded-lg border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm text-yellow-800">
            ของในใบนี้ยังไม่เข้าสต็อก กด &quot;ตรวจรับเข้าสต็อก&quot; เมื่อนับของครบแล้ว
          </div>
        )}
        {bikesWithoutPrice.length > 0 && (
          <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            ยังไม่มีราคาขาย: {bikesWithoutPrice.map((it) => it.description).join(", ")} ตรวจรับได้เลย
            เจ้าของร้านตั้งราคาทีหลังในคลังสินค้า
          </div>
        )}
        {totalDiffers && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            รายการรวมได้ {formatPrice(itemsTotal)} ไม่ตรงกับราคารวม VAT บนเอกสาร{" "}
            {formatPrice(note.grand_total)}
          </div>
        )}
        {deadline && note.status !== "cancelled" && !deadlinePassed && (
          <div className="mb-4 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
            ถ้าเอกสารผิด แจ้งยามาฮ่าแก้ได้ถึง {formatDate(deadline)} (7 วันนับจากวันที่เอกสาร)
          </div>
        )}

        {/* Info cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-6">
          {[
            { label: "วันที่รับ", value: formatDate(note.received_date) },
            {
              label: "ผู้รับสินค้า",
              value: note.received_by?.name ?? note.received_by_user_id,
            },
            {
              label: "จำนวนรายการ",
              value: `${note.items.length} รายการ`,
            },
            ...(!hasPrices
              ? []
              : note.grand_total != null
                ? [{ label: "ราคารวม VAT", value: formatPrice(note.grand_total) }]
                : [{ label: "มูลค่ารวม", value: formatPrice(subtotal) }]),
          ].map((card) => (
            <div
              key={card.label}
              className="bg-white rounded-xl border border-gray-200 shadow-sm px-4 py-3"
            >
              <p className="text-xs text-gray-500">{card.label}</p>
              <p className="text-sm font-semibold text-gray-900 mt-0.5">
                {card.value}
              </p>
            </div>
          ))}
        </div>

        {details.length > 0 && (
          <dl className="bg-white rounded-xl border border-gray-200 shadow-sm px-5 py-4 mb-6 grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-3">
            {details.map((d) => (
              <div key={d.label}>
                <dt className="text-xs text-gray-500">{d.label}</dt>
                <dd className="text-sm text-gray-900 mt-0.5">{d.value}</dd>
              </div>
            ))}
          </dl>
        )}

        {/* Notes */}
        {note.notes && (
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm px-5 py-4 mb-6">
            <p className="text-xs text-gray-500 mb-1">หมายเหตุ</p>
            <p className="text-sm text-gray-700">{note.notes}</p>
          </div>
        )}

        {/* Items */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="px-5 py-4 border-b border-gray-100">
            <h2 className="text-sm font-semibold text-gray-900">
              รายการที่รับเข้า
            </h2>
          </div>

          <div className="divide-y divide-gray-50">
            {note.items.map((item, idx) => (
              <div key={item.id} className="px-5 py-4">
                {/* Item header */}
                <div className="flex items-start justify-between mb-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs text-gray-400">#{idx + 1}</span>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                        ITEM_TYPE_STYLES[item.item_type] ??
                        "bg-gray-100 text-gray-600"
                      }`}
                    >
                      {ITEM_TYPE_TH[item.item_type] ?? item.item_type}
                    </span>
                    {item.part_number && (
                      <span className="text-sm font-mono text-gray-600">{item.part_number}</span>
                    )}
                    <span className="text-sm font-medium text-gray-900">
                      {item.description}
                    </span>
                    {(item.model_version || item.model_code) && (
                      <span className="text-xs text-gray-500">
                        {[item.model_version && `แบบ ${item.model_version}`, item.model_code && `รหัส ${item.model_code}`]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                  </div>
                  <div className="text-right shrink-0 ml-4">
                    {hasPrices ? (
                      <>
                        <dl className="grid grid-cols-3 gap-x-4 text-xs text-gray-400 tabular-nums">
                          {[
                            ["ก่อน VAT", item.amount],
                            ["VAT", item.vat_amount],
                            ["รวม VAT", item.total],
                          ].map(([label, value]) => (
                            <div key={label}>
                              <dt>{label}</dt>
                              <dd className="text-sm font-semibold text-gray-900">{amountText(value as number | null)}</dd>
                            </div>
                          ))}
                        </dl>
                        <p className="text-xs text-gray-400">
                          {item.quantity} × {formatPrice(item.unit_cost)} ก่อน VAT
                          {!!item.discount_percent &&
                            ` (${formatPrice(item.list_price)}${note.prices_include_vat ? " รวม VAT" : ""} ลด ${item.discount_percent}%)`}
                        </p>
                      </>
                    ) : (
                      <p className="text-xs text-gray-500">จำนวน {item.quantity}</p>
                    )}
                    {item.selling_price != null && (
                      <p className="text-xs text-gray-500">ราคาขายรวม VAT {formatPrice(item.selling_price)}</p>
                    )}
                  </div>
                </div>

                {/* Motorcycle sub-table */}
                {item.item_type === "motorcycle" &&
                  item.motorcycles.length > 0 && (
                    <div className="mt-3 rounded-lg border border-gray-100 overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="bg-gray-50 border-b border-gray-100">
                            <th className="text-left px-3 py-2 font-medium text-gray-500">
                              รุ่น / ปี
                            </th>
                            <th className="text-left px-3 py-2 font-medium text-gray-500">
                              สี
                            </th>
                            <th className="text-left px-3 py-2 font-medium text-gray-500">
                              เลขตัวถัง
                            </th>
                            <th className="text-left px-3 py-2 font-medium text-gray-500">
                              เลขเครื่องยนต์
                            </th>
                            <th className="text-left px-3 py-2 font-medium text-gray-500">
                              สถานะ
                            </th>
                            <th className="px-3 py-2" />
                          </tr>
                        </thead>
                        <tbody>
                          {item.motorcycles.map((moto) => (
                            <tr
                              key={moto.id}
                              className="border-b border-gray-50 last:border-0 hover:bg-gray-50 transition-colors"
                            >
                              <td className="px-3 py-2 text-gray-700">
                                {moto.model} {moto.year}
                              </td>
                              <td className="px-3 py-2 text-gray-600">
                                {moto.color}
                              </td>
                              <td className="px-3 py-2 font-mono text-gray-600">
                                {moto.chassisNumber}
                              </td>
                              <td className="px-3 py-2 font-mono text-gray-600">
                                {moto.engineNumber}
                              </td>
                              <td className="px-3 py-2">
                                <span
                                  className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-xs font-medium ${
                                    MOTO_STATUS_STYLES[moto.status] ??
                                    "bg-gray-100 text-gray-500"
                                  }`}
                                >
                                  {TH.motorcycleStatus[moto.status] ?? moto.status}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right">
                                <Link
                                  href={`/inventory/${moto.id}`}
                                  className="text-primary-600 hover:text-primary-700 font-medium"
                                >
                                  ดู →
                                </Link>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                {/* Motorcycle item with no records yet */}
                {item.item_type === "motorcycle" &&
                  item.motorcycles.length === 0 &&
                  (item.units.length > 0 ? (
                    <ul className="mt-2 space-y-1 text-xs text-gray-600">
                      {item.units.map((u) => (
                        <li key={u.chassis_number}>
                          {item.description} · {item.color ? `สี${item.color}` : "ไม่ระบุสี"} · เลขตัวถัง{" "}
                          <span className="font-mono text-gray-900">{u.chassis_number}</span> · เลขเครื่องยนต์{" "}
                          <span className="font-mono text-gray-900">{u.engine_number}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-2 text-xs text-gray-400">
                      ยังไม่มีข้อมูลรถที่เชื่อมโยง
                    </p>
                  ))}
              </div>
            ))}
          </div>

          {hasPrices && note.grand_total != null && (
            <dl className="border-t border-gray-100 px-5 py-4 text-sm space-y-1">
              {[
                ["ราคาก่อน VAT", subtotal],
                [`ยอด VAT ${note.vat_rate}%`, note.vat_amount],
                ["ราคารวม VAT", note.grand_total],
              ].map(([label, value]) => (
                <div key={label} className="flex justify-end gap-6">
                  <dt className="text-gray-500">{label}</dt>
                  <dd className="w-32 text-right font-medium text-gray-900 tabular-nums">{formatPrice(value)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
