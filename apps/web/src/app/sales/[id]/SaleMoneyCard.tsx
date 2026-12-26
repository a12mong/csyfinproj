"use client";

import { useState } from "react";
import Link from "next/link";
import { ReceiptAction, type Receiptable } from "@/components/ReceiptAction";
import StatusBadge from "@/components/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { formatDate, formatPrice, round2, sumMoney, TH, toNum } from "@/lib/format";
import { paymentNoteParts } from "@/lib/paymentNotes";
import { paymentState, PAYMENT_STATE_LABELS } from "@/lib/paymentStatus";
import { printUrl } from "@/lib/sales";
import { CommissionStateModal } from "../CommissionStateModal";
import FinanceMoney from "./FinanceMoney";
import type { Receivable, SaleDetail, SalePayment } from "./types";

function receiveUrl(saleId: string, row: Receivable): string {
  const params = new URLSearchParams({ saleId, purpose: row.purpose });
  if (row.addon_id) params.set("addonId", row.addon_id);
  return `/payments?${params}`;
}

const BUTTON = "rounded-lg px-4 py-2 text-sm font-medium shadow-sm transition-colors";
const PLAIN = "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50";

const isFinanceMoney = (purpose: string) => purpose === "finance_payout" || purpose === "commission";

const toReceiptable = (p: SalePayment): Receiptable => ({
  id: p.id,
  date: p.paymentDate.slice(0, 10),
  payer: isFinanceMoney(p.purpose) ? "finance" : "buyer",
  amount: toNum(p.amount),
  channel: p.paymentChannel,
  state: paymentState(p),
  receipt: p.receipt,
  invoiced: p.taxInvoices.length > 0,
});

/** Money of the sale itself: down payment, payout, commission, add-ons. Installments have their own table. */
export default function SaleMoneyCard({ sale, onChanged }: { sale: SaleDetail; onChanged: () => void }) {
  const { hasAction } = useAuth();
  const [takingFinance, setTakingFinance] = useState(false);
  const [statingCommission, setStatingCommission] = useState(false);
  const isLive = sale.status !== "cancelled";
  const canReceive = isLive && hasAction("payments", "edit");
  const canIssue = hasAction("payments", "edit") || hasAction("sales", "edit");
  if (sale.receivables.length === 0 && sale.payments.length === 0) return null;

  const labelOf = (p: SalePayment) =>
    p.purpose === "transfer_fee"
      ? `ฝากค่าโอนเล่ม ${p.deposit?.depositNumber ?? ""}`.trim()
      : (sale.receivables.find((r) => r.purpose === p.purpose && r.addon_id === p.addonId)?.label ?? p.purpose);
  // What only waits for the finance company is not money received: it can't go on a receipt
  const receiptable = sale.payments.filter((p) => !p.expected).map(toReceiptable);
  // Counted as recorded by the API; here it has yet to come in
  const rows = sale.receivables.map((r) => {
    const expected = sumMoney(sale.payments.filter((p) => p.expected && p.purpose === r.purpose), (p) => p.amount);
    return { ...r, pending: round2(r.pending - expected), outstanding: round2(r.outstanding + expected) };
  });
  /** The finance company still has to send this much */
  const owed = (purpose: string) => (isLive ? (rows.find((r) => r.purpose === purpose)?.outstanding ?? 0) : 0);
  const promised = owed("commission");
  const waiting = round2(owed("finance_payout") + promised);
  const awaited = isLive && !!sale.commissionAwaited;
  const mayTakeFinance = isLive && canIssue && sale.paymentMethod === "finance_company";
  /** Once some of it is in the bank, more is recorded when it comes */
  const mayStateCommission = mayTakeFinance && !rows.some((r) => r.purpose === "commission" && r.approved + r.pending > 0);

  const amount = (value: number, className: string) => (
    <td className={`px-5 py-3 text-right ${value > 0 ? className : "text-gray-400"}`}>
      {value > 0 ? formatPrice(value) : "—"}
    </td>
  );

  return (
    <div className="mb-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-base font-semibold text-gray-900">การรับเงิน</h2>
        {mayTakeFinance && (
          <div className="flex flex-wrap gap-2">
            {mayStateCommission && (
              <button type="button" onClick={() => setStatingCommission(true)} className={`${BUTTON} ${PLAIN}`}>
                {promised > 0 ? "แก้ค่าคอม" : "ระบุค่าคอม"}
              </button>
            )}
            <button
              type="button"
              onClick={() => setTakingFinance(true)}
              className={`${BUTTON} ${waiting > 0 || awaited ? "bg-primary-600 text-white hover:bg-primary-700" : PLAIN}`}
            >
              {waiting > 0 ? "บันทึกเงินไฟแนนซ์เข้า" : awaited ? "บันทึกค่าคอมเข้า" : "บันทึกค่าคอมเพิ่ม"}
            </button>
          </div>
        )}
      </div>
      {(waiting > 0 || awaited) && (
        <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
          {[
            waiting > 0 && `รอ ${sale.financeCompanyName ?? "ไฟแนนซ์"} โอน ${formatPrice(waiting)}`,
            awaited && "รอทราบยอดค่าคอม ยังไม่นับเป็นรายได้",
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {statingCommission && (
        <CommissionStateModal
          sale={{ id: sale.id, motorcycle: sale.motorcycle, commission: promised || null }}
          onClose={() => setStatingCommission(false)}
          onSaved={() => {
            setStatingCommission(false);
            onChanged();
          }}
        />
      )}
      {takingFinance && (
        <FinanceMoney
          sale={sale}
          owed={owed("finance_payout")}
          promised={promised}
          onClose={() => setTakingFinance(false)}
          onSaved={() => {
            setTakingFinance(false);
            onChanged();
          }}
        />
      )}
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
              {rows.map((r) => (
                <tr key={`${r.purpose}:${r.addon_id ?? ""}`} className="border-b border-gray-50">
                  <td className="px-5 py-3 text-gray-900 whitespace-normal min-w-[12rem]">{r.label}</td>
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
                        {canReceive && !isFinanceMoney(r.purpose) && (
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
              {awaited && (
                <tr className="border-b border-gray-50">
                  <td className="px-5 py-3 text-gray-900">ค่าคอมมิชชัน</td>
                  <td className="whitespace-nowrap px-5 py-3 text-right font-medium text-amber-700">รอทราบยอด</td>
                  <td colSpan={4} />
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {sale.payments.length > 0 && (
          <div className="border-t border-gray-100 divide-y divide-gray-50">
            {sale.payments.map((p) => {
              const { note: written, reason } = paymentNoteParts(p.notes);
              const note = [written, reason && `เหตุผลที่ปฏิเสธ: ${reason}`].filter(Boolean).join("\n");
              const people = [
                p.recordedBy && `บันทึกโดย ${p.recordedBy.name}`,
                p.verified && p.verifiedBy && `อนุมัติโดย ${p.verifiedBy.name}`,
                p.rejectedAt && p.rejectedBy && `ปฏิเสธโดย ${p.rejectedBy.name}`,
              ].filter(Boolean);
              return (
                <div key={p.id} className="px-5 py-3 flex items-start justify-between gap-4 text-xs">
                  <div>
                    <p className="text-gray-900">
                      {labelOf(p)} ·{" "}
                      {p.expected
                        ? "รอไฟแนนซ์โอน"
                        : `${formatDate(p.paymentDate)} · ${TH.paymentChannel[p.paymentChannel] ?? p.paymentChannel}`}
                      {p.paymentChannel === "deposit" && p.deposit && ` ${p.deposit.depositNumber}`}
                    </p>
                    {people.length > 0 && <p className="text-gray-500 mt-0.5">{people.join(" · ")}</p>}
                    {note && <p className="text-gray-500 mt-0.5 whitespace-pre-line">{note}</p>}
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                      {!p.expected && (canIssue || p.receipt) && (
                        <ReceiptAction payment={toReceiptable(p)} all={receiptable} onIssued={onChanged} />
                      )}
                      {p.taxInvoices.map((inv) => (
                        <a
                          key={inv.id}
                          href={printUrl.taxInvoice(inv.id)}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-medium text-primary-600 hover:underline"
                        >
                          ใบกำกับ {inv.invoiceNumber}
                        </a>
                      ))}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-sm font-medium text-gray-900 mb-1">{formatPrice(p.amount)}</p>
                    {toNum(p.withheldTax) > 0 && (
                      <p className="mb-1 text-gray-500">หัก ณ ที่จ่าย {formatPrice(toNum(p.withheldTax))}</p>
                    )}
                    {p.expected && !p.rejectedAt ? (
                      <span className="text-amber-700">ยังไม่เข้า</span>
                    ) : (
                      <StatusBadge status={paymentState(p)} />
                    )}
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
