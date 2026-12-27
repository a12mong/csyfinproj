"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { formatDate, formatPrice } from "@/lib/format";
import type { BillsResponse, WholesaleBill } from "@/lib/sales";
import type { PickerProps } from "./ContractPickers";
import { lookupError, useLatest } from "./helpers";
import { ResultButton, SearchBox } from "./ui";
import { Label } from "@/components/ui";

/** Wholesale bills that still wait for money, those due first on top. */
export function WholesalePicker({ target, onSelect }: PickerProps) {
  const [search, setSearch] = useState("");
  const [bills, setBills] = useState<WholesaleBill[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();

  const load = useCallback(
    async (q: string) => {
      const isCurrent = begin();
      onSelect(null);
      setBills(null);
      setError(null);
      try {
        const res = await apiFetch<BillsResponse>(`/wholesale-bills?state=open&limit=50${q && `&q=${encodeURIComponent(q)}`}`);
        if (isCurrent()) setBills(res.data.filter((b) => b.outstanding > 0));
      } catch (err) {
        if (!isCurrent()) return;
        setBills([]);
        setError(lookupError(err, "บิลขายส่ง"));
      }
    },
    [begin, onSelect]
  );
  useEffect(() => {
    load("");
  }, [load]);

  const chosen = target?.kind === "wholesale" ? target.bill : null;
  return (
    <div className="space-y-2">
      <Label required htmlFor="wholesale-search">บิลขายส่ง</Label>
      <SearchBox
        id="wholesale-search"
        value={search}
        placeholder="เลขที่บิลหรือชื่อร้าน"
        loading={!bills}
        onChange={setSearch}
        onSearch={() => load(search.trim())}
      />
      {error && <p className="text-xs text-red-600">{error}</p>}
      {bills?.length === 0 && !error && <p className="text-xs text-gray-500">ไม่มีบิลขายส่งที่ค้างชำระ</p>}
      <div className="max-h-56 space-y-2 overflow-y-auto">
        {(bills ?? []).map((bill) => (
          <ResultButton
            key={bill.id}
            selected={bill.id === chosen?.id}
            onClick={() => onSelect({ kind: "wholesale", bill }, bill.outstanding)}
            title={`${bill.customer.name} · ค้าง ${formatPrice(bill.outstanding)}`}
            lines={[
              `${bill.bill_number} · ครบกำหนด ${formatDate(bill.due_date)}${bill.days_overdue > 0 ? ` (เกิน ${bill.days_overdue} วัน)` : ""}`,
            ]}
          />
        ))}
      </div>
    </div>
  );
}
