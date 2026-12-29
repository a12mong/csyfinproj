"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { BikeText } from "@/components/Bike";
import FormModal from "@/components/FormModal";
import { MoneyForm, type Money } from "@/components/MoneyForm";
import { Button, buttonClass, Notice, Skeleton } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch, postWithSlip } from "@/lib/api";
import { formatDate, formatMonth, formatPrice } from "@/lib/format";
import type { FeeOptions, PromotionFee } from "@/lib/promotionFees";
import { printUrl, type ReceiptRef } from "@/lib/sales";
import { alertError, alertInfo, confirm, promptReason, toastSuccess } from "@/lib/swal";
import { FeeSales, useFeeSales } from "./FeeSales";
import { Box, Line, Sum } from "./form/Totals";
import { PromotionFeeForm } from "./PromotionFeeForm";
import { FeeBadge } from "./PromotionList";
import { ReceivedList } from "./ReceivedList";

/** What one finance company pays for one month: its tax invoice, its money, and everything that is done with it. */
export function PromotionFeeModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const { user, hasAction } = useAuth();
  const [fee, setFee] = useState<PromotionFee | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<"fee" | "money" | "edit" | "sales">("fee");
  const [working, setWorking] = useState(false);

  const load = useCallback(async () => {
    try {
      setFee((await apiFetch<{ data: PromotionFee }>(`/promotion-fees/${id}`)).data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "โหลดรายการไม่สำเร็จ");
    }
  }, [id]);
  useEffect(() => {
    load();
  }, [load]);

  function changed(next: PromotionFee) {
    setFee(next);
    setView("fee");
    onChanged();
  }

  async function post(action: "tax-invoice" | "cancel", body: object, done: (fee: PromotionFee) => string) {
    setWorking(true);
    try {
      const { data } = await apiFetch<{ data: PromotionFee }>(`/promotion-fees/${id}/${action}`, { method: "POST", body: JSON.stringify(body) });
      changed(data);
      toastSuccess(done(data));
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      load();
    } finally {
      setWorking(false);
    }
  }

  async function issueInvoice() {
    if (!fee || working) return;
    const ok = await confirm({
      title: `ออกใบกำกับภาษี ${formatPrice(fee.total)}?`,
      text: `${fee.company.name} · ${fee.description} ใบกำกับลงวันที่วันนี้ ออกแล้วแก้ข้อความไม่ได้ ถ้ายอดผิดให้ปรับยอดที่หน้าใบกำกับภาษีขาย`,
      confirmText: "ออกใบกำกับภาษี",
    });
    if (ok) await post("tax-invoice", {}, (f) => `ออกใบกำกับภาษี ${f.invoice?.invoice_number} แล้ว`);
  }

  async function cancel() {
    if (!fee || working) return;
    const reason = await promptReason({
      title: `ยกเลิกรายการ ${fee.fee_number}?`,
      text: [
        fee.invoice && `ใบกำกับ ${fee.invoice.invoice_number} จะยังอยู่ในรายงานภาษีขาย และระบุว่ายกเลิกแล้ว`,
        fee.pending > 0 && `เงินที่รออนุมัติ ${formatPrice(fee.pending)} จะถูกปฏิเสธ`,
        fee.sales.some((s) => !s.cancelled) && "รถในรายการนี้จะกลับไปรอค่าคอม",
        fee.approved > 0 && `เงินที่รับแล้ว ${formatPrice(fee.approved)} ต้องคืนนอกระบบ`,
        "ยกเลิกแล้วเปิดใหม่ไม่ได้",
      ]
        .filter(Boolean)
        .join(" · "),
      confirmText: "ยกเลิกรายการ",
      placeholder: "เหตุผล เช่น ไฟแนนซ์แจ้งว่าไม่จ่ายเดือนนี้",
    });
    if (reason) await post("cancel", { reason }, () => "ยกเลิกรายการแล้ว");
  }

  /** The transfer is saved once; a receipt that fails after that must not save it again */
  async function receive(money: Money, withReceipt: boolean) {
    const { data, warnings = [] } = await postWithSlip<{ data: PromotionFee; warnings?: string[] }>(
      `/promotion-fees/${id}/money`,
      { received_on: money.date, amount: money.amount, withheld_tax: money.withheld, ...(money.notes && { notes: money.notes }) },
      money.slip
    );
    let done = "บันทึกเงินเข้าแล้ว รออนุมัติ";
    if (withReceipt) {
      try {
        const { data: receipt } = await apiFetch<{ data: ReceiptRef }>("/receipts", {
          method: "POST",
          body: JSON.stringify({ payment_ids: [data.payments.at(-1)!.id] }),
        });
        done = `ออกใบเสร็จ ${receipt.receipt_number} แล้ว เงินรออนุมัติ`;
      } catch (err) {
        warnings.push(`ออกใบเสร็จไม่สำเร็จ: ${err instanceof Error ? err.message : "ลองกดออกใบเสร็จอีกครั้ง"}`);
      }
    }
    changed(data);
    if (withReceipt) load();
    if (warnings.length > 0) alertInfo("บันทึกเงินเข้าแล้ว", warnings.join("\n"));
    else toastSuccess(done);
  }

  const title = { fee: fee ? `ค่าส่งเสริมการขาย ${fee.fee_number}` : "ค่าส่งเสริมการขาย", money: "บันทึกเงินเข้า", edit: "แก้ไขค่าส่งเสริมการขาย", sales: "รถที่รวมอยู่ในยอดนี้" }[view];

  return (
    <FormModal open onClose={() => (view === "fee" ? onClose() : setView("fee"))} title={title} maxWidth={view === "fee" ? "max-w-2xl" : "max-w-lg"} fullOnPhone>
      {error && <Notice tone="error">{error}</Notice>}
      {!fee && !error && <Skeleton className="h-64" />}
      {fee && view === "edit" && <PromotionFeeForm fee={fee} canInvoice={false} onSaved={changed} />}
      {fee && view === "sales" && <EditSales fee={fee} onSaved={changed} />}
      {fee && view === "money" && (
        <MoneyForm
          fromFinance
          amountLabel="ยอดที่เข้าบัญชี"
          suggested={fee.outstanding}
          max={fee.outstanding}
          buttons={[
            { label: "บันทึก", onSave: (money) => receive(money, false) },
            { label: "บันทึกและออกใบเสร็จ", onSave: (money) => receive(money, true) },
          ]}
        >
          <Box>
            <Line label={`${fee.company.name} · ${formatMonth(fee.month)}`} amount={fee.total} />
            <Sum label="ค้างรับ" amount={fee.outstanding} />
          </Box>
        </MoneyForm>
      )}
      {fee && view === "fee" && (
        <Detail
          fee={fee}
          working={working}
          // Whoever may record money of finance companies on a sale may do so here
          canRecord={hasAction("sales", "edit") || hasAction("payments", "edit")}
          canInvoice={hasAction("payments", "approve_payment")}
          canAdjust={hasAction("finance", "adjust_invoice")}
          isAdmin={user?.role === "admin"}
          onView={setView}
          onInvoice={issueInvoice}
          onCancel={cancel}
          onReload={load}
        />
      )}
    </FormModal>
  );
}

function Detail({
  fee,
  working,
  canRecord,
  canInvoice,
  canAdjust,
  isAdmin,
  onView,
  onInvoice,
  onCancel,
  onReload,
}: {
  fee: PromotionFee;
  working: boolean;
  canRecord: boolean;
  canInvoice: boolean;
  canAdjust: boolean;
  isAdmin: boolean;
  onView: (view: "money" | "edit" | "sales") => void;
  onInvoice: () => void;
  onCancel: () => void;
  onReload: () => void;
}) {
  const { invoice, company } = fee;
  const isLive = fee.status !== "cancelled";
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/customers/${company.id}`} className="text-lg font-bold text-gray-900 hover:underline">
            {company.name}
          </Link>
          <p className="text-sm text-gray-700">{fee.description}</p>
          <p className="mt-1 text-xs text-gray-500">
            บันทึก {formatDate(fee.created_at)} โดย {fee.created_by.name}
          </p>
          {fee.notes && <p className="mt-1 whitespace-pre-line text-sm text-gray-500">{fee.notes}</p>}
        </div>
        <FeeBadge fee={fee} />
      </div>
      {!isLive && (
        <Notice tone="error">
          ยกเลิกแล้ว: {fee.cancel_reason}
          {fee.approved > 0 && ` · มีเงินรับไว้ ${formatPrice(fee.approved)} ต้องคืนเงินนอกระบบ`}
        </Notice>
      )}
      {isLive && !invoice && company.missing.length > 0 && (
        <Notice tone="warning">
          {company.name} ยังไม่มี{company.missing.join(" และ")} เติมที่{" "}
          <Link href={`/customers/${company.id}`} className="font-semibold underline">
            ข้อมูลบริษัท
          </Link>{" "}
          ก่อนออกใบกำกับภาษี
        </Notice>
      )}

      <Box>
        <Line label="ก่อน VAT" amount={fee.amount} />
        <Line label="VAT" amount={fee.vat} />
        <Line label={invoice?.adjusted ? "รวม VAT (ตามใบกำกับที่ปรับยอดแล้ว)" : "รวม VAT"} amount={fee.total} />
        {fee.approved > 0 && <Line label="รับแล้ว" amount={fee.approved} minus />}
        {fee.pending > 0 && <Line label="รับแล้ว รออนุมัติ" amount={fee.pending} minus />}
        <Sum label="ค้างรับ" amount={isLive ? fee.outstanding : 0} />
      </Box>

      <Sales fee={fee} onEdit={isLive && canRecord ? () => onView("sales") : null} />
      {fee.payments.length > 0 && <ReceivedList payments={fee.payments} canIssue={canRecord} onIssued={onReload} />}

      <div className="grid gap-2 sm:grid-cols-2">
        {isLive && !invoice && canInvoice && (
          <Button onClick={onInvoice} disabled={working} variant="primary" size="lg" className="sm:col-span-2">
            ออกใบกำกับภาษี
          </Button>
        )}
        {invoice && (
          <a
            href={printUrl.taxInvoice(invoice.id)}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonClass({ variant: "primary", size: "lg", className: "sm:col-span-2" })}
          >
            พิมพ์ใบกำกับภาษี {invoice.invoice_number}
          </a>
        )}
        {isLive && fee.outstanding > 0 && canRecord && (
          <Button onClick={() => onView("money")} size="lg">
            บันทึกเงินเข้า
          </Button>
        )}
        {isLive && !invoice && canRecord && (
          <Button onClick={() => onView("edit")} size="lg">
            แก้ไขรายการ
          </Button>
        )}
        {invoice && canAdjust && (
          <Link href={`/tax-invoices?open=${invoice.id}`} className={buttonClass({ size: "lg" })}>
            ปรับยอดใบกำกับ
          </Link>
        )}
      </div>
      {isLive && !invoice && !canInvoice && (
        <p className="text-xs text-gray-500">ผู้มีสิทธิ์อนุมัติเงินเป็นผู้ออกใบกำกับภาษี หรือระบบจะออกให้เองเมื่ออนุมัติเงินก้อนแรก</p>
      )}
      {isLive && canRecord && (isAdmin || (!invoice && fee.approved === 0)) && (
        <Button onClick={onCancel} disabled={working} variant="dangerLink" size="md">
          ยกเลิกรายการนี้
        </Button>
      )}
    </div>
  );
}

/** Whose commission is in it, and a word on those that were called off since */
function Sales({ fee: { sales }, onEdit }: { fee: PromotionFee; onEdit: (() => void) | null }) {
  const live = sales.filter((s) => !s.cancelled);
  if (sales.length === 0 && !onEdit) return null;
  return (
    <section>
      <header className="mb-2 flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-gray-900">รถที่รวมอยู่ในยอดนี้ {live.length} คัน</h3>
        {onEdit && (
          <Button variant="link" size="sm" onClick={onEdit}>
            {sales.length > 0 ? "แก้รายการรถ" : "เลือกรถ"}
          </Button>
        )}
      </header>
      {sales.length === 0 ? (
        <p className="text-sm text-gray-500">ยังไม่ได้ระบุรถ</p>
      ) : (
        <ul className="max-h-80 divide-y divide-gray-100 overflow-y-auto rounded-xl border border-gray-200">
          {sales.map((sale) => (
            <li key={sale.id} className="px-4 py-2.5">
              <BikeText bike={sale.motorcycle} href={`/sales/${sale.id}`} />
              <p className="mt-0.5 text-xs text-gray-500">
                {sale.customer.name} · ขาย {formatDate(sale.saleDate)}
                {sale.cancelled && <span className="font-semibold text-red-700"> · ยกเลิกการขายแล้ว</span>}
              </p>
            </li>
          ))}
        </ul>
      )}
      {live.length < sales.length && (
        <p className="mt-2 text-xs text-amber-700">
          มีรถที่ยกเลิกการขายหลังรวมยอดแล้ว {sales.length - live.length} คัน ถ้าไฟแนนซ์หักเงินคืน ให้ปรับยอดใบกำกับตามที่แจ้ง
        </p>
      )}
    </section>
  );
}

function EditSales({ fee, onSaved }: { fee: PromotionFee; onSaved: (fee: PromotionFee) => void }) {
  const [options, setOptions] = useState<FeeOptions | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    apiFetch<{ data: FeeOptions }>("/promotion-fees/options")
      .then(({ data }) => setOptions(data))
      .catch((err) => setError(err instanceof Error ? err.message : "โหลดรายการรถไม่สำเร็จ"));
  }, []);
  const waiting = useMemo(() => options?.companies.find((c) => c.id === fee.company.id)?.waiting ?? [], [options, fee.company.id]);
  // One whose sale was called off stays as it is
  const current = useMemo(() => fee.sales.filter((s) => !s.cancelled), [fee.sales]);
  const sales = useFeeSales(waiting, fee.month, current);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const { data } = await apiFetch<{ data: PromotionFee }>(`/promotion-fees/${fee.id}/sales`, {
        method: "PUT",
        body: JSON.stringify({ sale_ids: sales.ticked }),
      });
      toastSuccess("บันทึกรายการรถแล้ว");
      onSaved(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      setSaving(false);
    }
  }

  if (!options && !error) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4">
      {options && <FeeSales {...sales} />}
      <p className="text-xs text-gray-500">คันที่เอาออกจะกลับไปรอค่าคอม ยอดเงินและใบกำกับของรายการนี้ไม่เปลี่ยน</p>
      {error && <Notice tone="error">{error}</Notice>}
      <Button onClick={save} disabled={saving || !options} variant="primary" size="lg" className="w-full">
        {saving ? "กำลังบันทึก…" : "บันทึก"}
      </Button>
    </div>
  );
}
