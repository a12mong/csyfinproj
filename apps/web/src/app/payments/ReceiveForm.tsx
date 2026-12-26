"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ContractLateFees } from "@csyfinproj/shared";
import DateInput from "@/components/DateInput";
import Select from "@/components/Select";
import { API_BASE_URL, apiErrorFrom } from "@/lib/api";
import { formatPrice, round2, sumMoney, toNum, todayLocalISO } from "@/lib/format";
import { receiptFor } from "@/lib/receive";
import type { ReceiptRef } from "@/lib/sales";
import { alertError, alertInfo, confirm, toastSuccess } from "@/lib/swal";
import { usePreview } from "@/lib/usePreview";
import { ContractPicker, CustomerPicker, InstallmentPicker, type PickerProps } from "./ContractPickers";
import { SalePicker, buyerOf } from "./SalePicker";
import { WholesalePicker } from "./WholesalePicker";
import { AllocationPreview, ContractBalance } from "./TargetSummary";
import { allocate, owedOn } from "./helpers";
import type { Target } from "./types";
import { Label, Notice, inputClass } from "./ui";

export type Mode = "customer" | "installment" | "contract" | "sale" | "wholesale";

const MODES: Record<Mode, { label: string; missing: string }> = {
  customer: { label: "ลูกค้า", missing: "กรุณาค้นหาลูกค้าและเลือกสัญญาก่อน" },
  installment: { label: "งวดชำระ", missing: "กรุณาเลือกงวดที่ต้องการชำระ" },
  contract: { label: "เลขสัญญา", missing: "กรุณาค้นหาและเลือกสัญญาก่อน" },
  sale: { label: "รายการขาย", missing: "กรุณาค้นหารายการขายและเลือกรายการที่รับชำระ" },
  wholesale: { label: "ขายส่ง", missing: "กรุณาเลือกบิลขายส่ง" },
};

/** What the address asks for, e.g. /payments?saleId=…&purpose=down_payment */
export interface Preset {
  mode: Mode;
  id?: string;
  purpose?: string;
  addonId?: string;
}

const daysAgo = (n: number) => todayLocalISO(new Date(Date.now() - n * 86_400_000));

/** What can go to installments (or the sale item) at most. */
function balanceOf(target: Target): number {
  if (target.kind === "sale") return target.item.outstanding;
  if (target.kind === "wholesale") return target.bill.outstanding;
  if (target.kind === "installment") return owedOn(target.installment);
  return sumMoney(target.installments, owedOn);
}

function payerOf(target: Target): string {
  if (target.kind === "sale") return buyerOf(target.sale)?.name ?? "";
  if (target.kind === "wholesale") return target.bill.customer.name;
  if (target.kind === "installment") return target.installment.sale?.customer?.name ?? "";
  return target.contract.customer?.name ?? "";
}

/**
 * One payment. The money goes to `target` and nothing else: every picker clears it
 * as soon as its search changes, and every payment starts with a new form.
 */
export function ReceiveForm({
  preset,
  onSaved,
}: {
  preset: Preset;
  /** `mode` = the way of searching in use, to go on with */
  onSaved: (message: string, mode: Mode, receipt?: ReceiptRef) => void;
}) {
  const [picker, setPicker] = useState<Preset>(preset);
  const [target, setTarget] = useState<Target | null>(null);
  const [amount, setAmount] = useState("");
  const [paymentDate, setPaymentDate] = useState(todayLocalISO());
  const [channel, setChannel] = useState<"cash" | "bank_transfer" | "line">("cash");
  const [slip, setSlip] = useState<File | null>(null);
  const [slipPreview, setSlipPreview] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const select = useCallback<PickerProps["onSelect"]>((next, suggested) => {
    setTarget(next);
    setAmount(suggested ? String(suggested) : "");
    setError(null);
  }, []);

  function changePicker(next: Preset) {
    setPicker(next);
    select(null);
  }

  useEffect(() => {
    if (!slip) return setSlipPreview(null);
    const url = URL.createObjectURL(slip);
    setSlipPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [slip]);

  // ── Late fee owed on the chosen contract, as of the payment date ──
  const contractId = target?.kind === "contract" ? target.contract.id : null;
  const lateFees = usePreview<ContractLateFees>(
    contractId && paymentDate ? `/late-fees/contracts/${contractId}?as_of=${paymentDate}` : null
  );
  const owedFees = contractId && !lateFees.loading ? lateFees.data : null;
  const owedFee = owedFees?.outstanding ?? 0;
  const [lateFeeAmount, setLateFeeAmount] = useState("");
  // Filled in for each contract and date; what the cashier typed since then stays
  const feeTyped = useRef(false);
  useEffect(() => {
    feeTyped.current = false;
  }, [contractId, paymentDate]);
  useEffect(() => {
    if (feeTyped.current) return;
    setLateFeeAmount(owedFee > 0 ? String(owedFee) : "");
  }, [owedFees, owedFee]);

  const paid = toNum(amount);
  const fee = owedFee > 0 ? toNum(lateFeeAmount) : 0;
  const balance = target ? balanceOf(target) : 0;
  const allocation = target?.kind === "contract" ? allocate(target.installments, paid) : [];

  function problem(): string | null {
    if (!target) return MODES[picker.mode].missing;
    if (!paymentDate) return "กรุณาระบุวันที่ชำระ";
    if (paid < 0 || fee < 0 || !(paid > 0 || fee > 0)) return "กรุณาระบุจำนวนเงิน";
    if (paid > balance) return `รับเงินเกินยอดค้าง (ค้าง ${formatPrice(balance)})`;
    if (fee > owedFee) return `ค่าปรับที่ค้างมี ${formatPrice(owedFee)} รับเกินจากนี้ไม่ได้`;
    if (channel === "bank_transfer" && !slip) return "รับชำระแบบโอนธนาคารต้องแนบรูปสลิป";
    return null;
  }

  async function submit(withReceipt: boolean) {
    if (submitting) return;
    const refused = problem();
    setError(refused);
    if (refused || !target) return;

    if (allocation.length > 1) {
      const first = allocation[0]!.installment.installmentNumber;
      const last = allocation[allocation.length - 1]!.installment.installmentNumber;
      const ok = await confirm({
        title: `รับชำระ ${allocation.length} งวดพร้อมกัน?`,
        text: `ยอดนี้จะตัด ${allocation.length} งวด (งวดที่ ${first}–${last}) รวม ${formatPrice(paid)}`,
        confirmText: "บันทึก",
      });
      if (!ok) return;
    }

    const form = new FormData();
    if (target.kind === "sale") {
      form.append("sale_id", target.sale.id);
      form.append("purpose", target.item.purpose);
      if (target.item.addon_id) form.append("addon_id", target.item.addon_id);
    } else if (target.kind === "wholesale") {
      form.append("wholesale_bill_id", target.bill.id);
    } else if (target.kind === "installment") {
      form.append("installment_id", target.installment.id);
    } else {
      form.append("contract_id", target.contract.id);
    }
    form.append("amount", String(paid));
    if (fee > 0) form.append("late_fee_amount", String(fee));
    form.append("payment_date", paymentDate);
    form.append("payment_channel", channel);
    if (notes.trim()) form.append("notes", notes.trim());
    if (slip) form.append("slip_image", slip);

    setSubmitting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/payments`, { method: "POST", credentials: "include", body: form });
      if (!res.ok) throw await apiErrorFrom(res);
      const { data, warnings = [] } = (await res.json()) as { data: { batchId: string }; warnings?: string[] };
      const message = `บันทึกรับชำระ ${formatPrice(round2(paid + fee))} จาก ${payerOf(target)} แล้ว รออนุมัติ`;
      let receipt: ReceiptRef | undefined;
      if (withReceipt) {
        try {
          receipt = await receiptFor(data.batchId);
        } catch (err) {
          // The money is recorded: this form must not record it again
          warnings.push(`ออกใบเสร็จไม่สำเร็จ: ${err instanceof Error ? err.message : ""} กดออกใบเสร็จอีกครั้งได้ที่รายการ`);
        }
      }
      if (warnings.length > 0) alertInfo("บันทึกการรับชำระแล้ว", warnings.join("\n"));
      else toastSuccess("บันทึกการรับชำระแล้ว");
      onSaved(message, picker.mode, receipt);
    } catch (err) {
      const message = err instanceof Error ? err.message : "บันทึกการรับชำระไม่สำเร็จ";
      alertError(message);
      setError(message);
    } finally {
      setSubmitting(false);
    }
  }

  const pickerProps: PickerProps = { initialId: picker.id, target, onSelect: select };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit(true);
      }}
      className="space-y-4"
    >
      <div>
        <Label required>วิธีค้นหารายการ</Label>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {(Object.keys(MODES) as Mode[]).map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={picker.mode === m}
              onClick={() => picker.mode !== m && changePicker({ mode: m })}
              className={`whitespace-nowrap py-1.5 px-2 rounded-md text-sm font-medium border transition-colors ${
                picker.mode === m
                  ? "bg-primary-600 text-white border-primary-600"
                  : "bg-white text-gray-600 border-gray-300 hover:border-gray-400"
              }`}
            >
              {MODES[m].label}
            </button>
          ))}
        </div>
      </div>

      {picker.mode === "customer" && <CustomerPicker {...pickerProps} />}
      {picker.mode === "installment" && <InstallmentPicker {...pickerProps} />}
      {picker.mode === "contract" && <ContractPicker {...pickerProps} />}
      {picker.mode === "wholesale" && <WholesalePicker {...pickerProps} />}
      {picker.mode === "sale" && (
        <SalePicker
          {...pickerProps}
          initialPurpose={picker.purpose}
          initialAddonId={picker.addonId}
          onOpenContract={(id) => changePicker({ mode: "contract", id })}
        />
      )}

      {target?.kind === "contract" && (
        <ContractBalance target={target} onAmount={(value) => setAmount(String(value))} />
      )}

      <div>
        <Label required htmlFor="amount">
          {target?.kind === "sale"
            ? `จำนวนเงิน ${target.item.label} (บาท)`
            : picker.mode === "wholesale"
              ? "จำนวนเงินค่ารถขายส่ง (บาท)"
              : "จำนวนเงินค่างวด (บาท)"}
        </Label>
        <input
          id="amount"
          type="number"
          min="0"
          step="0.01"
          placeholder="0"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className={inputClass}
        />
        {target && paid > balance && (
          <p className="mt-1 text-xs text-red-600">เกินยอดค้าง {formatPrice(balance)}</p>
        )}
      </div>
      {target?.kind === "contract" && allocation.length > 0 && paid <= balance && (
        <AllocationPreview installments={target.installments} amount={paid} />
      )}

      {/* Late fee, only when this contract owes one on the payment date */}
      {lateFees.error && contractId && <p className="text-xs text-red-600">ตรวจค่าปรับไม่ได้: {lateFees.error}</p>}
      {owedFees && owedFee > 0 && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5 space-y-2">
          <label htmlFor="late-fee-amount" className="block text-sm font-medium text-red-800">
            ค่าปรับที่รับครั้งนี้ (บาท)
          </label>
          <input
            id="late-fee-amount"
            type="number"
            min="0"
            max={owedFee}
            step="0.01"
            value={lateFeeAmount}
            onChange={(e) => {
              feeTyped.current = true;
              setLateFeeAmount(e.target.value);
            }}
            className={inputClass}
          />
          <p className="text-xs text-red-700">
            ค้างถึงวันที่ชำระ {formatPrice(owedFee)}:{" "}
            {owedFees.lines
              .filter((l) => l.outstanding > 0)
              .map((l) => `งวดที่ ${l.installment_number} ช้า ${l.days_late} วัน ${formatPrice(l.outstanding)}`)
              .join(" · ")}{" "}
            ถ้ายังไม่รับ ใส่ 0 แล้วยอดจะค้างไว้
          </p>
        </div>
      )}

      <div>
        <Label required htmlFor="payment-date">
          วันที่ชำระ
        </Label>
        <DateInput
          id="payment-date"
          required
          min={daysAgo(365)}
          max={todayLocalISO()}
          value={paymentDate}
          onChange={setPaymentDate}
          className={inputClass}
        />
      </div>

      <div>
        <Label htmlFor="payment-channel">ช่องทางชำระ</Label>
        <Select
          id="payment-channel"
          value={channel}
          onChange={(e) => setChannel(e.target.value as typeof channel)}
          className={inputClass}
        >
          <option value="cash">เงินสด</option>
          <option value="bank_transfer">โอนธนาคาร</option>
          <option value="line">สลิปจากแชท LINE</option>
        </Select>
      </div>

      <div>
        <Label required={channel === "bank_transfer"} htmlFor="slip">
          รูปสลิป{channel !== "bank_transfer" && " (ไม่บังคับ)"}
        </Label>
        <input
          id="slip"
          type="file"
          accept="image/jpeg,image/png"
          onChange={(e) => setSlip(e.target.files?.[0] ?? null)}
          className="block w-full text-sm text-gray-500 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border-0 file:text-sm file:font-medium file:bg-primary-50 file:text-primary-700 hover:file:bg-primary-100 cursor-pointer"
        />
        {slipPreview && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={slipPreview}
            alt="ตัวอย่างสลิป"
            className="mt-3 max-h-48 rounded-lg border border-gray-200 object-contain"
          />
        )}
      </div>

      <div>
        <Label htmlFor="notes">หมายเหตุ</Label>
        <textarea
          id="notes"
          rows={2}
          maxLength={1000}
          placeholder="บันทึกภายใน…"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className={`${inputClass} resize-none`}
        />
      </div>

      {target && (paid > 0 || fee > 0) && (
        <div className="rounded-lg border border-primary-200 bg-primary-50 px-3 py-2.5 text-sm text-primary-900">
          <p>
            รับจาก <strong>{payerOf(target)}</strong>
            {target.kind === "contract" && <span className="font-mono"> · {target.contract.contractNumber}</span>}
            {target.kind === "sale" && ` · ${target.item.label}`}
            {target.kind === "wholesale" && ` · บิลขายส่ง ${target.bill.bill_number}`}
          </p>
          <p className="font-semibold">
            รวมรับเงิน {formatPrice(round2(paid + fee))}
            {fee > 0 && ` (ค่างวด ${formatPrice(paid)} + ค่าปรับ ${formatPrice(fee)})`}
          </p>
        </div>
      )}
      {error && <Notice tone="error">{error}</Notice>}

      <button
        type="submit"
        disabled={submitting || lateFees.loading}
        className="w-full py-2.5 px-4 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors shadow-sm"
      >
        {submitting ? "กำลังบันทึก…" : "บันทึกและออกใบเสร็จ"}
      </button>
      <button
        type="button"
        onClick={() => submit(false)}
        disabled={submitting || lateFees.loading}
        className="w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50"
      >
        บันทึกอย่างเดียว
      </button>
    </form>
  );
}
