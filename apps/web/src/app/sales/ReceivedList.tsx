import { ReceiptAction, type Receiptable } from "@/components/ReceiptAction";
import StatusBadge from "@/components/StatusBadge";
import { formatDate, formatPrice, TH } from "@/lib/format";
import { paymentNoteParts } from "@/lib/paymentNotes";
import type { BillPayment } from "@/lib/sales";

/** The money that came in on one bill, with its receipts. */
export function ReceivedList({ payments, canIssue, onIssued }: { payments: BillPayment[]; canIssue: boolean; onIssued: () => void }) {
  const receiptable: Receiptable[] = payments.map((p) => ({ ...p, date: p.payment_date }));
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-gray-900">การรับเงิน</h3>
      <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
        {payments.map((p, i) => {
          const { note, reason } = paymentNoteParts(p.notes);
          return (
            <li key={p.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-sm">
              <div className="min-w-0 space-y-0.5">
                <p className="text-gray-900">
                  {formatDate(p.payment_date)} · {p.deposit ? `หักมัดจำ ${p.deposit.deposit_number}` : (TH.paymentChannel[p.channel] ?? p.channel)}
                </p>
                {!!p.withheld_tax && (
                  <p className="text-xs text-gray-500">
                    หัก ณ ที่จ่าย {formatPrice(p.withheld_tax)} จากยอดเต็ม {formatPrice(p.amount + p.withheld_tax)}
                  </p>
                )}
                {p.recorded_by && <p className="text-xs text-gray-500">บันทึกโดย {p.recorded_by.name}</p>}
                {note && <p className="text-xs text-gray-500">{note}</p>}
                {reason && <p className="text-xs text-red-700">เหตุผลที่ปฏิเสธ: {reason}</p>}
                {(canIssue || p.receipt) && <ReceiptAction payment={receiptable[i]!} all={receiptable} onIssued={onIssued} />}
              </div>
              <div className="shrink-0 text-right">
                <p className="mb-1 font-semibold tabular-nums text-gray-900">{formatPrice(p.amount)}</p>
                <StatusBadge status={p.state} />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
