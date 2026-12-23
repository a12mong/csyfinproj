"use client";

import Link from "next/link";
import StatusBadge from "@/components/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate, formatPrice, TH } from "@/lib/format";
import { paymentState, PAYMENT_STATE_LABELS } from "@/lib/paymentStatus";
import type { Receivable, SaleDetail } from "./types";

// Notes written by the system when the sale was made; the item already says this
const SYSTEM_NOTE = /^(Pending |Cash payment for )[^\n]*/;

function receiveUrl(saleId: string, row: Receivable): string {
  const params = new URLSearchParams({ saleId, purpose: row.purpose });
  if (row.addon_id) params.set("addonId", row.addon_id);
  return `/payments?${params}`;
}

/** Money of the sale itself: down payment, payout, commission, add-ons. Installments have their own table. */
export default function SaleMoneyCard({ sale }: { sale: SaleDetail }) {
  const { hasAction } = useAuth();
  const canReceive = sale.status !== "cancelled" && hasAction("payments", "edit");
  if (sale.receivables.length === 0) return null;

  const labelOf = (purpose: string, addonId: string | null) =>
    sale.receivables.find((r) => r.purpose === purpose && r.addon_id === addonId)?.label ?? purpose;

  const amount = (value: number, className: string) => (
    <td className={`px-5 py-3 text-right ${value > 0 ? className : "text-gray-400"}`}>
      {value > 0 ? formatPrice(value) : "—"}
    </td>
  );

  return (
    <div className="mb-6">
      <h2 className="text-base font-semibold text-gray-900 mb-3">การรับเงิน</h2>
      <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-gray-100 bg-gray-50">
                <th className="text-left px-5 py-3 font-medium text-gray-500">รายการ</th>
                <th className="text-right px-5 py-3 font-medium text-gray-500">ยอดที่ต้องรับ</th>
                <th className="text-right px-5 py-3 font-medium text-gray-500">{PAYMENT_STATE_LABELS.approved}</th>
                <th className="text-right px-5 py-3 font-medium text-gray-500">{PAYMENT_STATE_LABELS.pending}</th>
                <th className="text-right px-5 py-3 font-medium text-gray-500">{PAYMENT_STATE_LABELS.rejected}</th>
                <th className="text-right px-5 py-3 font-medium text-gray-500">ยังไม่ได้รับ</th>
              </tr>
            </thead>
            <tbody>
              {sale.receivables.map((r) => (
                <tr key={`${r.purpose}:${r.addon_id ?? ""}`} className="border-b border-gray-50">
                  <td className="px-5 py-3 text-gray-900">{r.label}</td>
                  <td className="px-5 py-3 text-right font-medium text-gray-900">{formatPrice(r.expected)}</td>
                  {amount(r.approved, "text-green-700")}
                  {amount(r.pending, "text-yellow-700")}
                  {amount(r.rejected, "text-red-600")}
                  <td className="px-5 py-3 text-right">
                    {sale.status === "cancelled" || r.outstanding <= 0 ? (
                      <span className="text-gray-400">—</span>
                    ) : (
                      <div className="flex items-center justify-end gap-2">
                        <span className="font-semibold text-gray-900">{formatPrice(r.outstanding)}</span>
                        {canReceive && (
                          <Link
                            href={receiveUrl(sale.id, r)}
                            className="px-2.5 py-1 rounded-md bg-primary-600 text-white text-xs font-medium hover:bg-primary-700 transition-colors"
                          >
                            รับเงิน
                          </Link>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {sale.payments.length > 0 && (
          <div className="border-t border-gray-100 divide-y divide-gray-50">
            {sale.payments.map((p) => {
              const note = (p.notes ?? "")
                .replace(SYSTEM_NOTE, "")
                .replace("[Rejected]", "เหตุผลที่ปฏิเสธ:")
                .trim();
              const people = [
                p.recordedBy && `บันทึกโดย ${p.recordedBy.name}`,
                p.verified && p.verifiedBy && `อนุมัติโดย ${p.verifiedBy.name}`,
                p.rejectedAt && p.rejectedBy && `ปฏิเสธโดย ${p.rejectedBy.name}`,
              ].filter(Boolean);
              return (
                <div key={p.id} className="px-5 py-3 flex items-start justify-between gap-4 text-xs">
                  <div>
                    <p className="text-gray-900">
                      {labelOf(p.purpose, p.addonId)} · {formatDate(p.paymentDate)} ·{" "}
                      {TH.paymentChannel[p.paymentChannel] ?? p.paymentChannel}
                    </p>
                    {people.length > 0 && <p className="text-gray-500 mt-0.5">{people.join(" · ")}</p>}
                    {note && <p className="text-gray-500 mt-0.5 whitespace-pre-line">{note}</p>}
                    {p.taxInvoices.map((inv) => (
                      <p key={inv.id} className="text-gray-500 font-mono mt-0.5">
                        {inv.invoiceNumber}
                      </p>
                    ))}
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-medium text-gray-900 mb-1">{formatPrice(p.amount)}</p>
                    <StatusBadge status={paymentState(p)} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
