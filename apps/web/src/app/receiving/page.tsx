"use client";

import { Suspense, useEffect, useRef, useState, useCallback } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import DateInput from "@/components/DateInput";
import BikeReceivingModal from "@/components/receiving/BikeReceivingModal";
import Select from "@/components/Select";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { STAGE_LABELS, STAGE_TONES } from "@/lib/bikeReceiving";
import { formatDate, formatPrice, TH } from "@/lib/format";
import type { DeliveryNoteHeaderApi } from "@/lib/receiving";
import { Segments } from "@/components/Tabs";
import { Badge, Button, buttonClass, Card, EmptyRow, filterClass, HeadRow, Input, LoadingRows, Notice, PageHeader, Pager, Th, type Tone } from "@/components/ui";

// ─── API shapes (snake_case from backend) ─────────────────────────────────────

interface DeliveryNoteListItem extends DeliveryNoteHeaderApi {
  item_count: number;
  /** Only on notes received on the old form, where one line can hold several motorcycles */
  bike_count?: number;
  expected_count: number | null;
  submitted_at: string | null;
  /** Only on notes of the new receiving window */
  bike_progress?: { listed: number; received: number; invoiced: number };
}

interface ListResponse {
  data: DeliveryNoteListItem[];
  total: number;
  page: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

type Goods = "motorcycle" | "parts";

const TABS: Array<{ value: Goods; label: string }> = [
  { value: "motorcycle", label: "รถจักรยานยนต์" },
  { value: "parts", label: "อะไหล่และอุปกรณ์" },
];

/** Values are the filter's part of the query string */
const STATUS_OPTIONS: Record<Goods, Array<{ value: string; label: string }>> = {
  motorcycle: [
    { value: "", label: "ทุกสถานะ" },
    { value: "stage=receiving", label: STAGE_LABELS.receiving },
    { value: "stage=submitted", label: STAGE_LABELS.submitted },
    { value: "status=verified", label: STAGE_LABELS.approved },
    { value: "status=cancelled", label: STAGE_LABELS.cancelled },
  ],
  parts: [
    { value: "", label: "ทุกสถานะ" },
    { value: "status=pending", label: TH.grnStatus.pending },
    { value: "status=verified", label: TH.grnStatus.verified },
    { value: "status=cancelled", label: TH.grnStatus.cancelled },
  ],
};

const STATUS_TONES: Record<string, Tone> = {
  pending: "amber",
  verified: "green",
  cancelled: "red",
};

const PAGE_SIZE = 20;

// ─── Motorcycles ──────────────────────────────────────────────────────────────

/** Notes with motorcycles, laid out to be read on a phone as well */
function BikeNotes({ notes, onOpen }: { notes: DeliveryNoteListItem[]; onOpen: (id: string) => void }) {
  return (
    <ul className="divide-y divide-gray-100">
      {notes.map((note) => {
        const progress = note.bike_progress;
        const stage =
          note.status === "cancelled"
            ? "cancelled"
            : note.status === "verified"
              ? "approved"
              : note.submitted_at || !progress
                ? "submitted"
                : "receiving";
        const target = Math.max(progress?.listed ?? 0, progress?.received ?? 0, note.expected_count ?? 0);
        const row = (
          <>
            <span className="min-w-0 sm:col-span-4">
              <span className="block font-mono text-sm font-semibold text-gray-900">{note.note_number}</span>
              <span className="block truncate text-xs text-gray-500">{note.supplier_name}</span>
            </span>
            <span className="justify-self-end sm:order-last sm:col-span-2">
              <Badge tone={STAGE_TONES[stage]}>{STAGE_LABELS[stage]}</Badge>
            </span>
            <span className="text-xs text-gray-600 sm:col-span-3">
              <span className="block">{formatDate(note.received_date)}</span>
              <span className="block truncate">ใบส่งของ {note.supplier_doc_number ?? "—"}</span>
            </span>
            <span className="justify-self-end text-right text-sm sm:col-span-3 sm:justify-self-start sm:text-left">
              <span className="block font-semibold tabular-nums text-gray-900">
                {stage === "receiving" ? target : progress?.received ?? note.bike_count ?? 0} คัน
              </span>
              {/* Before it is submitted these are the bikes compared with the paper, which can be left out */}
              {stage === "receiving" && !!progress?.received && (
                <span className="block text-xs text-gray-600">เทียบกับตัวรถแล้ว {progress.received}</span>
              )}
              {stage === "approved" &&
                progress &&
                (progress.invoiced < progress.received ? (
                  <span className="block text-xs text-amber-700">
                    รอใบกำกับ {progress.received - progress.invoiced} คัน
                  </span>
                ) : (
                  <span className="block text-xs text-green-700">ใบกำกับครบแล้ว</span>
                ))}
            </span>
          </>
        );
        const style =
          "grid w-full grid-cols-2 items-center gap-x-4 gap-y-2 px-4 py-3 text-left transition-colors hover:bg-gray-50 sm:grid-cols-12 sm:px-5";
        return (
          <li key={note.id}>
            {progress ? (
              <button type="button" onClick={() => onOpen(note.id)} className={style}>
                {row}
              </button>
            ) : (
              // Received on the old form, prices included
              <Link href={`/receiving/${note.id}`} className={style}>
                {row}
              </Link>
            )}
          </li>
        );
      })}
    </ul>
  );
}

// ─── Receiving Page ────────────────────────────────────────────────────────────

export default function ReceivingPage() {
  return (
    // useSearchParams needs a boundary to be built as a static page
    <Suspense>
      <Receiving />
    </Suspense>
  );
}

function Receiving() {
  const canEdit = useAuth().hasPermission("receiving", "canEdit");
  const router = useRouter();
  const params = useSearchParams();
  const [goods, setGoods] = useState<Goods>(params.get("goods") === "parts" ? "parts" : "motorcycle");
  /** Note shown in the window; id null = a new one */
  const [opened, setOpened] = useState<{ id: string | null } | null>(null);
  const changed = useRef(false);
  const [notes, setNotes] = useState<DeliveryNoteListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // A link to one note, e.g. from a motorcycle or an invoice
  const linked = params.get("open");
  useEffect(() => {
    if (linked) setOpened({ id: linked });
  }, [linked]);

  const latest = useRef(0);
  const fetchNotes = useCallback(
    async (
      kind: Goods,
      currentPage: number,
      status: string,
      searchText: string,
      from: string,
      to: string
    ) => {
      const request = ++latest.current;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams(status);
        params.set("goods", kind);
        params.set("page", String(currentPage));
        params.set("limit", String(PAGE_SIZE));
        if (searchText) params.set("search", searchText);
        if (from) params.set("date_from", from);
        if (to) params.set("date_to", to);
        const res = await apiFetch<ListResponse>(`/delivery-notes?${params}`);
        if (request !== latest.current) return;
        setNotes(res.data);
        setTotal(res.total);
      } catch (err) {
        if (request !== latest.current) return;
        setError(
          err instanceof Error ? err.message : "โหลดใบรับสินค้าไม่สำเร็จ"
        );
      } finally {
        if (request === latest.current) setLoading(false);
      }
    },
    []
  );

  const refresh = useCallback(
    () => fetchNotes(goods, page, statusFilter, search, dateFrom, dateTo),
    [goods, page, statusFilter, search, dateFrom, dateTo, fetchNotes]
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);

  function closeNote() {
    setOpened(null);
    if (linked) router.replace("/receiving");
    if (changed.current) void refresh();
    changed.current = false;
  }

  function changeGoods(next: Goods) {
    if (next === goods) return;
    setGoods(next);
    setStatusFilter("");
    setPage(1);
    // Rows of the other kind don't fit the new columns
    setNotes([]);
  }

  const receiveBikes = () => setOpened({ id: null });

  // The API leaves prices out for users who may not see them
  const hasPrices = notes.some((n) => n.grand_total !== undefined);
  const columns = hasPrices ? 9 : 6;

  return (
    <DashboardLayout>
      <div className="px-4 sm:px-8 py-6">
        {/* Header */}
        <PageHeader title="รับสินค้าเข้า" note={`ใบรับสินค้า ${total} ใบ`} className="mb-5">
          {canEdit &&
            (goods === "motorcycle" ? (
              <Button onClick={receiveBikes} variant="primary" className="whitespace-nowrap">
                <span>+</span> รับรถเข้า
              </Button>
            ) : (
              <Link href="/receiving/new" className={buttonClass({ variant: "primary", className: "whitespace-nowrap" })}>
                <span>+</span> รับอะไหล่
              </Link>
            ))}
        </PageHeader>

        <div className="mb-5 w-full sm:w-fit">
          <Segments label="ชนิดสินค้า" options={TABS} value={goods} onChange={changeGoods} />
        </div>

        {/* Filters */}
        <div className="flex flex-wrap gap-3 mb-6">
          <Select
            aria-label="สถานะ"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className={filterClass}
          >
            {STATUS_OPTIONS[goods].map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </Select>

          <Input
            placeholder={
              goods === "motorcycle" ? "ค้นหาเลขเอกสาร ผู้จำหน่าย เลขตัวถัง…" : "ค้นหาเลขเอกสาร ผู้จำหน่าย รหัสอะไหล่…"
            }
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            className="sm:w-80"
          />

          <div className="flex items-center gap-2">
            <DateInput
              compact
              aria-label="รับตั้งแต่วันที่"
              value={dateFrom}
              onChange={(day) => {
                setDateFrom(day);
                setPage(1);
              }}
              className={filterClass}
            />
            <span className="text-sm text-gray-400">–</span>
            <DateInput
              compact
              aria-label="รับถึงวันที่"
              value={dateTo}
              onChange={(day) => {
                setDateTo(day);
                setPage(1);
              }}
              className={filterClass}
            />
          </div>
        </div>

        {error && (
          <Notice tone="error" className="mb-4">{error}</Notice>
        )}

        {/* Table */}
        <Card className="overflow-hidden">
          {goods === "motorcycle" ? (
            loading && notes.length === 0 ? (
              <div className="space-y-3 p-5">
                {Array.from({ length: 6 }).map((_, i) => (
                  <div key={i} className="h-10 animate-pulse rounded bg-gray-100" />
                ))}
              </div>
            ) : notes.length === 0 ? (
              <p className="px-5 py-12 text-center text-sm text-gray-400">
                ไม่พบใบรับรถ{" "}
                {canEdit && (
                  <Button onClick={receiveBikes} variant="link">รับรถเข้า?</Button>
                )}
              </p>
            ) : (
              <BikeNotes notes={notes} onOpen={(id) => setOpened({ id })} />
            )
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <HeadRow>
                    <Th>เลขที่ใบรับ</Th>
                    <Th>ผู้จำหน่าย</Th>
                    <Th>วันที่รับ</Th>
                    <Th align="center">รายการ</Th>
                    {hasPrices && ["ราคาก่อน VAT", "ยอด VAT", "ราคารวม VAT"].map((label) => (
                      <Th key={label} align="right">{label}</Th>
                    ))}
                    <Th>สถานะ</Th>
                    <Th />
                  </HeadRow>
                </thead>
                <tbody>
                  {loading ? (
                    <LoadingRows columns={columns} rows={6} />
                  ) : notes.length === 0 ? (
                    <EmptyRow columns={columns}>ไม่พบใบรับสินค้า{" "}
                        {canEdit && (
                          <Link href="/receiving/new" className="text-primary-600 hover:underline">
                            รับอะไหล่?
                          </Link>
                        )}</EmptyRow>
                  ) : (
                    notes.map((note) => (
                      <tr
                        key={note.id}
                        className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                      >
                        <td className="px-5 py-3 font-mono font-medium text-gray-900">
                          {note.note_number}
                          {note.supplier_doc_number && (
                            <p className="text-xs font-normal text-gray-500">{note.supplier_doc_number}</p>
                          )}
                        </td>
                        <td className="px-5 py-3 text-gray-700">
                          {note.supplier_name}
                        </td>
                        <td className="px-5 py-3 text-gray-600">
                          {formatDate(note.received_date)}
                          {note.due_date && (
                            <p className="whitespace-nowrap text-xs text-gray-500">ครบกำหนด {formatDate(note.due_date)}</p>
                          )}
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
                        <td className="px-5 py-3">
                          <Badge tone={STATUS_TONES[note.status] ?? "gray"}>{TH.grnStatus[note.status] ?? note.status}</Badge>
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
          )}

          {/* Pagination */}
          <Pager inCard page={page} pageSize={PAGE_SIZE} total={total} disabled={loading} onChange={setPage} />
        </Card>
      </div>
      {opened && (
        <BikeReceivingModal
          key={opened.id ?? "new"}
          noteId={opened.id}
          onClose={closeNote}
          onChanged={() => {
            changed.current = true;
          }}
        />
      )}
    </DashboardLayout>
  );
}
