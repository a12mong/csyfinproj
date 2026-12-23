"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatDate, formatPrice, TH } from "@/lib/format";
import type { DeliveryNoteHeaderApi } from "@/lib/receiving";

// ─── API shapes (snake_case from backend) ─────────────────────────────────────

interface DeliveryNoteListItem extends DeliveryNoteHeaderApi {
  item_count: number;
}

interface ListResponse {
  data: DeliveryNoteListItem[];
  total: number;
  page: number;
  totalPages: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const STATUS_OPTIONS = [
  { value: "", label: "ทุกสถานะ" },
  { value: "pending", label: TH.grnStatus.pending },
  { value: "verified", label: TH.grnStatus.verified },
  { value: "cancelled", label: TH.grnStatus.cancelled },
];

const STATUS_STYLES: Record<string, string> = {
  pending: "bg-yellow-50 text-yellow-700",
  verified: "bg-green-50 text-green-700",
  cancelled: "bg-red-50 text-red-700",
};

const PAGE_SIZE = 20;

// ─── Receiving Page ────────────────────────────────────────────────────────────

export default function ReceivingPage() {
  const canEdit = useAuth().hasPermission("receiving", "canEdit");
  const [notes, setNotes] = useState<DeliveryNoteListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchNotes = useCallback(
    async (
      currentPage: number,
      status: string,
      searchText: string,
      from: string,
      to: string
    ) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ page: String(currentPage), limit: String(PAGE_SIZE) });
        if (status) params.set("status", status);
        if (searchText) params.set("search", searchText);
        if (from) params.set("date_from", from);
        if (to) params.set("date_to", to);
        const res = await apiFetch<ListResponse>(`/delivery-notes?${params}`);
        setNotes(res.data);
        setTotal(res.total);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "โหลดใบรับสินค้าไม่สำเร็จ"
        );
      } finally {
        setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    fetchNotes(page, statusFilter, search, dateFrom, dateTo);
  }, [page, statusFilter, search, dateFrom, dateTo, fetchNotes]);

  // The API leaves prices out for users who may not see them
  const hasPrices = notes.some((n) => n.grand_total !== undefined);
  const columns = hasPrices ? 11 : 8;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <DashboardLayout>
      <div className="px-4 sm:px-8 py-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              รับสินค้าเข้า
            </h1>
            <p className="text-sm text-gray-500 mt-1">
              ใบรับสินค้า {total} ใบ
            </p>
          </div>
          {canEdit && (
            <Link
              href="/receiving/new"
              className="inline-flex items-center gap-2 px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors shadow-sm"
            >
              <span>+</span> รับของใหม่
            </Link>
          )}
        </div>

        {/* Filters */}
        <div className="flex flex-wrap gap-3 mb-6">
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          >
            {STATUS_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <input
            type="text"
            placeholder="ค้นหาเลขเอกสาร ผู้จำหน่าย รหัสอะไหล่ เลขตัวถัง…"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 w-full sm:w-80"
          />

          <div className="flex items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
            <span className="text-sm text-gray-400">–</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setPage(1);
              }}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
          </div>
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {/* Table */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50">
                  <th className="text-left px-5 py-3 font-medium text-gray-500">
                    เลขที่ใบรับ
                  </th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">
                    เลขที่เอกสาร
                  </th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">
                    ผู้จำหน่าย
                  </th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">
                    วันที่รับ
                  </th>
                  <th className="text-center px-5 py-3 font-medium text-gray-500">
                    จำนวนรายการ
                  </th>
                  {hasPrices && ["ราคาก่อน VAT", "ยอด VAT", "ราคารวม VAT"].map((label) => (
                    <th key={label} className="text-right px-5 py-3 font-medium text-gray-500">
                      {label}
                    </th>
                  ))}
                  <th className="text-left px-5 py-3 font-medium text-gray-500">
                    ครบกำหนดชำระ
                  </th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">
                    สถานะ
                  </th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i} className="border-b border-gray-50">
                      {Array.from({ length: columns }).map((__, j) => (
                        <td key={j} className="px-5 py-3">
                          <div className="h-4 bg-gray-100 rounded animate-pulse" />
                        </td>
                      ))}
                    </tr>
                  ))
                ) : notes.length === 0 ? (
                  <tr>
                    <td
                      colSpan={columns}
                      className="px-5 py-12 text-center text-sm text-gray-400"
                    >
                      ไม่พบใบรับสินค้า{" "}
                      {canEdit && (
                        <Link href="/receiving/new" className="text-primary-600 hover:underline">
                          รับของใหม่?
                        </Link>
                      )}
                    </td>
                  </tr>
                ) : (
                  notes.map((note) => (
                    <tr
                      key={note.id}
                      className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                    >
                      <td className="px-5 py-3 font-mono font-medium text-gray-900">
                        {note.note_number}
                      </td>
                      <td className="px-5 py-3 font-mono text-gray-600">
                        {note.supplier_doc_number ?? "—"}
                      </td>
                      <td className="px-5 py-3 text-gray-700">
                        {note.supplier_name}
                      </td>
                      <td className="px-5 py-3 text-gray-600">
                        {formatDate(note.received_date)}
                      </td>
                      <td className="px-5 py-3 text-center text-gray-600">
                        {note.item_count}
                      </td>
                      {hasPrices && (
                        <>
                          <td className="px-5 py-3 text-right text-gray-600 tabular-nums">
                            {formatPrice(note.subtotal)}
                          </td>
                          <td className="px-5 py-3 text-right text-gray-600 tabular-nums">
                            {formatPrice(note.vat_amount)}
                          </td>
                          <td className="px-5 py-3 text-right text-gray-900 font-medium tabular-nums">
                            {formatPrice(note.grand_total)}
                          </td>
                        </>
                      )}
                      <td className="px-5 py-3 text-gray-600">
                        {formatDate(note.due_date)}
                      </td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            STATUS_STYLES[note.status] ??
                            "bg-gray-100 text-gray-500"
                          }`}
                        >
                          {TH.grnStatus[note.status] ?? note.status}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Link
                          href={`/receiving/${note.id}`}
                          className="text-primary-600 hover:text-primary-700 text-xs font-medium"
                        >
                          ดูรายละเอียด
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {!loading && totalPages > 1 && (
            <div className="flex items-center justify-between px-5 py-3 border-t border-gray-100 bg-gray-50">
              <span className="text-xs text-gray-500">
                หน้า {page} จาก {totalPages}
              </span>
              <div className="flex gap-2">
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="px-3 py-1.5 text-xs rounded-md border border-gray-300 bg-white text-gray-600 disabled:opacity-40 hover:bg-gray-50 transition-colors"
                >
                  ก่อนหน้า
                </button>
                <button
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1.5 text-xs rounded-md border border-gray-300 bg-white text-gray-600 disabled:opacity-40 hover:bg-gray-50 transition-colors"
                >
                  ถัดไป
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
