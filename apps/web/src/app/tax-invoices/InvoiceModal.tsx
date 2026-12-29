"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BikeText } from "@/components/Bike";
import FormModal from "@/components/FormModal";
import { ReceiptLink } from "@/components/ReceiptAction";
import { Badge, Button, buttonClass, Card, Facts, HeadRow, Notice, TableCard, Th } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { messageOf } from "@/lib/bikeReceiving";
import { formatDate, formatDateTime, TH } from "@/lib/format";
import { amountText } from "@/lib/receiving";
import { printUrl } from "@/lib/sales";
import { alertError, promptReason, toastSuccess } from "@/lib/swal";
import { changeTone, signedText, subjectOf, type Adjustment, type Figures, type TaxInvoiceDetail } from "@/lib/taxInvoices";
import AdjustForm from "./AdjustForm";

/** One tax invoice: what it was made out for, what it is for today, and every change in between. */
export default function InvoiceModal({
  id,
  adjusting: startsAdjusting = false,
  onClose,
  onChanged,
}: {
  id: string;
  /** Opens on the form */
  adjusting?: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const canAdjust = useAuth().hasAction("finance", "adjust_invoice");
  const [invoice, setInvoice] = useState<TaxInvoiceDetail | null>(null);
  const [adjusting, setAdjusting] = useState(startsAdjusting && canAdjust);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setInvoice((await apiFetch<{ data: TaxInvoiceDetail }>(`/tax-invoices/${id}`)).data);
      setError(null);
    } catch (err) {
      setError(messageOf(err, "โหลดใบกำกับไม่สำเร็จ"));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  function changed(data: TaxInvoiceDetail) {
    setInvoice(data);
    setAdjusting(false);
    onChanged();
  }

  async function reverse(adjustment: Adjustment) {
    const reason = await promptReason({
      title: `ยกเลิกการปรับยอด ${adjustment.adjustment_number}?`,
      text: `ยอดของใบกำกับจะเปลี่ยน ${signedText(-adjustment.difference.total)} บาท รายการเดิมยังอยู่ในประวัติ`,
      confirmText: "ยกเลิกรายการนี้",
      placeholder: "เหตุผลที่ยกเลิก",
    });
    if (!reason) return;
    try {
      const { data } = await apiFetch<{ data: TaxInvoiceDetail }>(`/tax-invoices/${id}/adjustments/${adjustment.id}/reverse`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      changed(data);
      toastSuccess("ยกเลิกการปรับยอดแล้ว");
    } catch (err) {
      alertError(messageOf(err, "ยกเลิกไม่สำเร็จ"));
      void load();
    }
  }

  return (
    <FormModal
      open
      fullOnPhone
      onClose={onClose}
      title={invoice ? `${adjusting ? "ปรับยอด" : "ใบกำกับภาษี"} ${invoice.invoice_number}` : "ใบกำกับภาษี"}
      maxWidth="max-w-3xl"
      footer={
        invoice &&
        !adjusting && (
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onClose}>ปิด</Button>
            <a href={printUrl.taxInvoice(invoice.id)} target="_blank" rel="noopener noreferrer" className={buttonClass()}>
              พิมพ์ใบกำกับ
            </a>
            {canAdjust && (
              <Button variant="primary" onClick={() => setAdjusting(true)}>
                ปรับยอด
              </Button>
            )}
          </div>
        )
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      {!invoice && !error && <div aria-busy className="h-64 animate-pulse rounded-xl bg-gray-100" />}
      {invoice &&
        (adjusting ? (
          <AdjustForm
            // The amounts it starts from: loaded again when someone else changed them
            key={`${invoice.current.amount} ${invoice.current.vat}`}
            invoice={invoice}
            onCancel={() => (startsAdjusting ? onClose() : setAdjusting(false))}
            onSaved={changed}
            onStale={load}
          />
        ) : (
          <Detail invoice={invoice} onReverse={canAdjust ? reverse : null} />
        ))}
    </FormModal>
  );
}

function Detail({ invoice, onReverse }: { invoice: TaxInvoiceDetail; onReverse: ((adjustment: Adjustment) => void) | null }) {
  const { received, receipt, bikes, bill, promotion } = invoice;
  return (
    <div className="space-y-5">
      {invoice.differs && (
        <Notice tone="warning">
          ยอดในใบกำกับไม่ตรงกับที่{bill ? "ขาย" : "รับเงิน"}จริง <b className="tabular-nums">{amountText(invoice.real_amount)}</b> บาท
          ใบเสร็จของลูกค้ายังเป็นยอดที่รับจริง และรายการปรับยอดที่ส่งสำนักงานบัญชีบอกยอดจริงไว้ให้แล้ว
        </Notice>
      )}
      {invoice.sale_cancelled && <Notice tone="error">{promotion ? "รายการค่าส่งเสริมการขาย" : "การขายหรือสัญญา"}ของใบกำกับนี้ยกเลิกแล้ว</Notice>}

      <FiguresTable
        rows={[
          { label: "ตอนออกใบกำกับ", figures: invoice.issued },
          ...(invoice.adjusted ? [{ label: "ปรับยอดรวม", figures: invoice.difference, change: true }] : []),
          { label: "ยอดในใบกำกับตอนนี้", figures: invoice.current, strong: true },
        ]}
      />

      <Card>
        <Facts
          rows={[
            { label: "วันที่ในใบกำกับ", value: formatDate(invoice.date) },
            { label: "ลูกค้า", value: invoice.customer.name },
            { label: "รายการ", value: subjectOf(invoice) },
            promotion && {
              label: "เลขที่รายการ",
              value: (
                <Link href={`/sales?tab=promotion&fee=${promotion.id}`} className="font-medium text-primary-600 hover:underline">
                  {promotion.fee_number}
                </Link>
              ),
            },
            ...bikes.map((b, i) => ({
              label: bikes.length > 1 ? `รถคันที่ ${i + 1}` : "รถ",
              value: (
                <>
                  <BikeText bike={b.motorcycle} href={`/inventory/${b.motorcycle.id}`} />
                  {bill && (
                    <span className="mt-0.5 block text-left text-xs tabular-nums text-gray-600">
                      ราคาขาย {amountText(b.price)}
                      {b.invoiced !== b.price && ` · ในใบกำกับ ${amountText(b.invoiced)}`}
                    </span>
                  )}
                </>
              ),
            })),
            invoice.sale_price !== null && { label: "ราคาขายรถ (หลังหักส่วนลด)", value: amountText(invoice.sale_price) },
            received && {
              label: "รับเงินจริง",
              value: `${amountText(received.amount)} · ${formatDate(received.date)} ${TH.paymentChannel[received.channel] ?? received.channel}`,
            },
            receipt && { label: "ใบเสร็จของลูกค้า", value: <ReceiptLink receipt={receipt} /> },
          ]}
        />
      </Card>

      <section>
        <h3 className="mb-2 text-sm font-semibold text-gray-900">ประวัติการปรับยอด</h3>
        {invoice.history.length === 0 ? (
          <p className="text-sm text-gray-500">ยังไม่เคยปรับยอด</p>
        ) : (
          <ul className="space-y-3">
            {invoice.history.map((a) => (
              <li key={a.id}>
                <HistoryRow adjustment={a} onReverse={onReverse} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function HistoryRow({ adjustment: a, onReverse }: { adjustment: Adjustment; onReverse: ((adjustment: Adjustment) => void) | null }) {
  return (
    <Card as="article" className="space-y-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono font-semibold text-gray-900">{a.adjustment_number}</span>
          <Badge tone="indigo">{a.category.name}</Badge>
          {a.reversed_by && <Badge>ยกเลิกด้วย {a.reversed_by.adjustment_number}</Badge>}
          {a.reverses && <Badge>ยกเลิกรายการ {a.reverses.adjustment_number}</Badge>}
        </span>
        <span className="text-xs text-gray-500">
          {formatDateTime(a.created_at)} โดย {a.created_by.name}
        </span>
      </div>
      <p className="text-gray-700">{a.reason}</p>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums text-gray-900">
        <span>
          {amountText(a.before.total)} → <b>{amountText(a.after.total)}</b>
        </span>
        <Badge tone={changeTone(a.difference.total)}>{signedText(a.difference.total)}</Badge>
        <span className="text-xs text-gray-500">
          ก่อน VAT {signedText(a.difference.amount)} · VAT {signedText(a.difference.vat)}
        </span>
      </p>
      {a.lines.map((line) => (
        <div key={line.sale_id} className="flex flex-wrap items-start justify-between gap-x-4 border-t border-gray-100 pt-2">
          <BikeText bike={line.motorcycle} />
          <span className="whitespace-nowrap text-xs tabular-nums text-gray-700">
            {amountText(line.before)} → {amountText(line.after)}
          </span>
        </div>
      ))}
      {onReverse && !a.reversed_by && !a.reverses && (
        <Button variant="dangerLink" size="sm" onClick={() => onReverse(a)}>
          ยกเลิกการปรับนี้
        </Button>
      )}
    </Card>
  );
}

/** Amounts under each other, each split into before VAT, VAT and including VAT */
export function FiguresTable({ rows }: { rows: Array<{ label: string; figures: Figures; change?: boolean; strong?: boolean }> }) {
  return (
    <TableCard>
      <thead>
        <HeadRow>
          <Th>บาท</Th>
          <Th align="right">ก่อน VAT</Th>
          <Th align="right">VAT</Th>
          <Th align="right">รวม VAT</Th>
        </HeadRow>
      </thead>
      <tbody>
        {rows.map(({ label, figures, change, strong }) => (
          <tr key={label} className={`border-b border-gray-50 last:border-0 ${strong ? "font-semibold text-gray-900" : "text-gray-600"}`}>
            <td className="px-5 py-3">{label}</td>
            {[figures.amount, figures.vat, figures.total].map((n, i) => (
              <td key={i} className="whitespace-nowrap px-5 py-3 text-right tabular-nums">
                {change ? signedText(n) : amountText(n)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </TableCard>
  );
}
