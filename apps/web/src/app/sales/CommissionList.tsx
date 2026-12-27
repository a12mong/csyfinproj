import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BikeText } from "@/components/Bike";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import type { CommissionsWaiting, WaitingCommission, WaitingCompany } from "@/lib/commission";
import { formatDate, formatPrice, sumMoney } from "@/lib/format";
import { useLatest } from "../payments/helpers";
import { CommissionStateModal } from "./CommissionStateModal";
import { CommissionTransfer } from "./CommissionTransfer";
import { ListError } from "./list";

/** Commissions that finance companies still have to pay, read again when `version` changes. */
export function useCommissions(isWanted: boolean, version: number) {
  const [waiting, setWaiting] = useState<CommissionsWaiting | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();
  const reload = useCallback(async () => {
    if (!isWanted) return;
    const isCurrent = begin();
    try {
      const res = await apiFetch<CommissionsWaiting>("/sales/commissions-waiting");
      if (!isCurrent()) return;
      setWaiting(res);
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : "โหลดรายการรอค่าคอมไม่สำเร็จ");
    }
  }, [isWanted, begin]);
  useEffect(() => {
    reload();
  }, [reload, version]);
  return { waiting, error, reload };
}

/** The motorcycles whose commission has not come in, by the finance company that owes it. */
export function CommissionList({ waiting, error, reload }: ReturnType<typeof useCommissions>) {
  const { hasAction } = useAuth();
  const canRecord = hasAction("sales", "edit") || hasAction("payments", "edit");
  const [stating, setStating] = useState<WaitingCommission | null>(null);
  const [receiving, setReceiving] = useState<WaitingCompany | null>(null);

  return (
    <div className="max-w-4xl space-y-4">
      {error && <ListError>{error}</ListError>}
      {!waiting && !error && <div className="h-56 animate-pulse rounded-xl bg-gray-100" />}
      {waiting?.total === 0 && (
        <p className="rounded-xl border border-gray-200 bg-white px-5 py-12 text-center text-sm text-gray-400">ไม่มีรถที่รอค่าคอม</p>
      )}
      {waiting?.data.map((group) => (
        <section key={group.company.id} className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 bg-gray-50 px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-gray-900">{group.company.name}</h2>
              <p className="text-xs text-gray-600">{countText(group.sales)}</p>
            </div>
            {canRecord && (
              <button
                type="button"
                onClick={() => setReceiving(group)}
                className="w-full rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white shadow-sm hover:bg-primary-700 sm:w-auto"
              >
                บันทึกค่าคอมเข้า
              </button>
            )}
          </header>
          <ul className="divide-y divide-gray-100">
            {group.sales.map((sale) => (
              <li key={sale.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-6">
                <div className="min-w-0">
                  <BikeText bike={sale.motorcycle} href={`/sales/${sale.id}`} />
                  <p className="mt-0.5 text-xs text-gray-500">
                    {sale.customer.name} · ขาย {formatDate(sale.saleDate)}
                    {sale.financeReferenceNumber && ` · อ้างอิง ${sale.financeReferenceNumber}`}
                    {sale.payoutWaiting > 0 && ` · ค่ารถยังไม่เข้า ${formatPrice(sale.payoutWaiting)}`}
                  </p>
                </div>
                <div className="flex shrink-0 items-center justify-between gap-4 sm:justify-end sm:text-right">
                  <div>
                    <p className={`text-sm font-semibold tabular-nums ${sale.commission === null ? "text-amber-700" : "text-gray-900"}`}>
                      {sale.commission === null ? "รอทราบยอด" : `${formatPrice(sale.commission)} รอโอน`}
                    </p>
                    <p className="text-xs text-gray-500">{sale.daysWaiting > 0 ? `รอมา ${sale.daysWaiting} วัน` : "ขายวันนี้"}</p>
                  </div>
                  {canRecord && (
                    <button
                      type="button"
                      onClick={() => setStating(sale)}
                      className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                    >
                      {sale.commission === null ? "ระบุยอด" : "แก้ยอด"}
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {stating && (
        <CommissionStateModal
          sale={stating}
          onClose={() => setStating(null)}
          onSaved={() => {
            setStating(null);
            reload();
          }}
        />
      )}
      {receiving && <CommissionTransfer group={receiving} onClose={() => setReceiving(null)} onSaved={reload} />}
    </div>
  );
}

/** "5 คัน · รอทราบยอด 3 คัน · รอโอน ฿4,000" */
function countText(sales: WaitingCommission[]): string {
  const stated = sales.filter((s) => s.commission !== null);
  return [
    `${sales.length} คัน`,
    stated.length < sales.length && `รอทราบยอด ${sales.length - stated.length} คัน`,
    stated.length > 0 && `รอโอน ${formatPrice(sumMoney(stated, (s) => s.commission))}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
