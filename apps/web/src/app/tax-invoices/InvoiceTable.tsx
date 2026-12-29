"use client";

import { Fragment, useState } from "react";
import { BikeText } from "@/components/Bike";
import { Pills } from "@/components/Tabs";
import { Badge, Button, EmptyRow, HeadRow, Input, LoadingRows, Notice, Pager, Stat, TableCard, Th } from "@/components/ui";
import { formatDate } from "@/lib/format";
import { amountText } from "@/lib/receiving";
import { printUrl } from "@/lib/sales";
import { changeTone, daysOfPick, signedText, subjectOf, type InvoiceList, type TaxInvoice } from "@/lib/taxInvoices";
import { useList } from "./useList";

const PAGE_SIZE = 50;
const STATES = [
  { value: "all", label: "ทั้งหมด" },
  { value: "adjusted", label: "ปรับยอดแล้ว" },
  { value: "differs", label: "ไม่ตรงกับยอดจริง" },
] as const;

/** The tax invoices of a day (YYYY-MM-DD) or a month (YYYY-MM), day by day. */
export default function InvoiceTable({
  pick,
  version,
  canAdjust,
  onOpen,
}: {
  pick: string;
  version: number;
  canAdjust: boolean;
  onOpen: (id: string, adjusting: boolean) => void;
}) {
  const [state, setState] = useState<(typeof STATES)[number]["value"]>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ ...daysOfPick(pick), state, q: search.trim(), page: String(page), limit: String(PAGE_SIZE) });
  const { list, error, loading } = useList<InvoiceList>(`/tax-invoices?${query}`, version);
  const { summary } = list ?? {};
  const isMonth = pick.length === 7;

  return (
    <>
      {summary && (
        <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="ใบกำกับ" value={`${summary.count} ใบ`} note={`ปรับยอดแล้ว ${summary.adjusted} ใบ`} />
          <Stat
            label="ยอดรวม VAT ในใบกำกับ"
            value={amountText(summary.current.total)}
            note={`ก่อน VAT ${amountText(summary.current.amount)} · VAT ${amountText(summary.current.vat)}`}
          />
          <Stat label="ปรับยอดรวม" value={signedText(summary.difference.total)} note={`ตอนออกใบ ${amountText(summary.issued.total)}`} />
          <Stat
            label="ไม่ตรงกับยอดที่ขายหรือรับจริง"
            value={`${summary.differing} ใบ`}
            tone={summary.differing > 0 ? "amber" : "gray"}
            note="เฉพาะใบที่ปรับยอด"
          />
        </div>
      )}

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Pills
          tabs={STATES}
          value={state}
          onChange={(next) => {
            setState(next);
            setPage(1);
          }}
        />
        <Input
          type="search"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="ค้นหาเลขใบกำกับ ลูกค้า เลขตัวถัง สัญญา ใบเสร็จ…"
          className="sm:w-96"
        />
      </div>

      {error && <Notice tone="error" className="mb-4">{error}</Notice>}
      <div aria-busy={loading} className={loading && list ? "opacity-50" : ""}>
        <TableCard>
          <thead>
            <HeadRow>
              <Th>ใบกำกับ</Th>
              <Th>ลูกค้า / รถ</Th>
              <Th align="right">ก่อน VAT</Th>
              <Th align="right">VAT</Th>
              <Th align="right">รวม VAT</Th>
              <Th>
                <span className="sr-only">ทำรายการ</span>
              </Th>
            </HeadRow>
          </thead>
          <tbody>
            {!list && !error && <LoadingRows columns={6} />}
            {list?.data.length === 0 && <EmptyRow columns={6}>ไม่พบใบกำกับภาษีขาย</EmptyRow>}
            {list?.data.map((invoice, i) => {
              const day = isMonth && list.data[i - 1]?.date !== invoice.date && list.days.find((d) => d.date === invoice.date);
              return (
                <Fragment key={invoice.id}>
                  {day && (
                    <tr className="border-b border-gray-100 bg-gray-50 text-xs font-semibold text-gray-700">
                      <td className="whitespace-nowrap px-5 py-2">{formatDate(day.date)}</td>
                      <td className="px-5 py-2">{day.count} ใบ</td>
                      {[day.current.amount, day.current.vat, day.current.total].map((n, at) => (
                        <td key={at} className="whitespace-nowrap px-5 py-2 text-right tabular-nums">
                          {amountText(n)}
                        </td>
                      ))}
                      <td />
                    </tr>
                  )}
                  <Row invoice={invoice} canAdjust={canAdjust} onOpen={onOpen} />
                </Fragment>
              );
            })}
          </tbody>
        </TableCard>
      </div>
      {list && <Pager page={page} pageSize={PAGE_SIZE} total={list.total} unit="ใบ" disabled={loading} onChange={setPage} />}
    </>
  );
}

function Row({ invoice, canAdjust, onOpen }: { invoice: TaxInvoice; canAdjust: boolean; onOpen: (id: string, adjusting: boolean) => void }) {
  const { issued, current, difference, adjusted, bikes } = invoice;
  const cells = [
    [current.amount, issued.amount],
    [current.vat, issued.vat],
    [current.total, issued.total],
  ] as const;
  return (
    <tr className="border-b border-gray-50 align-top last:border-0 hover:bg-gray-50">
      <td className="px-5 py-3">
        <Button variant="link" onClick={() => onOpen(invoice.id, false)} className="whitespace-nowrap font-mono">
          {invoice.invoice_number}
        </Button>
        <span className="block text-xs text-gray-500">{subjectOf(invoice)}</span>
        <span className="mt-1 flex flex-wrap gap-1">
          {adjusted && (
            <Badge tone={changeTone(difference.total)}>{difference.total === 0 ? "เคยปรับยอด" : `ปรับยอด ${signedText(difference.total)}`}</Badge>
          )}
          {invoice.differs && <Badge tone="red">ไม่ตรงกับยอดจริง {amountText(invoice.real_amount)}</Badge>}
          {invoice.sale_cancelled && <Badge tone="red">{invoice.promotion ? "ยกเลิกแล้ว" : "ยกเลิกการขาย"}</Badge>}
        </span>
      </td>
      <td className="min-w-[14rem] px-5 py-3 text-gray-900">
        <span className="mb-1 block">{invoice.customer.name}</span>
        {bikes.map((b) => (
          <BikeText key={b.sale_id} bike={b.motorcycle} className="mt-1" />
        ))}
      </td>
      {cells.map(([now, first], i) => (
        <td key={i} className={`whitespace-nowrap px-5 py-3 text-right tabular-nums ${i === 2 ? "font-semibold text-gray-900" : "text-gray-700"}`}>
          {amountText(now)}
          {adjusted && now !== first && <span className="block text-xs font-normal text-gray-500">เดิม {amountText(first)}</span>}
        </td>
      ))}
      <td className="px-5 py-3">
        <span className="flex flex-col items-end gap-1.5 whitespace-nowrap">
          {canAdjust && (
            <Button variant="link" size="sm" onClick={() => onOpen(invoice.id, true)}>
              ปรับยอด
            </Button>
          )}
          <Button variant="link" size="sm" onClick={() => onOpen(invoice.id, false)}>
            ดูรายละเอียด
          </Button>
          <a href={printUrl.taxInvoice(invoice.id)} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-primary-600 hover:underline">
            พิมพ์
          </a>
        </span>
      </td>
    </tr>
  );
}
