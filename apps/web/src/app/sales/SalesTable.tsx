import Link from "next/link";
import { useState } from "react";
import type { Customer, Motorcycle, PaginatedResponse, Sale } from "@csyfinproj/shared";
import { Pills } from "@/components/Tabs";
import { formatDate, formatPrice, saleStatusLabel, TH, toNum } from "@/lib/format";
import { CommissionList, useCommissions } from "./CommissionList";
import { Badge, cell, ListError, Pager, ROW, SearchInput, Table, usePagedList, useSearchText, type Column } from "./list";

type SaleRow = Sale & {
  customer: Pick<Customer, "id" | "name" | "phone">;
  motorcycle: Motorcycle;
  discountAmount?: number | string;
  /** What the finance company still has to send */
  financeWaiting: number;
};

export const SALE_TONES: Record<string, "blue" | "green" | "red" | "gray"> = {
  active: "blue",
  completed: "green",
  defaulted: "red",
  cancelled: "gray",
};

const STATUSES = ["active", "completed", "defaulted", "cancelled"];
const WAITING = "waiting_finance";
/** Not a filter of the table: a list of its own, by finance company */
export const COMMISSIONS = "commissions";

const COLUMNS: Column[] = [
  { label: "วันที่ขาย", wide: true },
  { label: "ลูกค้า" },
  { label: "รถจักรยานยนต์" },
  { label: "ประเภท", wide: true },
  { label: "ราคารวม", right: true },
  { label: "เงินดาวน์", right: true, wide: true },
  { label: "ยอดผ่อน/จัดไฟแนนซ์", right: true, wide: true },
  { label: "สถานะ" },
];

/** Sales of one motorcycle each, of every kind or of one. */
export function SalesTable({ method, version, initialStatus = "" }: { method: string; version: number; initialStatus?: string }) {
  const [status, setStatus] = useState(initialStatus);
  const commissions = useCommissions(method === "finance_company", version);
  const showsCommissions = status === COMMISSIONS;
  const { typed, setTyped, q } = useSearchText();
  const query = new URLSearchParams({
    ...(status === WAITING ? { [WAITING]: "true" } : status && !showsCommissions && { status }),
    ...(method && { payment_method: method }),
    ...(q && { q }),
  }).toString();
  const { result, error, page, setPage } = usePagedList<PaginatedResponse<SaleRow>>("/sales", query, version);

  // An unpaid instalment plan is the only sale that can default
  const statuses = STATUSES.filter((s) => s !== "defaulted" || method === "" || method === "installment");
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="max-w-full overflow-x-auto">
          <Pills
            tabs={[
              { value: "", label: "ทั้งหมด" },
              ...(method === "finance_company"
                ? [
                    { value: WAITING, label: "รอเงินไฟแนนซ์" },
                    { value: COMMISSIONS, label: `รอค่าคอม ${commissions.waiting?.total ?? ""}`.trim() },
                  ]
                : []),
              ...statuses.map((value) => ({ value, label: TH.saleStatus[value]! })),
            ]}
            value={status}
            onChange={setStatus}
          />
        </div>
        {!showsCommissions && (
          <SearchInput label="ค้นหารายการขาย" placeholder="ค้นหาชื่อลูกค้า เบอร์โทร เลขตัวถัง เลขเครื่อง…" value={typed} onChange={setTyped} />
        )}
      </div>
      {showsCommissions && <CommissionList {...commissions} />}
      {!showsCommissions && error && <ListError>{error}</ListError>}
      {!showsCommissions && !error && (
        <Table
          columns={COLUMNS}
          empty="ไม่พบรายการขาย"
          rows={
            result &&
            result.data.map((sale) => (
              <tr key={sale.id} className={ROW}>
                <td className={`${cell({ wide: true })} whitespace-nowrap text-gray-600`}>{formatDate(sale.saleDate)}</td>
                <td className={cell()}>
                  <Link href={`/sales/${sale.id}`} className="font-medium text-primary-600 hover:underline">
                    {sale.customer.name}
                  </Link>
                  <p className="text-xs text-gray-500">{sale.customer.phone}</p>
                  <p className="text-xs text-gray-500 md:hidden">{formatDate(sale.saleDate)}</p>
                </td>
                <td className={cell()}>
                  <p className="text-gray-900">
                    {sale.motorcycle.brand} {sale.motorcycle.model}
                  </p>
                  <p className="font-mono text-xs text-gray-500">{sale.motorcycle.chassisNumber}</p>
                </td>
                <td className={`${cell({ wide: true })} text-gray-600`}>
                  {TH.paymentMethod[sale.paymentMethod] ?? sale.paymentMethod}
                  {sale.wholesaleBill && (
                    <Link
                      href={`/sales?tab=wholesale&bill=${sale.wholesaleBill.id}`}
                      className="block font-mono text-xs text-primary-600 hover:underline"
                    >
                      {sale.wholesaleBill.billNumber}
                    </Link>
                  )}
                </td>
                <td className={`${cell({ right: true })} font-medium text-gray-900`}>
                  {formatPrice(sale.totalPrice)}
                  {toNum(sale.discountAmount) > 0 && (
                    <p className="text-xs font-normal text-gray-500">ส่วนลด {formatPrice(sale.discountAmount)}</p>
                  )}
                </td>
                <td className={`${cell({ right: true, wide: true })} text-gray-600`}>
                  {sale.paymentMethod === "installment" || sale.paymentMethod === "finance_company" ? formatPrice(sale.downPayment) : ""}
                </td>
                <td className={`${cell({ right: true, wide: true })} text-gray-600`}>
                  {(sale.paymentMethod === "installment" || sale.paymentMethod === "finance_company") &&
                    toNum(sale.financeAmount) > 0 &&
                    formatPrice(sale.financeAmount)}
                </td>
                <td className={cell()}>
                  <Badge tone={SALE_TONES[sale.status] ?? "gray"}>{saleStatusLabel(sale)}</Badge>
                  {sale.financeWaiting > 0 && (
                    <p className="mt-1 whitespace-nowrap text-xs text-amber-700">รอไฟแนนซ์ {formatPrice(sale.financeWaiting)}</p>
                  )}
                  {sale.commissionAwaited && <p className="mt-1 whitespace-nowrap text-xs text-amber-700">รอทราบค่าคอม</p>}
                </td>
              </tr>
            ))
          }
        />
      )}
      {!showsCommissions && result && <Pager page={page} total={result.total} onChange={setPage} />}
    </>
  );
}
