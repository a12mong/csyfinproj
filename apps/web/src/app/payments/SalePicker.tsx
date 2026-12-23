"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { PaginatedResponse } from "@csyfinproj/shared";
import { apiFetch } from "@/lib/api";
import { TH, formatDate, formatPrice } from "@/lib/format";
import { bikeLabel, isLive, lookupError, useLatest } from "./helpers";
import type { PickerProps } from "./ContractPickers";
import type { Receivable, SaleDetail, SaleRow, Target } from "./types";
import { Label, Notice, ResultButton, SearchBox } from "./ui";

const MAX_RESULTS = 20;

export const buyerOf = (sale: SaleRow) => sale.buyerCustomer ?? sale.customer;
const itemKey = (r: Receivable) => `${r.purpose}:${r.addon_id ?? ""}`;

const saleLines = (sale: SaleRow) => [
  sale.motorcycle && bikeLabel(sale.motorcycle),
  `${TH.paymentMethod[sale.paymentMethod] ?? sale.paymentMethod} · ขายวันที่ ${formatDate(sale.saleDate)} · ${
    TH.saleStatus[sale.status] ?? sale.status
  }`,
];

interface SalePickerProps extends PickerProps {
  /** Item to preselect (?purpose= and ?addonId=) */
  initialPurpose?: string;
  initialAddonId?: string;
  onOpenContract: (contractId: string) => void;
  /** The chosen item with balances read again: what was typed stays */
  onRefresh: (target: Target) => void;
}

/** Money for the sale itself: down payment, finance payout, commission, add-ons, cash price. */
export function SalePicker({
  initialId,
  initialPurpose,
  initialAddonId,
  version,
  target,
  onSelect,
  onOpenContract,
  onRefresh,
}: SalePickerProps) {
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<{ rows: SaleRow[]; total: number } | null>(null);
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();
  const chosen = useRef<string | null>(null);

  const choose = useCallback(
    (detail: SaleDetail, item: Receivable | undefined) => {
      chosen.current = item ? itemKey(item) : null;
      onSelect(item ? { kind: "sale", sale: detail, item } : null, item?.outstanding);
    },
    [onSelect]
  );

  const load = useCallback(
    async (id: string, pick: (items: Receivable[]) => Receivable | undefined, isReload = false) => {
      const isCurrent = begin();
      setError(null);
      setLoading(true);
      try {
        const { data } = await apiFetch<{ data: SaleDetail }>(`/sales/${encodeURIComponent(id)}`);
        if (!isCurrent()) return;
        setSale(data);
        const payable = data.status === "cancelled" ? [] : (data.receivables ?? []).filter((r) => r.outstanding > 0);
        const item = pick(payable);
        if (isReload && item) onRefresh({ kind: "sale", sale: data, item });
        else choose(data, item);
      } catch (err) {
        if (isCurrent()) setError(lookupError(err, "รายการขาย"));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [begin, choose, onRefresh]
  );

  useEffect(() => {
    if (!initialId) return;
    load(initialId, (items) => {
      const matching = items.filter(
        (r) => (!initialPurpose || r.purpose === initialPurpose) && (!initialAddonId || r.addon_id === initialAddonId)
      );
      return matching.length === 1 ? matching[0] : undefined;
    });
  }, [initialId, initialPurpose, initialAddonId, load]);

  // Balances may have changed: read the sale again, keep the item if it is still owed
  const saleId = sale?.id;
  const seenVersion = useRef(version);
  useEffect(() => {
    if (seenVersion.current === version) return;
    seenVersion.current = version;
    if (saleId) load(saleId, (items) => items.find((r) => itemKey(r) === chosen.current), true);
  }, [version, saleId, load]);

  function reset() {
    begin();
    setLoading(false);
    setResults(null);
    setSale(null);
    setError(null);
    chosen.current = null;
    onSelect(null);
  }

  async function find() {
    const q = search.trim();
    if (!q) return;
    reset();
    const isCurrent = begin();
    setLoading(true);
    try {
      const res = await apiFetch<PaginatedResponse<SaleRow>>(`/sales?q=${encodeURIComponent(q)}&limit=${MAX_RESULTS}`);
      if (!isCurrent()) return;
      if (res.data.length === 0) setError("ไม่พบรายการขาย");
      else setResults({ rows: res.data, total: res.total });
    } catch (err) {
      if (isCurrent()) setError(lookupError(err, "รายการขาย"));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }

  const contract = sale?.linkedContract && isLive(sale.linkedContract.status) ? sale.linkedContract : null;
  const selectedKey = target?.kind === "sale" ? itemKey(target.item) : null;

  return (
    <div className="space-y-2">
      {!sale && (
        <>
          <Label required htmlFor="sale-search">
            ค้นหารายการขาย
          </Label>
          <SearchBox
            id="sale-search"
            placeholder="ชื่อลูกค้า เบอร์โทร หรือเลขตัวถัง"
            value={search}
            loading={loading}
            onChange={(value) => {
              setSearch(value);
              reset();
            }}
            onSearch={find}
          />
        </>
      )}
      {error && <Notice tone="error">{error}</Notice>}
      {!sale && results && (
        <>
          <p className="text-xs text-gray-600">
            พบ {results.total} รายการ กรุณาเลือก
            {results.total > results.rows.length && ` (แสดง ${results.rows.length} รายการแรก พิมพ์ให้ละเอียดขึ้นเพื่อจำกัดผล)`}
          </p>
          {results.rows.map((row) => (
            <ResultButton
              key={row.id}
              title={buyerOf(row)?.name ?? "—"}
              lines={saleLines(row)}
              onClick={() => load(row.id, (items) => (items.length === 1 ? items[0] : undefined))}
            />
          ))}
        </>
      )}

      {sale && (
        <>
          <div className="flex items-start justify-between gap-3 rounded-lg border border-primary-200 bg-primary-50 px-3 py-2">
            <div className="text-xs text-primary-700">
              <p className="text-sm font-semibold text-primary-900">{buyerOf(sale)?.name}</p>
              {saleLines(sale)
                .filter(Boolean)
                .map((line) => (
                  <p key={line}>{line}</p>
                ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                reset();
              }}
              className="shrink-0 text-xs font-medium text-primary-600 hover:text-primary-800 underline"
            >
              เปลี่ยนรายการ
            </button>
          </div>
          {sale.status === "cancelled" ? (
            <Notice tone="error">รายการขายนี้ถูกยกเลิกแล้ว รับชำระไม่ได้</Notice>
          ) : !sale.receivables?.length ? (
            <Notice tone="info">รายการขายนี้ไม่มีรายการให้รับชำระนอกจากค่างวด</Notice>
          ) : (
            <>
              <Label required>รายการที่รับชำระ</Label>
              {sale.receivables.map((r) => (
                <ResultButton
                  key={itemKey(r)}
                  selected={selectedKey === itemKey(r)}
                  disabled={r.outstanding <= 0}
                  title={
                    <span className="flex justify-between gap-3">
                      <span>{r.label}</span>
                      <span>{r.outstanding > 0
                          ? `ค้าง ${formatPrice(r.outstanding)}`
                          : r.pending > 0
                            ? "บันทึกครบแล้ว รออนุมัติ"
                            : "รับครบแล้ว"}</span>
                    </span>
                  }
                  lines={[
                    [
                      `ทั้งหมด ${formatPrice(r.expected)}`,
                      r.approved > 0 && `อนุมัติแล้ว ${formatPrice(r.approved)}`,
                      r.pending > 0 && `รออนุมัติ ${formatPrice(r.pending)}`,
                      r.rejected > 0 && `ปฏิเสธแล้ว ${formatPrice(r.rejected)}`,
                    ]
                      .filter(Boolean)
                      .join(" · "),
                  ]}
                  onClick={() => choose(sale, r)}
                />
              ))}
            </>
          )}
          {contract && (
            <button
              type="button"
              onClick={() => onOpenContract(contract.id)}
              className="text-xs font-medium text-primary-600 hover:text-primary-800 underline"
            >
              รับค่างวดของสัญญา {contract.contractNumber}
            </button>
          )}
        </>
      )}
    </div>
  );
}
