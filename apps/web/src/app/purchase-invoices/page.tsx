"use client";

import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import PurchaseInvoiceModal from "@/components/purchase-invoices/PurchaseInvoiceModal";
import Select from "@/components/Select";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { messageOf } from "@/lib/bikeReceiving";
import { formatDate } from "@/lib/format";
import {
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_TONES,
  type InvoiceStatus,
  type PurchaseInvoiceRowApi,
} from "@/lib/purchaseInvoices";
import { amountText } from "@/lib/receiving";
import { Badge, Button, filterClass, Input, Notice, PageHeader, Pager } from "@/components/ui";

const PAGE_SIZE = 20;

interface ListResponse {
  data: PurchaseInvoiceRowApi[];
  total: number;
  waiting_bikes: number;
}

export default function PurchaseInvoicesPage() {
  return (
    // useSearchParams needs a boundary to be built as a static page
    <Suspense>
      <PurchaseInvoices />
    </Suspense>
  );
}

function PurchaseInvoices() {
  const allowed = useAuth().hasAction("receiving", "purchase_invoice");
  const router = useRouter();
  const params = useSearchParams();
  const [list, setList] = useState<ListResponse | null>(null);
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState<InvoiceStatus | "">("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  /** Invoice shown in the window; id null = a new one */
  const [opened, setOpened] = useState<{ id: string | null; note?: string } | null>(null);
  const changed = useRef(false);

  // Links from a delivery note (?note=) or a motorcycle (?open=)
  const openId = params.get("open");
  const noteId = params.get("note");
  useEffect(() => {
    if (openId) setOpened({ id: openId });
    else if (noteId) setOpened({ id: null, note: noteId });
  }, [openId, noteId]);

  const latest = useRef(0);
  const load = useCallback(async () => {
    if (!allowed) return;
    const request = ++latest.current;
    setError(null);
    try {
      const query = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
      if (status) query.set("status", status);
      if (search.trim()) query.set("search", search.trim());
      const res = await apiFetch<ListResponse>(`/purchase-invoices?${query}`);
      if (request === latest.current) setList(res);
    } catch (err) {
      if (request === latest.current) setError(messageOf(err, "โหลดใบกำกับไม่สำเร็จ"));
    }
  }, [allowed, page, status, search]);
  useEffect(() => {
    void load();
  }, [load]);

  function close() {
    setOpened(null);
    if (openId || noteId) router.replace("/purchase-invoices");
    if (changed.current) void load();
    changed.current = false;
  }

  if (!allowed) {
    return (
      <DashboardLayout>
        <div className="px-4 py-6 sm:px-8">
          <Notice tone="error">ไม่มีสิทธิ์ทำใบกำกับภาษีซื้อ</Notice>
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <div className="px-4 py-6 sm:px-8">
        <PageHeader title="ใบกำกับภาษีซื้อ" note="ผูกรถที่รับแล้วกับใบกำกับ และบันทึกต้นทุนต่อคัน" className="mb-5">
          <Button onClick={() => setOpened({ id: null })} variant="primary">
            <span>+</span> บันทึกใบกำกับ
          </Button>
        </PageHeader>

        {list && list.waiting_bikes > 0 && (
          <button
            type="button"
            onClick={() => setOpened({ id: null })}
            className="mb-5 w-full rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-left text-sm text-amber-900 transition-colors hover:bg-amber-100"
          >
            รถที่รับแล้ว <span className="font-bold">{list.waiting_bikes} คัน</span> ยังไม่มีใบกำกับและยังไม่มีต้นทุน
          </button>
        )}

        <div className="mb-5 flex flex-wrap gap-3">
          <Select
            value={status}
            aria-label="สถานะ"
            onChange={(e) => {
              setStatus(e.target.value as InvoiceStatus | "");
              setPage(1);
            }}
            className={filterClass}
          >
            <option value="">ทุกสถานะ</option>
            {(Object.keys(INVOICE_STATUS_LABELS) as InvoiceStatus[]).map((value) => (
              <option key={value} value={value}>
                {INVOICE_STATUS_LABELS[value]}
              </option>
            ))}
          </Select>
          <Input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="ค้นหาเลขใบกำกับ ผู้จำหน่าย เลขตัวถัง ใบส่งของ…"
            className="sm:w-96"
          />
        </div>

        {error && (
          <Notice tone="error" className="mb-4">{error}</Notice>
        )}

        <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          {!list ? (
            !error && (
              <div className="space-y-3 p-5">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-10 animate-pulse rounded bg-gray-100" />
                ))}
              </div>
            )
          ) : list.data.length === 0 ? (
            <p className="px-5 py-12 text-center text-sm text-gray-400">ไม่พบใบกำกับภาษีซื้อ</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {list.data.map((invoice) => (
                <li key={invoice.id}>
                  <button
                    type="button"
                    onClick={() => setOpened({ id: invoice.id })}
                    className="grid w-full grid-cols-2 items-center gap-x-4 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-gray-50 sm:grid-cols-12 sm:px-5"
                  >
                    <span className="min-w-0 sm:col-span-4">
                      <span className="block font-mono text-sm font-semibold text-gray-900">{invoice.invoice_number}</span>
                      <span className="block truncate text-xs text-gray-500">{invoice.supplier_name}</span>
                    </span>
                    <span className="justify-self-end sm:order-last sm:col-span-2">
                      <Badge tone={INVOICE_STATUS_TONES[invoice.status]}>{INVOICE_STATUS_LABELS[invoice.status]}</Badge>
                    </span>
                    <span className="min-w-0 text-xs text-gray-600 sm:col-span-4">
                      <span className="block">
                        {formatDate(invoice.invoice_date)} · {invoice.bike_count} คัน
                      </span>
                      <span className="block truncate">{invoice.note_numbers.join(", ")}</span>
                    </span>
                    <span className="justify-self-end text-right sm:col-span-2">
                      <span className="block text-sm font-semibold tabular-nums text-gray-900">
                        {amountText(invoice.grand_total)}
                      </span>
                      <span className="block text-xs text-gray-500">VAT {amountText(invoice.vat_amount)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {list && <Pager inCard page={page} pageSize={PAGE_SIZE} total={list.total} onChange={setPage} />}
        </div>
      </div>
      {opened && (
        <PurchaseInvoiceModal
          key={opened.id ?? "new"}
          invoiceId={opened.id}
          fromNoteId={opened.note}
          onClose={close}
          onChanged={() => {
            changed.current = true;
          }}
        />
      )}
    </DashboardLayout>
  );
}
