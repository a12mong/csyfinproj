"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import { formatDate, formatPrice } from "@/lib/format";
import { useLatest } from "../payments/helpers";
import { Notice } from "../payments/ui";
import { Badge, Card, Difference, errorText } from "./parts";
import type { MonthHistory, StatementLine } from "./types";

function Totals({ title, lines, total }: { title: string; lines: StatementLine[]; total: number }) {
  return (
    <Card title={title} action={<span className="text-sm font-semibold tabular-nums text-gray-900">{formatPrice(total)}</span>}>
      <ul className="px-5 py-3">
        {lines.map((l) => (
          <li key={l.key} className="flex justify-between gap-4 py-1 text-sm">
            <span className="text-gray-600">
              {l.label} <span className="text-xs text-gray-400">{l.count} รายการ</span>
            </span>
            <span className="tabular-nums text-gray-900">{formatPrice(l.amount)}</span>
          </li>
        ))}
        {lines.length === 0 && <li className="py-3 text-center text-sm text-gray-400">ไม่มีรายการ</li>}
      </ul>
    </Card>
  );
}

/** Every count of a month, and what the month's money in and out was for. */
export function HistoryTab({ today, version, onOpen }: { today: string; version: number; onOpen: (countId: string) => void }) {
  const [month, setMonth] = useState(today.slice(0, 7));
  const [history, setHistory] = useState<MonthHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();

  const load = useCallback(async () => {
    const isCurrent = begin();
    try {
      const res = await apiFetch<{ data: MonthHistory }>(`/cash-drawer/counts?month=${month}`);
      if (!isCurrent()) return;
      setHistory(res.data);
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(errorText(err, "โหลดประวัติไม่สำเร็จ"));
    }
  }, [begin, month]);

  useEffect(() => {
    if (month) load();
  }, [load, month, version]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="cash-month" className="text-sm text-gray-600">
          เดือน
        </label>
        <input
          id="cash-month"
          type="month"
          value={month}
          max={today.slice(0, 7)}
          onChange={(e) => setMonth(e.target.value)}
          className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm"
        />
        {history && (
          <span className="text-sm text-gray-600">
            เงินขาดเกินรวมทั้งเดือน <Difference value={history.difference} className="font-semibold" />
          </span>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}

      <Card title="การนับเงินรายวัน">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 text-left text-xs text-gray-500">
                <th className="px-4 py-2 font-medium">วันที่</th>
                <th className="px-4 py-2 text-right font-medium">ยอดยกมา</th>
                <th className="px-4 py-2 text-right font-medium">เงินเข้า</th>
                <th className="px-4 py-2 text-right font-medium">เงินออก</th>
                <th className="px-4 py-2 text-right font-medium">ควรมี</th>
                <th className="px-4 py-2 text-right font-medium">นับได้</th>
                <th className="px-4 py-2 font-medium">ขาด/เกิน</th>
                <th className="px-4 py-2 font-medium">สถานะ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {history?.counts.map((c) => (
                <tr key={c.id} className={c.status === "returned" ? "text-gray-400" : ""}>
                  <td className="px-4 py-2.5">
                    <button type="button" onClick={() => onOpen(c.id)} className="font-medium text-primary-600 hover:underline">
                      {formatDate(c.date)}
                    </button>
                    <span className="block text-xs text-gray-500">{c.is_start ? "ยอดเริ่มต้น" : `นับโดย ${c.counted_by.name}`}</span>
                  </td>
                  {[c.opening, c.total_in, c.total_out, c.expected].map((n, i) => (
                    <td key={i} className="px-4 py-2.5 text-right tabular-nums">
                      {c.is_start ? "—" : formatPrice(n)}
                    </td>
                  ))}
                  <td className="px-4 py-2.5 text-right font-medium tabular-nums">{formatPrice(c.counted)}</td>
                  <td className="px-4 py-2.5">{c.is_start ? "—" : <Difference value={c.difference} />}</td>
                  <td className="px-4 py-2.5">
                    <Badge status={c.status} />
                  </td>
                </tr>
              ))}
              {history?.counts.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-sm text-gray-400">
                    เดือนนี้ยังไม่มีการนับเงิน
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>

      {history && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Totals title="เงินเข้าที่บันทึกในเดือน (ไม่รวมลูกค้าชำระ)" lines={history.entries.money_in} total={history.entries.total_in} />
          <Totals title="เงินออกในเดือน" lines={history.entries.money_out} total={history.entries.total_out} />
        </div>
      )}
      {history && history.entries.parts_transfer > 0 && (
        <p className="text-sm text-gray-600">
          ยอดขายอะไหล่ที่ลูกค้าโอนในเดือน {formatPrice(history.entries.parts_transfer)} (ไม่ได้เข้าเก๊ะ)
        </p>
      )}
    </div>
  );
}
