"use client";

import { useCallback, useEffect, useState } from "react";
import DateInput from "@/components/DateInput";
import { NavTabs, Pills } from "@/components/Tabs";
import { apiFetch } from "@/lib/api";
import { formatPrice, todayLocalISO } from "@/lib/format";
import { alertError, confirm, promptAmount, toastSuccess } from "@/lib/swal";
import { BillCard, type Saving } from "./BillCard";
import { RejectDialog } from "./RejectDialog";
import { customerOf, listItems, totalOf } from "./bills";
import { isExpected, isWithoutAmount, itemLabel, makesInvoice, useLatest } from "./helpers";
import type { BillPayment, BillsResponse, PaymentBill } from "./types";
import { Notice, inputClass } from "./ui";

type Tab = "pending" | "approved" | "rejected" | "all";
type Kind = keyof BillsResponse["counts"];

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

const KINDS: Record<Kind, string> = {
  all: "ทั้งหมด",
  sale: "บิลขายรถ",
  contract: "ค่างวด",
  wholesale: "ขายส่ง",
  deposit: "มัดจำ/ฝาก",
};

/** Bills on one page */
const PAGE_SIZE = 20;

export function BillList({
  canApprove,
  canIssue,
  ownEntriesOf,
  version,
  onChanged,
}: {
  canApprove: boolean;
  /** May write receipts */
  canIssue: boolean;
  /** This user may not approve what they recorded themselves */
  ownEntriesOf?: string;
  /** Raised when payments changed: load the list again */
  version: number;
  onChanged: () => void;
}) {
  const [tab, setTab] = useState<Tab>("pending");
  const [kind, setKind] = useState<Kind>("all");
  // Everything that waits is listed, however old; the other tabs open on today
  const [date, setDate] = useState(todayLocalISO());
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<BillsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<Saving | null>(null);
  const [rejecting, setRejecting] = useState<{ bill: PaymentBill; payments: BillPayment[] } | null>(null);
  const [slip, setSlip] = useState<string | null>(null);
  const begin = useLatest();
  const { day } = TABS[tab];

  const load = useCallback(async () => {
    const isCurrent = begin();
    const params = new URLSearchParams(TABS[tab].query);
    const { day } = TABS[tab];
    if (day && date) params.set(day.param, date);
    if (kind !== "all") params.set("kind", kind);
    if (search) params.set("q", search);
    params.set("page", String(page));
    params.set("limit", String(PAGE_SIZE));
    try {
      const res = await apiFetch<BillsResponse>(`/payments/bills?${params}`);
      if (!isCurrent()) return;
      const lastPage = Math.max(1, Math.ceil(res.total / PAGE_SIZE));
      if (page > lastPage) {
        // The last bill of the last page was just decided
        setPage(lastPage);
        return;
      }
      setError(null);
      setResult(res);
    } catch (err) {
      if (!isCurrent()) return;
      setResult({ data: [], total: 0, counts: { all: 0, sale: 0, contract: 0, wholesale: 0, deposit: 0 } });
      setError(err instanceof Error ? err.message : "โหลดรายการรับชำระไม่สำเร็จ");
    }
  }, [begin, tab, kind, date, search, page]);

  useEffect(() => {
    load();
  }, [load, version]);

  function show(next: { tab?: Tab; kind?: Kind; date?: string; page?: number }) {
    // The figures on the pills stay while only the page or the kind changes
    if (next.tab || next.date !== undefined) setResult(null);
    if (next.tab) setTab(next.tab);
    if (next.kind) setKind(next.kind);
    if (next.date !== undefined) setDate(next.date);
    setPage(next.page ?? 1);
  }

  // Search once the typing stops
  useEffect(() => {
    const q = typed.trim();
    if (q === search) return;
    const timer = setTimeout(() => {
      setSearch(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [typed, search]);

  /**
   * Save one decision for several payments, one after the other: each is checked and
   * gets its own tax invoice. Stops at the first that is refused and says how far it got.
   */
  async function decide(payments: BillPayment[], body: Record<string, unknown>, verb: string, done: string) {
    const ids = payments.map((p) => p.id);
    let count = 0;
    try {
      for (const id of ids) {
        setSaving({ ids, done: count });
        await apiFetch(`/payments/${id}/verify`, { method: "PATCH", body: JSON.stringify(body) });
        count++;
      }
      toastSuccess(done);
    } catch (err) {
      const message = err instanceof Error ? err.message : "บันทึกไม่สำเร็จ";
      alertError(
        ids.length === 1
          ? message
          : `${verb}แล้ว ${count} จาก ${ids.length} รายการ หยุดที่ ${itemLabel(payments[count]!)}: ${message}`
      );
    } finally {
      setSaving(null);
      // Also after a refusal: someone else may have decided it already
      onChanged();
    }
  }

  async function approve(bill: PaymentBill, payments: BillPayment[]) {
    // Slips that came in through LINE have no amount yet — staff read it off the slip.
    // Such a slip is always a section of its own.
    const [first] = payments;
    let amount: number | undefined;
    if (payments.length === 1 && isWithoutAmount(first!)) {
      const entered = await promptAmount({
        title: "ยอดเงินตามสลิป",
        text: "สลิปนี้ส่งมาทาง LINE และยังไม่มียอดเงิน กรุณากรอกยอดตามสลิปก่อนอนุมัติ",
        confirmText: "ถัดไป",
      });
      if (entered === null) return;
      amount = entered;
    }
    const total = formatPrice(amount ?? totalOf(payments));
    const invoices = payments.filter(makesInvoice).length;
    const items = amount === undefined ? listItems(payments) : itemLabel(first!);
    const ok = await confirm({
      title: payments.length === 1 ? `อนุมัติ ${total}?` : `อนุมัติ ${payments.length} รายการ รวม ${total}?`,
      text: [
        `${customerOf(bill)}: ${items}`,
        invoices > 0 ? `ระบบจะออกใบกำกับภาษีให้ ${invoices} ใบ` : "รายการนี้ไม่ออกใบกำกับภาษี",
        payments.some(isExpected) && "เงินไฟแนนซ์จะลงวันที่เงินเข้าเป็นวันนี้",
      ]
        .filter(Boolean)
        .join(" · "),
      confirmText: "อนุมัติ",
    });
    if (!ok) return;
    await decide(
      payments,
      { verified: true, ...(amount !== undefined && { amount }) },
      "อนุมัติ",
      invoices > 0 ? "อนุมัติและออกใบกำกับภาษีแล้ว" : "อนุมัติแล้ว"
    );
  }

  const pages = Math.max(1, Math.ceil((result?.total ?? 0) / PAGE_SIZE));
  const pills = (Object.keys(KINDS) as Kind[]).map((value) => ({
    value,
    label: result ? `${KINDS[value]} ${result.counts[value]}` : KINDS[value],
  }));
  const pageButton =
    "rounded-md border border-gray-300 bg-white px-3 py-1 font-medium disabled:opacity-40 enabled:hover:border-gray-400";

  return (
    <div>
      <NavTabs
        tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: TABS[value].label }))}
        value={tab}
        onChange={(value) => value !== tab && show({ tab: value as Tab })}
      />
      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="max-w-full overflow-x-auto">
          <Pills tabs={pills} value={kind} onChange={(value) => value !== kind && show({ kind: value as Kind })} />
        </div>
        <div className="flex flex-wrap items-center gap-3 lg:ml-auto lg:flex-nowrap">
          {day && (
            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="bill-date" className="text-gray-500">
                {day.label}
              </label>
              <DateInput
                id="bill-date"
                compact
                value={date}
                onChange={(day) => show({ date: day })}
                className="rounded-lg border border-gray-300 bg-white px-2 py-1.5 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
              {date && (
                <button
                  type="button"
                  onClick={() => show({ date: "" })}
                  className="whitespace-nowrap font-medium text-primary-600 hover:text-primary-700"
                >
                  ทุกวัน
                </button>
              )}
            </div>
          )}
          <div className="w-full lg:w-80">
            <input
              type="search"
              aria-label="ค้นหาบิล"
              placeholder="ค้นหาชื่อ เบอร์โทร เลขสัญญา เลขตัวถัง เลขเครื่อง…"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className={inputClass}
            />
          </div>
          <button
            type="button"
            onClick={load}
            className="hidden whitespace-nowrap text-xs font-medium text-primary-600 hover:text-primary-700 lg:block"
          >
            รีเฟรช
          </button>
        </div>
      </div>

      {error && <Notice tone="error">{error}</Notice>}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        {!result
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-56 animate-pulse rounded-xl bg-gray-100" />
            ))
          : result.data.map((bill) => (
              <BillCard
                key={`${bill.kind}:${bill.id}`}
                bill={bill}
                showState={tab === "all"}
                ownEntriesOf={ownEntriesOf}
                saving={saving}
                onShowSlip={setSlip}
                canIssue={canIssue}
                onReceipt={onChanged}
                onApprove={canApprove ? approve : undefined}
                onReject={canApprove ? (b, payments) => setRejecting({ bill: b, payments }) : undefined}
              />
            ))}
      </div>
      {result?.data.length === 0 && !error && (
        <div className="rounded-xl border border-gray-200 bg-white px-5 py-12 text-center text-sm text-gray-400">
          {search
            ? `ไม่พบรายการที่ตรงกับ “${search}”`
            : tab === "pending"
              ? "ไม่มีรายการรออนุมัติ"
              : "ไม่มีรายการรับชำระตามเงื่อนไข"}
          {day && date && (
            <button
              type="button"
              onClick={() => show({ date: "" })}
              className="mt-2 block w-full font-medium text-primary-600 hover:underline"
            >
              ดูทุกวัน
            </button>
          )}
        </div>
      )}

      {result && pages > 1 && (
        <div className="mt-4 flex items-center justify-between text-xs text-gray-600">
          <button type="button" disabled={page <= 1} onClick={() => show({ page: page - 1 })} className={pageButton}>
            ก่อนหน้า
          </button>
          <span>
            หน้า {page} / {pages} · ทั้งหมด {result.total} บิล
          </span>
          <button type="button" disabled={page >= pages} onClick={() => show({ page: page + 1 })} className={pageButton}>
            ถัดไป
          </button>
        </div>
      )}

      {rejecting && (
        <RejectDialog
          customer={customerOf(rejecting.bill)}
          payments={rejecting.payments}
          onClose={() => setRejecting(null)}
          onReject={async (reason) => {
            await decide(rejecting.payments, { verified: false, notes: reason }, "ปฏิเสธ", "ปฏิเสธการชำระแล้ว");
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
