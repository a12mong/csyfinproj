import { useState } from "react";
import { Pills } from "@/components/Tabs";
import { formatDate, formatPrice } from "@/lib/format";
import type { BillsResponse, WholesaleBill } from "@/lib/sales";
import { cell, type Column, PAGE_SIZE, ROW, SearchInput, Table, usePagedList, useSearchText } from "./list";
import { Badge, Button, Notice, Pager } from "@/components/ui";

const COLUMNS: Column[] = [
  { label: "เลขที่บิล" },
  { label: "ร้านค้า" },
  { label: "จำนวน", right: true, wide: true },
  { label: "ยอดบิล", right: true, wide: true },
  { label: "คงเหลือ", right: true },
  { label: "ครบกำหนด", wide: true },
  { label: "สถานะ" },
];

/** Where the bill stands, in the words the shop uses */
export function BillBadge({ bill }: { bill: WholesaleBill }) {
  if (bill.status === "cancelled") return <Badge tone="gray">ยกเลิกแล้ว</Badge>;
  if (bill.status === "paid") return <Badge tone="green">ชำระครบ</Badge>;
  if (bill.days_overdue > 0) return <Badge tone="red">เกิน {bill.days_overdue} วัน</Badge>;
  if (bill.outstanding <= 0) return <Badge tone="amber">รออนุมัติ</Badge>;
  if (bill.approved + bill.pending > 0) return <Badge tone="amber">ชำระบางส่วน</Badge>;
  return <Badge tone="blue">ค้างชำระ</Badge>;
}

export function WholesaleList({ version, onOpen }: { version: number; onOpen: (id: string) => void }) {
  const [state, setState] = useState("open");
  const { typed, setTyped, q } = useSearchText();
  const query = new URLSearchParams({ state, ...(q && { q }) }).toString();
  const { result, error, page, setPage } = usePagedList<BillsResponse>("/wholesale-bills", query, version);
  const summary = result?.summary;
  const cards = [
    { label: "ค้างชำระทั้งหมด", sum: summary?.open, className: "text-gray-900" },
    { label: "เกินกำหนดแล้ว", sum: summary?.overdue, className: "text-red-700" },
    { label: "ครบกำหนดใน 7 วัน", sum: summary?.due_soon, className: "text-amber-700" },
  ];

  return (
    <>
      <div className="mb-4 grid grid-cols-1 gap-3 sm:max-w-3xl sm:grid-cols-3">
        {cards.map(({ label, sum, className }) => (
          <div key={label} className="flex items-baseline justify-between gap-3 rounded-xl border border-gray-200 bg-white px-4 py-3 shadow-sm sm:block">
            <p className="text-xs text-gray-500">{label}</p>
            <p className={`text-xl font-bold tabular-nums sm:mt-1 ${sum?.amount ? className : "text-gray-400"}`}>
              {sum ? formatPrice(sum.amount) : "…"}
              {!!sum?.pending && (
                <span className="block text-right text-xs font-medium text-amber-700 sm:text-left">รออนุมัติ {formatPrice(sum.pending)}</span>
              )}
            </p>
          </div>
        ))}
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="max-w-full overflow-x-auto">
          <Pills
            tabs={[
              { value: "open", label: `ค้างชำระ ${summary?.open.count ?? ""}`.trim() },
              { value: "overdue", label: `เกินกำหนด ${summary?.overdue.count ?? ""}`.trim() },
              { value: "paid", label: "ชำระครบ" },
              { value: "all", label: "ทั้งหมด" },
            ]}
            value={state}
            onChange={setState}
          />
        </div>
        <SearchInput label="ค้นหาบิลขายส่ง" placeholder="ค้นหาเลขที่บิล ชื่อร้าน เลขตัวถัง…" value={typed} onChange={setTyped} />
      </div>
      {error ? (
        <Notice tone="error" className="mb-4">{error}</Notice>
      ) : (
        <Table
          columns={COLUMNS}
          empty="ไม่มีบิลขายส่งตามเงื่อนไข"
          rows={
            result &&
            result.data.map((bill) => (
              <tr key={bill.id} className={ROW}>
                <td className={cell()}>
                  <Button onClick={() => onOpen(bill.id)} variant="link" className="whitespace-nowrap">{bill.bill_number}</Button>
                  <p className="text-xs text-gray-500">{formatDate(bill.bill_date)}</p>
                </td>
                <td className={cell()}>
                  <p className="text-gray-900">{bill.customer.name}</p>
                  <p className="text-xs text-gray-500 md:hidden">
                    {bill.bikes.filter((b) => b.status !== "cancelled").length} คัน · ครบ {formatDate(bill.due_date)}
                  </p>
                </td>
                <td className={`${cell({ right: true, wide: true })} whitespace-nowrap text-gray-600`}>
                  {bill.bikes.filter((b) => b.status !== "cancelled").length} คัน
                </td>
                <td className={`${cell({ right: true, wide: true })} tabular-nums text-gray-600`}>{formatPrice(bill.total)}</td>
                <td className={`${cell({ right: true })} font-semibold tabular-nums ${bill.days_overdue > 0 ? "text-red-700" : "text-gray-900"}`}>
                  {formatPrice(bill.status === "cancelled" ? 0 : bill.outstanding)}
                  {bill.pending > 0 && <p className="whitespace-nowrap text-xs font-normal text-amber-700">รออนุมัติ {formatPrice(bill.pending)}</p>}
                </td>
                <td className={`${cell({ wide: true })} whitespace-nowrap text-gray-600`}>{formatDate(bill.due_date)}</td>
                <td className={cell()}>
                  <BillBadge bill={bill} />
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
