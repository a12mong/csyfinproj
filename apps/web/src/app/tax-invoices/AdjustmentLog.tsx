"use client";

import { useState } from "react";
import { BikeText } from "@/components/Bike";
import Select from "@/components/Select";
import { Badge, Button, EmptyRow, filterClass, HeadRow, Input, LoadingRows, Notice, Pager, Stat, TableCard, Th } from "@/components/ui";
import { formatDate, formatTime } from "@/lib/format";
import { amountText } from "@/lib/receiving";
import { daysOfPick, signedText, type AdjustmentList } from "@/lib/taxInvoices";
import { useList } from "./useList";

const PAGE_SIZE = 50;

/** Every adjustment made on a day or in a month, one row each, with who made it and why. */
export default function AdjustmentLog({ pick, version, onOpen }: { pick: string; version: number; onOpen: (invoiceId: string) => void }) {
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ ...daysOfPick(pick), category_id: category, q: search.trim(), page: String(page), limit: String(PAGE_SIZE) });
  const { list, error, loading } = useList<AdjustmentList>(`/tax-invoices/adjustments?${query}`, version);
  const groups = list?.by_category ?? [];

  return (
    <>
      <p className="mb-4 text-sm text-gray-500">เรียงตามวันที่ปรับ ไม่ใช่วันที่ในใบกำกับ</p>
      {groups.length > 0 && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          {groups.map(({ category: { id, name }, count, difference }) => (
            <Stat key={id} label={name} value={signedText(difference.total)} note={[`${count} รายการ`, `ก่อน VAT ${signedText(difference.amount)} · VAT ${signedText(difference.vat)}`]} />
          ))}
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Select
          aria-label="หมวด"
          value={category}
          onChange={(e) => {
            setCategory(e.target.value);
            setPage(1);
          }}
          className={filterClass}
        >
          <option value="">ทุกหมวด</option>
          {groups.map(({ category: { id, name } }) => (
            <option key={id} value={id}>
              {name}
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
          placeholder="ค้นหาเลขที่ ลูกค้า เหตุผล ผู้ปรับ เลขตัวถัง…"
          className="sm:w-96"
        />
      </div>

      {error && <Notice tone="error" className="mb-4">{error}</Notice>}
      <div aria-busy={loading} className={loading && list ? "opacity-50" : ""}>
        <TableCard>
          <thead>
            <HeadRow>
              <Th>รายการ</Th>
              <Th>ใบกำกับ</Th>
              <Th>หมวด / เหตุผล</Th>
              <Th align="right">ยอดเดิม</Th>
              <Th align="right">ยอดใหม่</Th>
              <Th align="right">ส่วนที่ปรับ</Th>
            </HeadRow>
          </thead>
          <tbody>
            {!list && !error && <LoadingRows columns={6} />}
            {list?.data.length === 0 && <EmptyRow columns={6}>ไม่มีการปรับยอดในช่วงนี้</EmptyRow>}
            {list?.data.map((a) => (
              <tr key={a.id} className="border-b border-gray-50 align-top last:border-0 hover:bg-gray-50">
                <td className="whitespace-nowrap px-5 py-3">
                  <span className="block font-mono text-gray-900">{a.adjustment_number}</span>
                  <span className="block text-xs text-gray-500">
                    {formatDate(a.created_at)} {formatTime(a.created_at)}
                  </span>
                  <span className="block text-xs text-gray-500">โดย {a.created_by.name}</span>
                </td>
                <td className="px-5 py-3">
                  <Button variant="link" onClick={() => onOpen(a.invoice.id)} className="whitespace-nowrap font-mono">
                    {a.invoice.invoice_number}
                  </Button>
                  <span className="block text-xs text-gray-500">
                    {formatDate(a.invoice.date)} · {a.invoice.customer.name}
                  </span>
                </td>
                <td className="min-w-[14rem] px-5 py-3 text-gray-700">
                  <span className="mb-1 flex flex-wrap gap-1">
                    <Badge tone="indigo">{a.category.name}</Badge>
                    {a.reverses && <Badge>ยกเลิกรายการ {a.reverses.adjustment_number}</Badge>}
                    {a.reversed_by && <Badge>ยกเลิกด้วย {a.reversed_by.adjustment_number}</Badge>}
                  </span>
                  {a.reason}
                  {a.lines.map((line) => (
                    <span key={line.sale_id} className="mt-1 block">
                      <BikeText bike={line.motorcycle} />
                      <span className="text-xs tabular-nums text-gray-500">
                        {amountText(line.before)} → {amountText(line.after)}
                      </span>
                    </span>
                  ))}
                </td>
                {[a.before, a.after].map((f, i) => (
                  <td key={i} className="whitespace-nowrap px-5 py-3 text-right tabular-nums text-gray-700">
                    {amountText(f.total)}
                    <span className="block text-xs text-gray-500">VAT {amountText(f.vat)}</span>
                  </td>
                ))}
                <td className="whitespace-nowrap px-5 py-3 text-right font-semibold tabular-nums text-gray-900">
                  {signedText(a.difference.total)}
                  <span className="block text-xs font-normal text-gray-500">VAT {signedText(a.difference.vat)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </TableCard>
      </div>
      {list && <Pager page={page} pageSize={PAGE_SIZE} total={list.total} disabled={loading} onChange={setPage} />}
    </>
  );
}
