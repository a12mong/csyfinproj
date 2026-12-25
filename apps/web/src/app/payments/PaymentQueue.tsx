"use client";

import { useCallback, useEffect, useState } from "react";
import type { PaginatedResponse } from "@csyfinproj/shared";
import { apiFetch } from "@/lib/api";
import { formatPrice, todayLocalISO, toNum } from "@/lib/format";
import { alertError, confirm, promptAmount, toastSuccess } from "@/lib/swal";
import { PaymentCard, payerName, type PaymentActions } from "./PaymentCard";
import { RejectDialog } from "./RejectDialog";
import { itemLabel, isWithoutAmount, useLatest } from "./helpers";
import type { PaymentRow } from "./types";
import { Notice } from "./ui";

type Tab = "pending" | "approved" | "rejected" | "all";

/** `day` = what the date box filters on. A slip of last month decided today belongs to today's work */
const TABS: Record<Tab, { label: string; query: string; day?: { param: string; label: string } }> = {
  pending: { label: "รออนุมัติ", query: "verified=false" },
  approved: {
    label: "อนุมัติแล้ว",
    query: "verified=true",
    day: { param: "decided_on", label: "วันที่ชำระหรืออนุมัติ" },
  },
  rejected: { label: "ปฏิเสธแล้ว", query: "rejected=true", day: { param: "decided_on", label: "วันที่ปฏิเสธ" } },
  all: { label: "ทั้งหมด", query: "", day: { param: "date", label: "วันที่ชำระ" } },
};

const PAGE_SIZE = 20;

const summaryOf = (p: PaymentRow, amount = toNum(p.amount)) =>
  [amount > 0 && formatPrice(amount), itemLabel(p), payerName(p), p.contract?.contractNumber].filter(Boolean).join(" · ");

export function PaymentQueue({
  canApprove,
  ownEntriesOf,
  version,
  onChanged,
}: {
  canApprove: boolean;
  /** This user may not approve what they recorded themselves */
  ownEntriesOf?: string;
  /** Raised when payments changed: load the list again */
  version: number;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>("pending");
  // Everything that waits is listed, however old; the other tabs open on today
  const [date, setDate] = useState(todayLocalISO());
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<{ rows: PaymentRow[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<PaymentRow | null>(null);
  const [slip, setSlip] = useState<string | null>(null);
  const begin = useLatest();

  const load = useCallback(async () => {
    const isCurrent = begin();
    const params = new URLSearchParams(TABS[tab].query);
    const { day } = TABS[tab];
    if (day && date) params.set(day.param, date);
    params.set("page", String(page));
    params.set("limit", String(PAGE_SIZE));
    try {
      const res = await apiFetch<PaginatedResponse<PaymentRow>>(`/payments?${params}`);
      if (!isCurrent()) return;
      const lastPage = Math.max(1, Math.ceil(res.total / PAGE_SIZE));
      if (page > lastPage) {
        // The last row of the last page was just decided
        setPage(lastPage);
        return;
      }
      setError(null);
      setResult({ rows: res.data, total: res.total });
    } catch (err) {
      if (!isCurrent()) return;
      setResult({ rows: [], total: 0 });
      setError(err instanceof Error ? err.message : "โหลดรายการรับชำระไม่สำเร็จ");
    }
  }, [begin, tab, date, page]);

  useEffect(() => {
    load();
  }, [load, version]);

  function show(next: { tab?: Tab; date?: string; page?: number }) {
    setResult(null);
    if (next.tab) setTab(next.tab);
    if (next.date !== undefined) setDate(next.date);
    setPage(next.page ?? 1);
  }

  async function decide(payment: PaymentRow, body: Record<string, unknown>, done: string) {
    setBusyId(payment.id);
    try {
      await apiFetch(`/payments/${payment.id}/verify`, { method: "PATCH", body: JSON.stringify(body) });
      toastSuccess(done);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setBusyId(null);
      // Also after a refusal: someone else may have decided it already
      onChanged();
    }
  }

  async function approve(payment: PaymentRow) {
    // Slips that came in through LINE have no amount yet — staff read it off the slip
    let amount: number | undefined;
    if (isWithoutAmount(payment)) {
      const entered = await promptAmount({
        title: "ยอดเงินตามสลิป",
        text: "สลิปนี้ส่งมาทาง LINE และยังไม่มียอดเงิน กรุณากรอกยอดตามสลิปก่อนอนุมัติ",
        confirmText: "ถัดไป",
      });
      if (entered === null) return;
      amount = entered;
    }
    const isFee = payment.purpose === "late_fee";
    const ok = await confirm({
      title: "อนุมัติการชำระ?",
      text: `${summaryOf(payment, amount)} — ${isFee ? "ค่าปรับไม่ออกใบกำกับภาษี" : "ระบบจะออกใบกำกับภาษีให้อัตโนมัติ"}`,
      confirmText: "อนุมัติ",
    });
    if (!ok) return;
    await decide(
      payment,
      { verified: true, ...(amount !== undefined && { amount }) },
      isFee ? "อนุมัติค่าปรับแล้ว" : "อนุมัติและออกใบกำกับภาษีแล้ว"
    );
  }

  const actions: PaymentActions = {
    onApprove: canApprove ? approve : undefined,
    onReject: canApprove ? setRejecting : undefined,
    onShowSlip: setSlip,
  };
  const { day } = TABS[tab];
  const pages = Math.max(1, Math.ceil((result?.total ?? 0) / PAGE_SIZE));

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm flex flex-col self-start">
      <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-base font-semibold text-gray-900">รายการรับชำระ</h2>
          <div className="flex items-center gap-2 text-xs">
            {!day ? (
              <span className="text-gray-500">แสดงทุกวันที่</span>
            ) : (
              <>
                <label htmlFor="queue-date" className="text-gray-500">
                  {day.label}
                </label>
                <input
                  id="queue-date"
                  type="date"
                  value={date}
                  onChange={(e) => show({ date: e.target.value })}
                  className="rounded-lg border border-gray-300 px-2 py-1 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
                />
                {date && (
                  <button
                    type="button"
                    onClick={() => show({ date: "" })}
                    className="font-medium text-primary-600 hover:text-primary-700"
                  >
                    ทุกวัน
                  </button>
                )}
              </>
            )}
            <button type="button" onClick={load} className="font-medium text-primary-600 hover:text-primary-700">
              รีเฟรช
            </button>
          </div>
        </div>
        <div className="flex gap-1.5 bg-gray-100 p-1 rounded-lg">
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tab === t}
              onClick={() => tab !== t && show({ tab: t })}
              className={`flex-1 py-1 text-xs font-semibold rounded-md transition-colors ${
                tab === t ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-900"
              }`}
            >
              {TABS[t].label}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="px-5 pt-4">
          <Notice tone="error">{error}</Notice>
        </div>
      )}

      <div className="divide-y divide-gray-100 overflow-y-auto max-h-[900px] flex-1">
        {!result
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="px-5 py-4">
                <div className="h-4 bg-gray-100 rounded animate-pulse mb-2" />
                <div className="h-3 bg-gray-50 rounded animate-pulse w-2/3" />
              </div>
            ))
          : result.rows.map((p) => (
              <PaymentCard
                key={p.id}
                payment={p}
                busy={busyId === p.id}
                isOwnEntry={!!ownEntriesOf && p.recordedBy?.id === ownEntriesOf}
                {...actions}
              />
            ))}
        {result && result.rows.length === 0 && !error && (
          <div className="px-5 py-12 text-center text-sm text-gray-400">
            {tab === "pending" ? "ไม่มีรายการรออนุมัติ" : "ไม่มีรายการรับชำระตามเงื่อนไข"}
          </div>
        )}
      </div>

      {result && result.total > 0 && (
        <div className="flex items-center justify-between border-t border-gray-100 px-5 py-3 text-xs text-gray-600">
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => show({ page: page - 1 })}
            className="rounded-md border border-gray-300 px-3 py-1 font-medium disabled:opacity-40 enabled:hover:border-gray-400"
          >
            ก่อนหน้า
          </button>
          <span>
            หน้า {page} / {pages} · ทั้งหมด {result.total} รายการ
          </span>
          <button
            type="button"
            disabled={page >= pages}
            onClick={() => show({ page: page + 1 })}
            className="rounded-md border border-gray-300 px-3 py-1 font-medium disabled:opacity-40 enabled:hover:border-gray-400"
          >
            ถัดไป
          </button>
        </div>
      )}

      {rejecting && (
        <RejectDialog
          summary={summaryOf(rejecting)}
          onClose={() => setRejecting(null)}
          onReject={async (reason) => {
            await decide(rejecting, { verified: false, notes: reason }, "ปฏิเสธการชำระแล้ว");
            setRejecting(null);
          }}
        />
      )}
      {slip && <SlipPopup url={slip} onClose={() => setSlip(null)} />}
    </div>
  );
}

function SlipPopup({ url, onClose }: { url: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-6" onClick={onClose}>
      <div className="relative max-w-3xl max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          onClick={onClose}
          className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-white text-gray-700 shadow-lg text-lg font-bold flex items-center justify-center hover:bg-gray-100"
          aria-label="ปิด"
        >
          ×
        </button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="สลิปโอนเงิน" className="max-h-[85vh] max-w-full rounded-lg shadow-2xl object-contain bg-white" />
      </div>
    </div>
  );
}
