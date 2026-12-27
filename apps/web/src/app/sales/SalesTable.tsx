import Link from "next/link";
import { useState } from "react";
import type { Customer, Motorcycle, PaginatedResponse, Sale } from "@csyfinproj/shared";
import { BikeCells, BikeText } from "@/components/Bike";
import { Pills } from "@/components/Tabs";
import { BIKE_LABELS } from "@/lib/bike";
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
  { label: "วันที่ขาย / ประเภท", wide: true },
  { label: "ลูกค้า" },
  ...BIKE_LABELS.map((label) => ({ label, full: true })),
  { label: "ราคารวม", right: true },
  { label: "สถานะ", wide: true },
];

/** What is left after the down payment, by who pays it */
const FINANCED: Record<string, string> = { installment: "ผ่อน", finance_company: "จัดไฟแนนซ์" };

/** Cash, on installments…, with the bill of a wholesale */
function SaleKind({ sale }: { sale: SaleRow }) {
  return (
    <span className="text-xs text-gray-500 md:block">
      {TH.paymentMethod[sale.paymentMethod] ?? sale.paymentMethod}
      {sale.wholesaleBill && (
        <Link
          href={`/sales?tab=wholesale&bill=${sale.wholesaleBill.id}`}
          className="ml-1 font-mono text-primary-600 hover:underline md:ml-0 md:block"
        >
          {sale.wholesaleBill.billNumber}
        </Link>
      )}
    </span>
  );
}

function Status({ sale }: { sale: SaleRow }) {
  return (
    <>
      <Badge tone={SALE_TONES[sale.status] ?? "gray"}>{saleStatusLabel(sale)}</Badge>
      {sale.financeWaiting > 0 && (
        <span className="mt-1 block whitespace-nowrap text-xs text-amber-700">รอไฟแนนซ์ {formatPrice(sale.financeWaiting)}</span>
      )}
      {sale.commissionAwaited && <span className="mt-1 block whitespace-nowrap text-xs text-amber-700">รอทราบค่าคอม</span>}
    </>
  );
}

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
                <td className={`${cell({ wide: true })} whitespace-nowrap text-gray-600`}>
                  {formatDate(sale.saleDate)}
                  <SaleKind sale={sale} />
                </td>
                <td className={cell()}>
                  <Link href={`/sales/${sale.id}`} className="font-medium text-primary-600 hover:underline">
                    {sale.customer.name}
                  </Link>
                  <p className="text-xs text-gray-500">{sale.customer.phone}</p>
                  <div className="text-xs text-gray-500 md:hidden">
                    {formatDate(sale.saleDate)} <SaleKind sale={sale} />
                  </div>
                  <BikeText bike={sale.motorcycle} className="mt-1 min-w-[10rem] xl:hidden" />
                </td>
                <BikeCells bike={sale.motorcycle} className="px-4 py-3 text-left" wideOnly />
                <td className={`${cell({ right: true })} font-medium text-gray-900`}>
                  {formatPrice(sale.totalPrice)}
                  {toNum(sale.discountAmount) > 0 && (
                    <p className="text-xs font-normal text-gray-500">ส่วนลด {formatPrice(sale.discountAmount)}</p>
                  )}
                  {FINANCED[sale.paymentMethod] && (
                    <>
                      <p className="text-xs font-normal text-gray-500">ดาวน์ {formatPrice(sale.downPayment)}</p>
                      {toNum(sale.financeAmount) > 0 && (
                        <p className="text-xs font-normal text-gray-500">
                          {FINANCED[sale.paymentMethod]} {formatPrice(sale.financeAmount)}
                        </p>
                      )}
                    </>
                  )}
                  <div className="mt-1 md:hidden">
                    <Status sale={sale} />
                  </div>
                </td>
                <td className={cell({ wide: true })}>
                  <Status sale={sale} />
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
