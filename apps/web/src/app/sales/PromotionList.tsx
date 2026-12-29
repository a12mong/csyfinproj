import { useState } from "react";
import { Pills } from "@/components/Tabs";
import { Badge, Button, Card, Notice, Pager } from "@/components/ui";
import { formatMonth, formatPrice } from "@/lib/format";
import type { FeesResponse, PromotionFee } from "@/lib/promotionFees";
import { printUrl } from "@/lib/sales";
import { cell, type Column, PAGE_SIZE, ROW, SearchInput, Table, usePagedList, useSearchText } from "./list";

const COLUMNS: Column[] = [
  { label: "เลขที่" },
  { label: "ไฟแนนซ์" },
  { label: "ก่อน VAT", right: true, full: true },
  { label: "VAT", right: true, full: true },
  { label: "รวม VAT", right: true, wide: true },
  { label: "ใบกำกับภาษี", wide: true },
  { label: "ค้างรับ", right: true },
  { label: "สถานะ" },
];

/** Where the money of a fee stands */
export function FeeBadge({ fee: { status, outstanding, approved, pending } }: { fee: PromotionFee }) {
  if (status === "cancelled") return <Badge>ยกเลิกแล้ว</Badge>;
  if (status === "paid") return <Badge tone="green">รับครบ</Badge>;
  if (outstanding <= 0) return <Badge tone="amber">รออนุมัติ</Badge>;
  if (approved + pending > 0) return <Badge tone="amber">รับบางส่วน</Badge>;
  return <Badge tone="blue">รอเงินเข้า</Badge>;
}

/** Commissions that finance companies pay in one sum for a month: with or without a tax invoice, paid or not. */
export function PromotionList({ version, onOpen }: { version: number; onOpen: (id: string) => void }) {
  const [state, setState] = useState("open");
  const { typed, setTyped, q } = useSearchText();
  const query = new URLSearchParams({ state, ...(q && { q }) }).toString();
  const { result, error, page, setPage } = usePagedList<FeesResponse>("/promotion-fees", query, version);
  const summary = result?.summary;

  return (
    <>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:max-w-xl sm:grid-cols-2">
        {[
          { label: "รอไฟแนนซ์จ่าย", sum: summary?.open.amount, pending: summary?.open.pending },
          { label: "ยังไม่ออกใบกำกับภาษี", sum: summary?.uninvoiced.amount },
        ].map(({ label, sum, pending }) => (
          <Card key={label} className="flex items-baseline justify-between gap-3 px-4 py-3 sm:block">
            <p className="text-xs text-gray-500">{label}</p>
            <p className={`text-xl font-bold tabular-nums sm:mt-1 ${sum ? "text-gray-900" : "text-gray-400"}`}>
              {sum === undefined ? "…" : formatPrice(sum)}
              {!!pending && (
                <span className="block text-right text-xs font-medium text-amber-700 sm:text-left">รออนุมัติ {formatPrice(pending)}</span>
              )}
            </p>
          </Card>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Pills
          tabs={[
            { value: "open", label: `รอเงินเข้า ${summary?.open.count ?? ""}`.trim() },
            { value: "uninvoiced", label: `ยังไม่ออกใบกำกับ ${summary?.uninvoiced.count ?? ""}`.trim() },
            { value: "paid", label: "รับครบ" },
            { value: "all", label: "ทั้งหมด" },
          ]}
          value={state}
          onChange={setState}
        />
        <SearchInput label="ค้นหาค่าส่งเสริมการขาย" placeholder="ค้นหาเลขที่ ไฟแนนซ์ ข้อความ ใบกำกับ…" value={typed} onChange={setTyped} />
      </div>
      {error ? (
        <Notice tone="error" className="mb-4">{error}</Notice>
      ) : (
        <Table
          columns={COLUMNS}
          empty="ไม่มีค่าส่งเสริมการขายตามเงื่อนไข"
          rows={
            result &&
            result.data.map((fee) => (
              <tr key={fee.id} className={ROW}>
                <td className={cell()}>
                  <Button onClick={() => onOpen(fee.id)} variant="link" className="whitespace-nowrap">{fee.fee_number}</Button>
                  <p className="text-xs text-gray-500">{formatMonth(fee.month)}</p>
                </td>
                <td className={cell()}>
                  <p className="text-gray-900">{fee.company.name}</p>
                  <p className="text-xs text-gray-500">
                    {fee.description}
                    {fee.sales.length > 0 && ` · รถ ${fee.sales.filter((s) => !s.cancelled).length} คัน`}
                  </p>
                  <p className="text-xs text-gray-500 md:hidden">
                    {formatPrice(fee.total)}
                    {fee.invoice ? ` · ใบกำกับ ${fee.invoice.invoice_number}` : " · ยังไม่ออกใบกำกับ"}
                  </p>
                </td>
                <td className={`${cell({ right: true, full: true })} tabular-nums text-gray-600`}>{formatPrice(fee.amount)}</td>
                <td className={`${cell({ right: true, full: true })} tabular-nums text-gray-600`}>{formatPrice(fee.vat)}</td>
                <td className={`${cell({ right: true, wide: true })} font-semibold tabular-nums text-gray-900`}>{formatPrice(fee.total)}</td>
                <td className={`${cell({ wide: true })} whitespace-nowrap`}>
                  {fee.invoice ? (
                    <a href={printUrl.taxInvoice(fee.invoice.id)} target="_blank" rel="noopener noreferrer" className="font-medium text-primary-600 hover:underline">
                      {fee.invoice.invoice_number}
                    </a>
                  ) : (
                    <span className="text-gray-500">{fee.status === "cancelled" ? "—" : "ยังไม่ออก"}</span>
                  )}
                </td>
                <td className={`${cell({ right: true })} font-semibold tabular-nums text-gray-900`}>
                  {formatPrice(fee.status === "cancelled" ? 0 : fee.outstanding)}
                  {fee.pending > 0 && <p className="whitespace-nowrap text-xs font-normal text-amber-700">รออนุมัติ {formatPrice(fee.pending)}</p>}
                </td>
                <td className={cell()}>
                  <FeeBadge fee={fee} />
                </td>
              </tr>
            ))
          }
        />
      )}
      {result && <Pager pageSize={PAGE_SIZE} page={page} total={result.total} onChange={setPage} />}
    </>
  );
}
