import { useMemo, useState } from "react";
import { BikeText } from "@/components/Bike";
import { Button, Notice } from "@/components/ui";
import type { WaitingCommission } from "@/lib/commission";
import { formatDate, formatMonth, formatPrice } from "@/lib/format";
import type { FeeSale } from "@/lib/promotionFees";

/**
 * Which of a company's sales have their commission in its sum for `month`. Those of the
 * month start ticked, older ones that still wait can be added. `current`: those that are
 * in a saved one already.
 */
export function useFeeSales(waiting: WaitingCommission[], month: string, current: FeeSale[] | null = null) {
  /** Only what somebody changed, so that another month starts with its own */
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  return useMemo(() => {
    const sales: Array<FeeSale & Partial<WaitingCommission>> = [
      ...(current ?? []),
      // Sold later: it can't be in the sum of an earlier month
      ...waiting.filter((s) => s.saleDate.slice(0, 7) <= month),
    ].sort((a, b) => b.saleDate.localeCompare(a.saleDate));
    const isTicked = (s: FeeSale) =>
      changed[s.id] ?? (current ? current.some((c) => c.id === s.id) : s.saleDate.slice(0, 7) === month);
    return {
      month,
      sales,
      ticked: sales.filter(isTicked).map((s) => s.id),
      tick: (ids: string[], isIn: boolean) => setChanged((all) => ({ ...all, ...Object.fromEntries(ids.map((id) => [id, isIn])) })),
      reset: () => setChanged({}),
    };
  }, [waiting, month, current, changed]);
}

/** The sales to tick, those of the month first. */
export function FeeSales({ month, sales, ticked, tick }: Omit<ReturnType<typeof useFeeSales>, "reset">) {
  if (sales.length === 0) {
    return <Notice tone="plain">ไม่มีรถของไฟแนนซ์นี้ที่รอค่าคอม บันทึกยอดโดยไม่มีรถได้</Notice>;
  }
  const groups = [
    { title: `ขายเดือน${formatMonth(month)}`, sales: sales.filter((s) => s.saleDate.slice(0, 7) === month) },
    { title: "ขายก่อนเดือนนี้", sales: sales.filter((s) => s.saleDate.slice(0, 7) !== month) },
  ].filter((g) => g.sales.length > 0);
  return (
    <div role="group" aria-label="รถที่รวมอยู่ในยอดนี้">
      <p className="text-xs font-medium text-gray-600">
        รถที่รวมอยู่ในยอดนี้ <span className="tabular-nums">{ticked.length}</span> คัน
      </p>
      <p className="mb-2 mt-0.5 text-xs text-gray-500">คันที่ติ๊กจะไม่รอค่าคอมแล้ว ไม่ต้องแบ่งยอดรายคัน และไม่แสดงในใบกำกับ</p>
      <div className="divide-y divide-gray-200 rounded-lg border border-gray-200">
        {groups.map((group) => {
          const ids = group.sales.map((s) => s.id);
          const isAll = ids.every((id) => ticked.includes(id));
          return (
            <section key={group.title}>
              <header className="flex items-center justify-between gap-3 bg-gray-50 px-3 py-2">
                <h4 className="text-xs font-semibold text-gray-700">
                  {group.title} {ids.length} คัน
                </h4>
                <Button variant="link" size="sm" onClick={() => tick(ids, !isAll)}>
                  {isAll ? "เอาออกทั้งหมด" : "เลือกทั้งหมด"}
                </Button>
              </header>
              <ul className="divide-y divide-gray-100">
                {group.sales.map((sale) => (
                  <li key={sale.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2.5">
                      <input
                        type="checkbox"
                        checked={ticked.includes(sale.id)}
                        onChange={(e) => tick([sale.id], e.target.checked)}
                        className="mt-0.5 h-5 w-5 shrink-0 rounded border-gray-300 accent-primary-600"
                      />
                      <span className="min-w-0 flex-1">
                        <BikeText bike={sale.motorcycle} />
                        <span className="mt-0.5 block text-xs text-gray-500">
                          {sale.customer.name} · ขาย {formatDate(sale.saleDate)}
                          {!!sale.commission && ` · แจ้งยอดไว้ ${formatPrice(sale.commission)}`}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}
