"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BikeCells, BikeHeads, BikeText } from "@/components/Bike";
import FormModal from "@/components/FormModal";
import { MoneyForm } from "@/components/MoneyForm";
import { ReceiptAction, type Receiptable } from "@/components/ReceiptAction";
import StatusBadge from "@/components/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatDate, formatPrice, sumMoney, TH } from "@/lib/format";
import { paymentNoteParts } from "@/lib/paymentNotes";
import { receiveMoney } from "@/lib/receive";
import { printUrl, type WholesaleBill } from "@/lib/sales";
import { alertError, alertInfo, confirm, toastSuccess } from "@/lib/swal";
import { INPUT } from "./form/pickers";
import { Box, Line, Sum } from "./form/Totals";
import { CreditDays } from "./form/Wholesale";
import { BillBadge } from "./WholesaleList";

const PRIMARY =
  "rounded-lg bg-primary-600 px-4 py-2.5 text-center text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50";
const SECONDARY =
  "rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-center text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50";
const SMALL_LINK = "text-xs font-semibold text-primary-600 hover:underline";

/** One wholesale bill: its motorcycles, its money, and everything that is done with it. */
export function WholesaleBillModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { user, hasAction } = useAuth();
  const [bill, setBill] = useState<WholesaleBill | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"bill" | "pay" | "terms" | "cancel">("bill");
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    try {
      setBill((await apiFetch<{ data: WholesaleBill }>(`/wholesale-bills/${id}`)).data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "โหลดบิลไม่สำเร็จ");
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  function changed() {
    setView("bill");
    load();
    onChanged();
  }

  async function issueInvoice() {
    if (!bill || working) return;
    const ok = await confirm({
      title: "ออกใบกำกับภาษีของบิลนี้?",
      text: `${bill.customer.name} · ${formatPrice(bill.total)} ออกแล้วแก้ไขไม่ได้`,
      confirmText: "ออกใบกำกับภาษี",
    });
    if (!ok) return;
    setWorking(true);
    try {
      await apiFetch(`/wholesale-bills/${id}/tax-invoice`, { method: "POST" });
      toastSuccess("ออกใบกำกับภาษีแล้ว");
      changed();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ออกใบกำกับภาษีไม่สำเร็จ");
    } finally {
      setWorking(false);
    }
  }

  const canSell = hasAction("sales", "edit");
  const canReceive = bill?.status === "open" && bill.outstanding > 0 && hasAction("payments", "edit");
  const title = {
    bill: bill ? `บิลขายส่ง ${bill.bill_number}` : "บิลขายส่ง",
    pay: "รับชำระบิลขายส่ง",
    terms: "แก้เครดิตและหมายเหตุ",
    cancel: "ยกเลิกรถในบิล",
  }[view];
  const back = () => (view === "bill" ? onClose() : setView("bill"));

  return (
    <FormModal open onClose={back} title={title} maxWidth={view === "bill" ? "max-w-4xl" : "max-w-lg"} fullOnPhone>
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {!bill && !error && <div className="h-64 animate-pulse rounded-lg bg-gray-100" />}

      {bill && view === "pay" && (
        <MoneyForm
          amountLabel="จำนวนเงินที่รับ"
          suggested={bill.outstanding}
          max={bill.outstanding}
          channelLabel="รับเป็น"
          buttons={[
            {
              label: "บันทึกและออกใบเสร็จ",
              onSave: async (money) => {
                await receiveMoney({ wholesale_bill_id: bill.id }, money, true);
                changed();
              },
            },
            {
              label: "บันทึกอย่างเดียว",
              onSave: async (money) => {
                await receiveMoney({ wholesale_bill_id: bill.id }, money, false);
                changed();
              },
            },
          ]}
        >
          <Box>
            <Line label={`${bill.customer.name} · ${bill.bill_number}`} amount={bill.total} />
            <Sum label="ค้างชำระ" amount={bill.outstanding} />
          </Box>
        </MoneyForm>
      )}
      {bill && view === "terms" && <Terms bill={bill} onSaved={changed} />}
      {bill && view === "cancel" && <CancelBikes bill={bill} isAdmin={user?.role === "admin"} onDone={changed} />}

      {bill && view === "bill" && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <Link href={`/customers/${bill.customer.id}`} className="text-lg font-bold text-gray-900 hover:underline">
                {bill.customer.name}
              </Link>
              <p className="text-sm text-gray-500">
                {bill.customer.phone} · ขายโดย {bill.sold_by.name}
              </p>
              <p className="mt-1 text-sm text-gray-700">
                ขาย {formatDate(bill.bill_date)} · เครดิต {bill.credit_days} วัน · ครบกำหนด{" "}
                <span className="font-semibold">{formatDate(bill.due_date)}</span>{" "}
                {bill.status === "open" && canSell && (
                  <button type="button" onClick={() => setView("terms")} className={SMALL_LINK}>
                    แก้
                  </button>
                )}
              </p>
              {bill.notes && <p className="mt-1 whitespace-pre-line text-sm text-gray-500">{bill.notes}</p>}
            </div>
            <BillBadge bill={bill} />
          </div>

          <section>
            <h3 className="mb-2 text-sm font-semibold text-gray-900">รถในบิล</h3>
            <div className="overflow-hidden rounded-xl border border-gray-200">
              <table className="w-full text-sm">
                <thead className="border-b border-gray-100 bg-gray-50 text-left text-xs text-gray-500">
                  <tr>
                    <BikeHeads className="px-4 py-2 font-medium" />
                    <th className="px-4 py-2 text-right font-medium">ราคา</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {bill.bikes.map(({ sale_id, status, price, motorcycle }) => {
                    const gone = status === "cancelled";
                    return (
                      <tr key={sale_id}>
                        <BikeCells bike={motorcycle} href={`/sales/${sale_id}`} gone={gone} className="px-4 py-2.5" />
                        <td className={`px-4 py-2.5 text-right tabular-nums ${gone ? "text-gray-400" : "font-medium text-gray-900"}`}>
                          {gone ? "ยกเลิกแล้ว" : formatPrice(price)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          <Box>
            <Line label="รวมทั้งบิล (รวม VAT)" amount={bill.total} />
            {bill.approved > 0 && <Line label="รับแล้ว" amount={bill.approved} minus />}
            {bill.pending > 0 && <Line label="รับแล้ว รออนุมัติ" amount={bill.pending} minus />}
            <Sum label="ค้างชำระ" amount={bill.status === "cancelled" ? 0 : bill.outstanding} />
          </Box>
          {bill.status === "cancelled" && bill.approved > 0 && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              บิลนี้ยกเลิกแล้วแต่มีเงินรับไว้ {formatPrice(bill.approved)} ต้องคืนเงินนอกระบบ
            </p>
          )}

          {bill.payments.length > 0 && <Payments bill={bill} canIssue={hasAction("payments", "edit") || canSell} onIssued={changed} />}

          <div className="grid gap-2 sm:grid-cols-2">
            {canReceive && (
              <button type="button" onClick={() => setView("pay")} className={`${PRIMARY} sm:col-span-2`}>
                รับชำระ {formatPrice(bill.outstanding)}
              </button>
            )}
            <a href={printUrl.bill(bill.id)} target="_blank" rel="noopener noreferrer" className={SECONDARY}>
              พิมพ์บิลขายส่ง
            </a>
            {bill.tax_invoices.map((inv) => (
              <a key={inv.id} href={printUrl.taxInvoice(inv.id)} target="_blank" rel="noopener noreferrer" className={SECONDARY}>
                พิมพ์ใบกำกับ {inv.invoice_number}
              </a>
            ))}
            {bill.tax_invoices.length === 0 && bill.status !== "cancelled" && hasAction("payments", "approve_payment") && (
              <button type="button" onClick={issueInvoice} disabled={working} className={SECONDARY}>
                ออกใบกำกับภาษี
              </button>
            )}
          </div>
          {bill.status !== "cancelled" && canSell && (
            <button type="button" onClick={() => setView("cancel")} className="text-sm font-medium text-red-700 hover:underline">
              ยกเลิกรถบางคันหรือทั้งบิล
            </button>
          )}
        </div>
      )}
    </FormModal>
  );
}

function Payments({ bill, canIssue, onIssued }: { bill: WholesaleBill; canIssue: boolean; onIssued: () => void }) {
  const receiptable: Receiptable[] = bill.payments.map((p) => ({ ...p, date: p.payment_date }));
  return (
    <section>
      <h3 className="mb-2 text-sm font-semibold text-gray-900">การรับเงิน</h3>
      <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
        {bill.payments.map((p, i) => {
          const { note, reason } = paymentNoteParts(p.notes);
          return (
            <li key={p.id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-sm">
              <div className="min-w-0 space-y-0.5">
                <p className="text-gray-900">
                  {formatDate(p.payment_date)} · {p.deposit ? `หักมัดจำ ${p.deposit.deposit_number}` : (TH.paymentChannel[p.channel] ?? p.channel)}
                </p>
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

function Terms({ bill, onSaved }: { bill: WholesaleBill; onSaved: () => void }) {
  const [days, setDays] = useState(String(bill.credit_days));
  const [notes, setNotes] = useState(bill.notes ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = days.trim() !== "" && Number.isInteger(Number(days)) && Number(days) >= 0 && Number(days) <= 365;

  async function save() {
    if (saving || !valid) return;
    setSaving(true);
    try {
      await apiFetch(`/wholesale-bills/${bill.id}`, {
        method: "PATCH",
        body: JSON.stringify({ credit_days: Number(days), notes: notes.trim() }),
      });
      toastSuccess("แก้บิลแล้ว");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <CreditDays value={days} standard={bill.credit_days} from={bill.bill_date} onChange={setDays} />
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-gray-600">หมายเหตุ</span>
        <textarea rows={3} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} className={INPUT} />
      </label>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button type="button" onClick={save} disabled={saving || !valid} className={`${PRIMARY} w-full`}>
        {saving ? "กำลังบันทึก…" : "บันทึก"}
      </button>
    </div>
  );
}

function CancelBikes({ bill, isAdmin, onDone }: { bill: WholesaleBill; isAdmin: boolean; onDone: () => void }) {
  const live = bill.bikes.filter((b) => b.status !== "cancelled");
  const [ticked, setTicked] = useState<string[]>(live.length === 1 ? [live[0]!.sale_id] : []);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const all = ticked.length === live.length;
  const adminOnly = !isAdmin && (bill.approved > 0 || bill.tax_invoices.length > 0);
  const left = sumMoney(live.filter((b) => !ticked.includes(b.sale_id)), (b) => b.price);

  async function cancel() {
    if (saving || ticked.length === 0 || reason.trim().length < 3) return;
    setSaving(true);
    setError(null);
    try {
      const { approved_amount } = await apiFetch<{ approved_amount: number }>(`/wholesale-bills/${bill.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ ...(!all && { sale_ids: ticked }), reason: reason.trim() }),
      });
      if (all && approved_amount > 0) alertInfo("ยกเลิกบิลแล้ว", `มีเงินรับแล้ว ${formatPrice(approved_amount)} ต้องคืนเงินนอกระบบ`);
      else toastSuccess(all ? "ยกเลิกบิลแล้ว" : `ยกเลิก ${ticked.length} คันแล้ว`);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "ยกเลิกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-700">เลือกคันที่จะยกเลิก รถจะกลับเข้าสต็อก และเปิดบิลเดิมใหม่ไม่ได้</p>
      <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
        {live.map((b) => (
          <li key={b.sale_id}>
            <label className="flex cursor-pointer items-center gap-3 px-4 py-2.5 text-sm">
              <input
                type="checkbox"
                checked={ticked.includes(b.sale_id)}
                onChange={(e) => setTicked((ids) => (e.target.checked ? [...ids, b.sale_id] : ids.filter((x) => x !== b.sale_id)))}
                className="h-5 w-5 shrink-0 rounded border-gray-300 accent-primary-600"
              />
              <BikeText bike={b.motorcycle} className="flex-1" />
              <span className="tabular-nums text-gray-900">{formatPrice(b.price)}</span>
            </label>
          </li>
        ))}
      </ul>
      {ticked.length > 0 && (
        <Box>
          <Sum label={all ? "ยกเลิกทั้งบิล ยอดคงเหลือ" : "ยอดบิลหลังยกเลิก"} amount={left} strong={false} />
        </Box>
      )}
      {adminOnly ? (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          บิลนี้{bill.approved > 0 ? "รับเงิน" : "ออกใบกำกับภาษี"}แล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ
        </p>
      ) : (
        all &&
        bill.approved > 0 && (
          <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            มีเงินรับแล้ว {formatPrice(bill.approved)} ต้องคืนเงินนอกระบบ
          </p>
        )
      )}
      <label className="block">
        <span className="mb-1 block text-xs font-medium text-gray-600">เหตุผล</span>
        <input type="text" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เช่น ร้านขอเปลี่ยนรุ่น" className={INPUT} />
      </label>
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={cancel}
        disabled={saving || adminOnly || ticked.length === 0 || reason.trim().length < 3}
        className="w-full rounded-lg bg-red-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-red-700 disabled:opacity-50"
      >
        {saving ? "กำลังยกเลิก…" : all ? "ยกเลิกทั้งบิล" : `ยกเลิก ${ticked.length} คัน`}
      </button>
    </div>
  );
}
