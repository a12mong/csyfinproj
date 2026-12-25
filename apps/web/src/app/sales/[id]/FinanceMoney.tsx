"use client";

import { useState } from "react";
import FormModal from "@/components/FormModal";
import { SlipInput } from "@/components/MoneyChannel";
import { postWithSlip } from "@/lib/api";
import { formatPrice, round2, todayLocalISO, toNum } from "@/lib/format";
import { alertInfo, toastSuccess } from "@/lib/swal";
import { Field, INPUT } from "../form/pickers";
import { Box, Line, Sum } from "../form/Totals";
import type { SaleDetail } from "./types";

/** A transfer from the finance company: the rest of the price, the commission, or both together. */
export default function FinanceMoney({
  sale,
  owed,
  promised,
  onClose,
  onSaved,
}: {
  sale: SaleDetail;
  /** Of the price, not received yet */
  owed: number;
  /** Of the commission agreed on, not received yet */
  promised: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const text = (amount: number) => (amount > 0 ? String(amount) : "");
  const [payout, setPayout] = useState(text(owed));
  const [commission, setCommission] = useState(text(promised));
  const [withheld, setWithheld] = useState("");
  const [date, setDate] = useState(todayLocalISO());
  const [slip, setSlip] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const total = round2(toNum(payout) + toNum(commission));
  // Companies keep back tax from a commission, so less comes in than was agreed on
  const short = toNum(commission) > 0 ? round2(promised - toNum(commission) - toNum(withheld)) : 0;

  async function save() {
    if (saving) return;
    const refused =
      total <= 0
        ? "กรุณาใส่ยอดที่เข้าบัญชี"
        : toNum(payout) > owed
          ? `ค่ารถค้างรับ ${formatPrice(owed)} ส่วนที่เกินให้ใส่ในช่องค่าคอม`
          : toNum(withheld) > 0 && toNum(withheld) >= toNum(commission)
            ? "ภาษีหัก ณ ที่จ่ายต้องน้อยกว่าค่าคอมที่เข้าบัญชี"
            : !date
              ? "กรุณาเลือกวันที่เงินเข้า"
              : null;
    setError(refused);
    if (refused) return;
    setSaving(true);
    try {
      const { warnings } = await postWithSlip<{ warnings?: string[] }>(
        `/sales/${sale.id}/finance-money`,
        { received_on: date, payout: toNum(payout), commission: toNum(commission), withheld_tax: toNum(withheld) },
        slip
      );
      if (warnings?.length) alertInfo("บันทึกแล้ว", warnings.join("\n"));
      else toastSuccess("บันทึกเงินไฟแนนซ์แล้ว รออนุมัติ");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  const money = (label: string, value: string, onChange: (value: string) => void) => (
    <Field label={label}>
      <input
        type="number"
        inputMode="decimal"
        min={0}
        step="0.01"
        value={value}
        placeholder="0"
        onChange={(e) => onChange(e.target.value)}
        className={`${INPUT} text-right font-semibold tabular-nums`}
      />
    </Field>
  );

  return (
    <FormModal open onClose={onClose} title={`เงินจาก ${sale.financeCompanyName ?? "ไฟแนนซ์"}`} fullOnPhone>
      <div className="space-y-4">
        <p className="text-sm text-gray-600">ใส่ตามยอดที่เข้าบัญชีจริง ถ้าค่ารถกับค่าคอมเข้าคนละวัน ให้บันทึกแยกครั้ง</p>
        <div className="grid grid-cols-2 gap-3">
          {money(owed > 0 ? `ค่ารถ (รอ ${formatPrice(owed)})` : "ค่ารถ (ครบแล้ว)", payout, setPayout)}
          {money(promised > 0 ? `ค่าคอม (รอ ${formatPrice(promised)})` : "ค่าคอม", commission, setCommission)}
        </div>
        {toNum(commission) > 0 && (
          <div>
            {money("ภาษีที่ไฟแนนซ์หักไว้จากค่าคอม (ถ้ามี)", withheld, setWithheld)}
            <p className="mt-1 text-xs text-gray-500">
              {short > 0
                ? `ค่าคอมเข้าน้อยกว่าที่ตกลง ${formatPrice(short)} ถ้าเป็นภาษีหัก ณ ที่จ่าย ให้ใส่ในช่องนี้`
                : "ดูยอดได้จากหนังสือรับรองการหักภาษี ณ ที่จ่าย"}
            </p>
          </div>
        )}
        <Field label="วันที่เงินเข้าบัญชี">
          <input type="date" max={todayLocalISO()} value={date} onChange={(e) => setDate(e.target.value)} className={INPUT} />
        </Field>
        <SlipInput file={slip} onChange={setSlip} label="แนบหลักฐานการโอน (ถ้ามี)" />
        <Box>
          <Line label="ค่ารถ" amount={toNum(payout)} />
          <Line label="ค่าคอม" amount={toNum(commission)} />
          <Sum label="เข้าบัญชีรวม" amount={total} />
          {toNum(withheld) > 0 && <Line label="ค่าคอมก่อนหักภาษี" amount={round2(toNum(commission) + toNum(withheld))} />}
        </Box>
        {error && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="w-full rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50"
        >
          {saving ? "กำลังบันทึก…" : "บันทึก"}
        </button>
      </div>
    </FormModal>
  );
}
