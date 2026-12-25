import Link from "next/link";
import StatusBadge from "@/components/StatusBadge";
import { API_BASE_URL } from "@/lib/api";
import { TH, formatDate, formatPrice } from "@/lib/format";
import { paymentState } from "@/lib/paymentStatus";
import { buyerOf } from "./SalePicker";
import { bikeLabel, bikesOf, isWithoutAmount, itemLabel, splitNotes } from "./helpers";
import type { PaymentRow } from "./types";

// Slip images are served by the API host, not the web host
const API_ORIGIN = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
const slipUrl = (path: string) => (path.startsWith("http") ? path : `${API_ORIGIN}${path}`);

const INVOICE_TYPES: Record<string, string> = {
  motorcycle: "ค่ารถ",
  down_payment: "เงินดาวน์",
  installment: "ค่างวด",
  commission: "ค่าคอม",
  addon: "สินค้า/บริการเสริม",
};

const saleOf = (p: PaymentRow) => p.sale ?? p.installment?.sale ?? null;

/** The customer behind a row, also for money that a finance company pays. */
export function payerName(p: PaymentRow): string {
  const sale = saleOf(p);
  return p.contract?.customer?.name ?? (sale && buyerOf(sale)?.name) ?? "—";
}

export interface PaymentActions {
  /** Left out when the user may not approve */
  onApprove?: (payment: PaymentRow) => void;
  onReject?: (payment: PaymentRow) => void;
  onShowSlip: (url: string) => void;
}

export function PaymentCard({
  payment: p,
  busy,
  isOwnEntry,
  onApprove,
  onReject,
  onShowSlip,
}: PaymentActions & {
  payment: PaymentRow;
  busy: boolean;
  /** Recorded by the user, who may not approve their own entries */
  isOwnEntry: boolean;
}) {
  const state = paymentState(p);
  const sale = saleOf(p);
  const bikes = p.contract ? bikesOf(p.contract) : sale?.motorcycle ? [bikeLabel(sale.motorcycle)] : [];
  const { note, reason } = splitNotes(p.notes);
  const cancelled =
    p.contract?.status === "cancelled" ? "สัญญาถูกยกเลิกแล้ว" : sale?.status === "cancelled" ? "การขายถูกยกเลิกแล้ว" : null;

  return (
    <div className="px-5 py-4 hover:bg-gray-50/50 transition-colors">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1 text-xs text-gray-600">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-bold text-gray-950">
              {isWithoutAmount(p) ? "ยังไม่กรอกยอด" : formatPrice(p.amount)}
            </p>
            <span
              className={`rounded-full px-2 py-0.5 font-semibold ${
                p.purpose === "late_fee" ? "bg-red-50 text-red-700" : "bg-sky-50 text-sky-800"
              }`}
            >
              {itemLabel(p)}
            </span>
            <StatusBadge status={state} />
            {cancelled && <span className="font-semibold text-red-700">{cancelled}</span>}
          </div>
          <p className="text-sm font-medium text-gray-900">{payerName(p)}</p>
          {bikes.map((b) => (
            <p key={b}>{b}</p>
          ))}
          {p.contract ? (
            <p>
              สัญญา{" "}
              <Link href={`/contracts/${p.contract.id}`} className="font-mono font-semibold text-blue-600 hover:underline">
                {p.contract.contractNumber}
              </Link>
            </p>
          ) : (
            sale && (
              <p>
                <Link href={`/sales/${sale.id}`} className="font-semibold text-blue-600 hover:underline">
                  ดูรายการขาย
                </Link>
              </p>
            )
          )}
          {p.batchCount > 1 && p.batchTotal !== null && (
            <p className="font-semibold text-amber-700">
              สลิปเดียวกัน รวม {formatPrice(p.batchTotal)} ({p.batchCount} รายการ)
            </p>
          )}
          <p>
            ชำระวันที่ {formatDate(p.paymentDate)} · {TH.paymentChannel[p.paymentChannel] ?? p.paymentChannel}
            {p.recordedBy && ` · บันทึกโดย ${p.recordedBy.name}`}
            {state === "approved" && p.verifiedBy && ` · อนุมัติโดย ${p.verifiedBy.name}`}
          </p>
          {state === "rejected" && (
            <p className="text-red-700">
              ปฏิเสธ{p.rejectedBy && `โดย ${p.rejectedBy.name}`}: {reason || (sale?.status === "cancelled" ? "ยกเลิกรายการขาย" : "ไม่ได้ระบุเหตุผล")}
            </p>
          )}
          {state === "pending" && onApprove && !cancelled && isOwnEntry && (
            <p className="font-medium text-amber-700">คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นเป็นผู้อนุมัติ</p>
          )}
          {note && <p className="whitespace-pre-line text-gray-500">หมายเหตุ: {note}</p>}

          {p.slipImageUrl && (
            <button
              type="button"
              onClick={() => onShowSlip(slipUrl(p.slipImageUrl!))}
              className="mt-1 inline-block hover:opacity-80 transition-opacity cursor-zoom-in"
              title="ดูสลิปขนาดใหญ่"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={slipUrl(p.slipImageUrl)}
                alt="สลิปโอนเงิน"
                className="h-16 rounded border border-gray-200 object-contain"
              />
            </button>
          )}
          {!!p.taxInvoices?.length && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              ใบกำกับภาษี
              {p.taxInvoices.map((inv) => (
                <button
                  key={inv.id}
                  type="button"
                  onClick={() => window.open(`${API_BASE_URL}/payments/invoices/${inv.id}/print`, "_blank")}
                  className="rounded border border-gray-200 bg-gray-50 px-2 py-0.5 font-medium text-primary-600 hover:text-primary-700"
                >
                  พิมพ์ {inv.invoiceNumber} ({INVOICE_TYPES[inv.type] ?? inv.type})
                </button>
              ))}
            </div>
          )}
        </div>

        {state === "pending" && (
          <div className="flex shrink-0 gap-2">
            {onApprove && !cancelled && !isOwnEntry && (
              <button
                type="button"
                onClick={() => onApprove(p)}
                disabled={busy}
                className="px-3 py-1.5 text-xs font-semibold rounded-md bg-green-50 text-green-700 hover:bg-green-100 disabled:opacity-50 border border-green-200 shadow-sm"
              >
                อนุมัติ
              </button>
            )}
            {onReject && (
              <button
                type="button"
                onClick={() => onReject(p)}
                disabled={busy}
                className="px-3 py-1.5 text-xs font-semibold rounded-md bg-red-50 text-red-700 hover:bg-red-100 disabled:opacity-50 border border-red-200 shadow-sm"
              >
                ปฏิเสธ
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
