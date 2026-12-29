"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { BikeText } from "@/components/Bike";
import CostField, { confirmCost, costError, costPayload, type CostInput } from "@/components/CostField";
import Select from "@/components/Select";
import { Button, Field, Input, Notice, Stat, Textarea } from "@/components/ui";
import { ApiError, apiFetch } from "@/lib/api";
import { messageOf } from "@/lib/bikeReceiving";
import { sameMoney, vatWithin } from "@/lib/document-math";
import { formatDate, round2, sumMoney } from "@/lib/format";
import { amountText } from "@/lib/receiving";
import { alertError, toastSuccess } from "@/lib/swal";
import { signedText, type AdjustmentCategory, type TaxInvoiceDetail } from "@/lib/taxInvoices";

const VAT_RATE = 7;

/** New amounts for a tax invoice, beside what the motorcycle was sold for and the money that came in. */
export default function AdjustForm({
  invoice,
  onCancel,
  onSaved,
  onStale,
}: {
  invoice: TaxInvoiceDetail;
  onCancel: () => void;
  onSaved: (invoice: TaxInvoiceDetail) => void;
  /** Someone else changed the amounts meanwhile */
  onStale: () => void;
}) {
  const { issued, current, received, bill, promotion, real_amount: real } = invoice;
  const [categories, setCategories] = useState<AdjustmentCategory[] | null>(null);
  const [category, setCategory] = useState("");
  const [cost, setCost] = useState<CostInput>({
    price: String(current.total),
    includesVat: true,
    // Shown as typed only where it isn't what 7% comes to
    vat: sameMoney(current.vat, vatWithin(current.total, VAT_RATE)) ? "" : String(current.vat),
  });
  /** Wholesale: the price of each motorcycle including VAT, as the paper lists it */
  const [prices, setPrices] = useState(() => invoice.bikes.map((b) => String(b.invoiced ?? b.price)));
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch<{ data: AdjustmentCategory[] }>("/invoice-categories")
      .then(({ data }) => {
        setCategories(data.filter((c) => c.active));
        setCategory((picked) => picked || (data.find((c) => c.is_default)?.id ?? ""));
      })
      .catch((err) => setError(messageOf(err, "โหลดหมวดไม่สำเร็จ")));
  }, []);

  // The paper's total is what its motorcycles add up to
  const entered: CostInput = bill ? { ...cost, price: String(sumMoney(prices, (p) => p)), includesVat: true } : cost;
  const { cost_price: amount, cost_vat: vat } = costPayload(entered);
  const total = round2(amount + vat);
  const change = round2(total - current.total);
  const isSame = sameMoney(total, current.total) && sameMoney(vat, current.vat) && (!bill || invoice.bikes.every((b, i) => Number(prices[i]) === b.invoiced));

  const problem = () => {
    if (!category) return "กรุณาเลือกหมวด";
    if (bill ? prices.some((p) => !(Number(p) > 0)) : !(Number(cost.price) > 0)) return "กรุณากรอกยอดใหม่ที่มากกว่า 0";
    if (isSame) return "ยอดใหม่เท่ากับยอดตอนนี้ ยังไม่มีอะไรให้ปรับ";
    if (reason.trim().length < 3) return "กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร";
    return costError(entered) ?? null;
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const wrong = problem();
    setError(wrong);
    if (wrong || !(await confirmCost(entered))) return;
    setSaving(true);
    try {
      const { data } = await apiFetch<{ data: TaxInvoiceDetail }>(`/tax-invoices/${invoice.id}/adjustments`, {
        method: "POST",
        body: JSON.stringify({
          category_id: category,
          reason: reason.trim(),
          vat_amount: vat,
          ...(bill ? { lines: invoice.bikes.map((b, i) => ({ sale_id: b.sale_id, total: Number(prices[i]) })) } : { amount }),
          seen: { amount: current.amount, vat_amount: current.vat },
        }),
      });
      toastSuccess(`ปรับยอด ${invoice.invoice_number} แล้ว`);
      onSaved(data);
    } catch (err) {
      const message = messageOf(err, "ปรับยอดไม่สำเร็จ");
      setSaving(false);
      setError(message);
      if (err instanceof ApiError && err.status === 409) {
        // The form starts again from the new amounts, without what stands on it
        alertError(message);
        onStale();
      }
    }
  }

  return (
    <form onSubmit={submit} onChange={() => setError(null)} className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {promotion ? (
          <Stat dense label="ตอนออกใบกำกับ" value={amountText(issued.total)} />
        ) : (
          <Stat dense label="ราคาขายรถ" value={amountText(invoice.sale_price)} note={invoice.sale_price !== null && "หลังหักส่วนลด"} />
        )}
        <Stat dense label="รับเงินจริง" value={amountText(received?.amount)} note={received ? formatDate(received.date) : bill && "ดูที่บิลขายส่ง"} />
        <Stat dense label="ยอดในใบกำกับตอนนี้" value={amountText(current.total)} note={`ก่อน VAT ${amountText(current.amount)} · VAT ${amountText(current.vat)}`} />
      </div>

      {bill ? (
        <fieldset className="space-y-3 rounded-lg border border-gray-200 p-4">
          <legend className="px-1 text-sm font-medium text-gray-700">ราคาใหม่ของรถแต่ละคัน รวม VAT (บาท)</legend>
          {invoice.bikes.map((b, i) => (
            <div key={b.sale_id} className="flex flex-wrap items-center justify-between gap-3">
              <BikeText bike={b.motorcycle} className="flex-1 basis-60" />
              <Input
                type="number"
                min={0}
                step={0.01}
                aria-label={`ราคาใหม่ของรถคันที่ ${i + 1}`}
                value={prices[i]}
                onChange={(e) => {
                  setPrices(prices.map((p, j) => (j === i ? e.target.value : p)));
                  setCost({ ...cost, vat: "" });
                }}
                className="!w-36 text-right tabular-nums"
              />
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 pt-3">
            <span className="text-sm text-gray-700">ยอด VAT ทั้งใบ (แก้ได้)</span>
            <Input
              type="number"
              min={0}
              step={0.01}
              aria-label="ยอด VAT ทั้งใบ"
              value={cost.vat}
              placeholder={vat.toFixed(2)}
              onChange={(e) => setCost({ ...cost, vat: e.target.value })}
              className="!w-36 text-right tabular-nums"
            />
          </div>
        </fieldset>
      ) : (
        <CostField label="ยอดใหม่" value={cost} onChange={setCost} required />
      )}

      <Notice tone="plain" className="flex flex-wrap justify-between gap-x-6 gap-y-1 tabular-nums">
        <span>
          ยอดในใบกำกับ {amountText(current.total)} → <b>{amountText(total)}</b>
          {bill && ` (ก่อน VAT ${amountText(amount)} · VAT ${amountText(vat)})`}
        </span>
        <span>ต่างกัน {signedText(change)}</span>
      </Notice>
      {promotion && (
        <Notice tone="info">
          ยอดที่รอรับจาก {invoice.customer.name} ({promotion.fee_number}) จะเปลี่ยนตามยอดใหม่ของใบกำกับนี้
        </Notice>
      )}
      {real !== null && !sameMoney(total, real) && !isSame && (
        <Notice tone="warning">
          ยอดใหม่ไม่ตรงกับที่{bill ? "ขาย" : "รับเงิน"}จริง <b className="tabular-nums">{amountText(real)}</b> บาท
          การปรับนี้เปลี่ยนเฉพาะใบกำกับภาษี รายการขาย เงินที่รับ และใบเสร็จยังเป็นยอดเดิม
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="หมวด"
          required
          hint={
            <Link href="/settings/invoice-categories" className="text-primary-600 hover:underline">
              ตั้งค่าหมวด
            </Link>
          }
        >
          <Select value={category} onChange={(e) => setCategory(e.target.value)} disabled={!categories}>
            <option value="">เลือกหมวด</option>
            {categories?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="เหตุผล" required>
          <Textarea
            rows={2}
            maxLength={500}
            value={reason}
            placeholder="เช่น พิมพ์ราคารถผิดตอนบันทึกการขาย"
            onChange={(e) => setReason(e.target.value)}
            className="resize-none"
          />
        </Field>
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex justify-end gap-2">
        <Button onClick={onCancel}>ไม่ปรับแล้ว</Button>
        <Button type="submit" variant="primary" disabled={saving || !categories}>
          {saving ? "กำลังบันทึก…" : "บันทึกการปรับยอด"}
        </Button>
      </div>
    </form>
  );
}
