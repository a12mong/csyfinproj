import { useEffect, useState } from "react";
import Link from "next/link";
import CostField, { confirmCost, costError, costInput, costPayload, EMPTY_COST, type CostInput } from "@/components/CostField";
import MonthInput from "@/components/MonthInput";
import Select from "@/components/Select";
import { Button, Field, Input, inputClass, Notice, Skeleton } from "@/components/ui";
import { apiFetch } from "@/lib/api";
import type { WaitingCommission } from "@/lib/commission";
import { formatMonth, formatPrice, round2, todayLocalISO, toNum } from "@/lib/format";
import { feeText, likelyMonth, type FeeOptions, type FeesResponse, type PromotionFee } from "@/lib/promotionFees";
import { confirm, toastSuccess } from "@/lib/swal";
import { FeeSales, useFeeSales } from "./FeeSales";

const NONE: WaitingCommission[] = [];

/** The commissions of one month that a finance company pays in one sum: a new one, or a correction of one without a tax invoice. */
export function PromotionFeeForm({
  fee,
  company: startsWith = "",
  canInvoice,
  onSaved,
}: {
  /** To correct. The motorcycles in it are changed on a form of their own */
  fee?: PromotionFee;
  /** Id of the company that a new one starts with */
  company?: string;
  /** May save it together with its tax invoice */
  canInvoice: boolean;
  onSaved: (fee: PromotionFee) => void;
}) {
  const [options, setOptions] = useState<FeeOptions | null>(null);
  const [companyId, setCompanyId] = useState(fee?.company.id ?? startsWith);
  const [month, setMonth] = useState(fee?.month ?? likelyMonth(todayLocalISO()));
  /** Null until someone writes other words than the usual ones for the month */
  const [text, setText] = useState<string | null>(fee?.description ?? null);
  const [cost, setCost] = useState<CostInput>(fee ? costInput(fee.amount, fee.vat) : { ...EMPTY_COST, includesVat: true });
  const [notes, setNotes] = useState(fee?.notes ?? "");
  /** What the company already has for this month: the same sum must not be entered twice */
  const [others, setOthers] = useState<PromotionFee[]>([]);
  const [isAnother, setIsAnother] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ data: FeeOptions }>("/promotion-fees/options")
      .then(({ data }) => {
        setOptions(data);
        if (data.companies.length === 1) setCompanyId((id) => id || data.companies[0]!.id);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "โหลดรายชื่อไฟแนนซ์ไม่สำเร็จ"));
  }, []);

  useEffect(() => {
    let isCurrent = true;
    setOthers([]);
    setIsAnother(false);
    if (companyId) {
      apiFetch<FeesResponse>(`/promotion-fees?customer_id=${companyId}&month=${month}`)
        .then(({ data }) => isCurrent && setOthers(data.filter((f) => f.status !== "cancelled" && f.id !== fee?.id)))
        // Saving checks it again
        .catch(() => {});
    }
    return () => {
      isCurrent = false;
    };
  }, [companyId, month, fee?.id]);

  // What was refused no longer holds once something changes
  useEffect(() => setError(null), [companyId, month, text, cost, isAnother]);

  const company = options?.companies.find((c) => c.id === companyId);
  const sales = useFeeSales(company?.waiting ?? NONE, month);
  const description = text ?? feeText(month, options?.years_added ?? 0);
  const { cost_price: amount, cost_vat: vat } = costPayload(cost);

  function problem(): string | null {
    if (!companyId) return "กรุณาเลือกไฟแนนซ์";
    if (description.trim().length < 3) return "กรุณาใส่ข้อความในใบกำกับ";
    if (toNum(cost.price) <= 0) return "กรุณาใส่ยอดเงิน";
    if (others.length > 0 && !isAnother) return "ไฟแนนซ์นี้มีรายการของเดือนนี้แล้ว ถ้าเป็นอีกยอดหนึ่ง ให้ติ๊กยืนยันก่อน";
    return costError(cost) ?? null;
  }

  async function save(withInvoice: boolean) {
    if (saving || !options) return;
    const refused = problem();
    setError(refused);
    if (refused || !(await confirmCost(cost))) return;
    if (
      withInvoice &&
      !(await confirm({
        title: `ออกใบกำกับภาษี ${formatPrice(round2(amount + vat))}?`,
        text: `${company?.name} · ${description.trim()} ใบกำกับลงวันที่วันนี้ ออกแล้วแก้ข้อความไม่ได้ ถ้ายอดผิดให้ปรับยอดที่หน้าใบกำกับภาษีขาย`,
        confirmText: "ออกใบกำกับภาษี",
      }))
    ) {
      return;
    }
    setSaving(true);
    try {
      const { data } = await apiFetch<{ data: PromotionFee }>(`/promotion-fees${fee ? `/${fee.id}` : ""}`, {
        method: fee ? "PUT" : "POST",
        body: JSON.stringify({
          customer_id: companyId,
          month,
          description: description.trim(),
          amount,
          vat_amount: vat,
          notes: notes.trim(),
          same_month_ok: isAnother,
          ...(!fee && { sale_ids: sales.ticked }),
          ...(withInvoice && { issue_invoice: true }),
        }),
      });
      toastSuccess(withInvoice ? `ออกใบกำกับภาษี ${data.invoice?.invoice_number} แล้ว` : "บันทึกแล้ว");
      onSaved(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      setSaving(false);
    }
  }

  if (!options && !error) return <Skeleton className="h-64" />;
  return (
    <div className="space-y-4">
      <Field label="ไฟแนนซ์" required>
        <Select
          value={companyId}
          onChange={(e) => {
            setCompanyId(e.target.value);
            sales.reset();
          }}
        >
          <option value="">เลือกไฟแนนซ์</option>
          {options?.companies.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </Select>
      </Field>
      {options?.companies.length === 0 && (
        <Notice tone="warning">
          ยังไม่มีบริษัทไฟแนนซ์ในระบบ เพิ่มได้ที่{" "}
          <Link href="/customers" className="font-semibold underline">
            หน้าลูกค้า
          </Link>{" "}
          โดยเลือกประเภทไฟแนนซ์
        </Notice>
      )}
      {company && company.missing.length > 0 && (
        <Notice tone="warning">
          {company.name} ยังไม่มี{company.missing.join(" และ")} ใบกำกับภาษีจะขาดข้อมูลนี้{" "}
          <Link href={`/customers/${company.id}`} className="font-semibold underline">
            เติมข้อมูลบริษัทก่อน
          </Link>
        </Notice>
      )}
      <div role="group" aria-label="ประจำเดือน">
        <p className="mb-1 text-xs font-medium text-gray-600">
          ประจำเดือน<span className="text-red-500"> *</span>
        </p>
        <div className="grid grid-cols-2 gap-3">
          <MonthInput
            label="เดือน"
            value={month}
            onChange={(next) => {
              setMonth(next);
              sales.reset();
            }}
            className={inputClass}
          />
        </div>
      </div>
      {others.length > 0 && (
        <Notice tone="warning" className="space-y-2">
          <p>
            ไฟแนนซ์นี้มีรายการของเดือน{formatMonth(month)} แล้ว: {others.map((f) => `${f.fee_number} ${formatPrice(f.total)}`).join(", ")}
          </p>
          <label className="flex items-center gap-2 font-semibold">
            <input
              type="checkbox"
              checked={isAnother}
              onChange={(e) => setIsAnother(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 accent-primary-600"
            />
            ยอดนี้เป็นอีกยอดหนึ่ง ไม่ใช่ยอดเดียวกัน
          </label>
        </Notice>
      )}
      <Field label="ข้อความในใบกำกับ" required hint="ไม่ต้องระบุรถ แก้ได้ตามที่ไฟแนนซ์กำหนด">
        <Input maxLength={255} value={description} onChange={(e) => setText(e.target.value)} />
      </Field>
      <CostField label="ยอดเงิน" value={cost} onChange={setCost} required />
      {company && !fee && <FeeSales {...sales} />}
      <Field label="หมายเหตุ (ไม่แสดงในใบกำกับ)">
        <Input maxLength={500} value={notes} placeholder="ไม่บังคับ" onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {error && <Notice tone="error">{error}</Notice>}
      <div className="flex flex-col gap-2">
        {canInvoice && !fee && (
          <Button onClick={() => save(true)} disabled={saving} variant="primary" size="lg" className="w-full">
            {saving ? "กำลังบันทึก…" : "ออกใบกำกับภาษี"}
          </Button>
        )}
        <Button onClick={() => save(false)} disabled={saving} variant={canInvoice && !fee ? "plain" : "primary"} size="lg" className="w-full">
          {fee ? "บันทึกการแก้ไข" : canInvoice ? "บันทึกไว้ก่อน ยังไม่ออกใบกำกับ" : "บันทึก"}
        </Button>
        {!fee && (
          <p className="text-center text-xs text-gray-500">
            {canInvoice
              ? "ถ้ายังไม่ออก ระบบจะออกใบกำกับให้เองเมื่ออนุมัติเงินก้อนแรก"
              : "ผู้มีสิทธิ์อนุมัติเงินเป็นผู้ออกใบกำกับภาษีจากรายการนี้"}
          </p>
        )}
      </div>
    </div>
  );
}
