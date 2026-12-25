"use client";

import { splitVat, vatDiffers } from "@/lib/document-math";
import { amountText } from "@/lib/receiving";
import { confirm } from "@/lib/swal";

/** VAT rate for goods typed in by hand; receiving takes it from the supplier's document. */
const VAT_RATE = 7;

const INPUT =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 bg-white";

export interface CostInput {
  price: string;
  includesVat: boolean;
  /** Empty = calculated */
  vat: string;
}

export const EMPTY_COST: CostInput = { price: "", includesVat: false, vat: "" };

/**
 * A stored cost as typed input: before VAT, with its VAT where known. Keep it as
 * the `initial` of the functions below, to tell what the user changed.
 */
export function costInput(costPrice: number | string, costVat?: number | string | null): CostInput {
  return {
    price: String(costPrice),
    includesVat: false,
    vat: costVat == null ? "" : String(costVat),
  };
}

const typedNumber = (text: string) => (text.trim() ? Number(text) : null);

/**
 * Whether the user changed the cost. Forms send, and check, only a changed one:
 * a stored cost stays as it is, also when its VAT was never recorded.
 */
export function costChanged(cost: CostInput, initial: CostInput): boolean {
  return (
    cost.includesVat !== initial.includesVat ||
    typedNumber(cost.price) !== typedNumber(initial.price) ||
    typedNumber(cost.vat) !== typedNumber(initial.vat)
  );
}

function split(cost: CostInput, vat = cost.vat) {
  return splitVat(typedNumber(cost.price) || 0, VAT_RATE, cost.includesVat, vat.trim() ? Number(vat) || 0 : null);
}

/** What the API stores: cost before VAT and its VAT. */
export function costPayload(cost: CostInput) {
  const { beforeVat, vat } = split(cost);
  return { cost_price: beforeVat, cost_vat: vat };
}

/** Error text for a changed cost that can't be saved, or undefined. */
export function costError(cost: CostInput): string | undefined {
  const price = typedNumber(cost.price);
  if (price === null) return "กรุณากรอกราคาทุน (ใส่ 0 ถ้าไม่มีทุน)";
  if (!Number.isFinite(price) || price < 0) return "กรุณากรอกราคาทุนที่ถูกต้อง";
  const { beforeVat, vat } = split(cost);
  if (vat < 0) return "ยอด VAT ไม่ถูกต้อง";
  if (vat > beforeVat) return "ยอด VAT มากกว่าราคาทุน";
  return undefined;
}

/** Question to ask before saving typed VAT that is more than rounding away from the calculated one. */
export function costWarning(cost: CostInput): string | undefined {
  if (!cost.vat.trim()) return undefined;
  const typed = split(cost).vat;
  const calculated = split(cost, "").vat;
  return vatDiffers(typed, calculated)
    ? `ยอด VAT ที่กรอก ${amountText(typed)} ต่างจากที่คำนวณ ${amountText(calculated)} บาท ใช้ตามที่กรอกหรือไม่?`
    : undefined;
}

/** Ask about unusual VAT. True when there is nothing to ask or the user confirms. */
export async function confirmCost(cost: CostInput): Promise<boolean> {
  const warning = costWarning(cost);
  if (!warning) return true;
  return confirm({
    title: "ตรวจสอบยอด VAT",
    text: warning,
    confirmText: "ใช้ตามที่กรอก",
    cancelText: "กลับไปแก้",
    icon: "warning",
  });
}

/** Cost price with a tick for "includes VAT" and a VAT amount that can be corrected. */
export default function CostField({
  value,
  onChange,
  error,
  required,
  note,
}: {
  value: CostInput;
  onChange: (value: CostInput) => void;
  error?: string;
  required?: boolean;
  note?: string;
}) {
  const { beforeVat, vat, includingVat } = split(value);
  return (
    <fieldset className="rounded-lg border border-gray-200 p-4">
      <legend className="px-1 text-sm font-medium text-gray-700">
        ราคาทุน (บาท) {required && <span className="text-red-500">*</span>}
      </legend>
      <label className="flex items-center gap-2 text-sm text-gray-700 mb-3">
        <input
          type="checkbox"
          checked={value.includesVat}
          onChange={(e) => onChange({ ...value, includesVat: e.target.checked, vat: "" })}
        />
        ราคาที่กรอกรวม VAT แล้ว
      </label>
      <div className="grid grid-cols-2 gap-4">
        <label className="block text-xs text-gray-500">
          ราคาทุน ({value.includesVat ? "รวม VAT" : "ก่อน VAT"})
          <input
            type="number"
            min={0}
            step={0.01}
            value={value.price}
            // A VAT amount typed for the old price does not belong to the new one
            onChange={(e) => onChange({ ...value, price: e.target.value, vat: "" })}
            className={`${INPUT} mt-1`}
          />
        </label>
        <label className="block text-xs text-gray-500">
          ยอด VAT (แก้ได้)
          <input
            type="number"
            min={0}
            step={0.01}
            value={value.vat}
            placeholder={vat.toFixed(2)}
            onChange={(e) => onChange({ ...value, vat: e.target.value })}
            className={`${INPUT} mt-1`}
          />
        </label>
      </div>
      <p className="mt-2 text-xs text-gray-600 tabular-nums">
        ก่อน VAT {amountText(beforeVat)} · VAT {amountText(vat)} · รวม VAT {amountText(includingVat)}
      </p>
      {note && <p className="mt-1 text-xs text-amber-700">{note}</p>}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </fieldset>
  );
}

/** Three table cells: cost before VAT, its VAT, cost including VAT. */
export function CostCells({
  costPrice,
  costVat,
}: {
  costPrice?: number | string | null;
  costVat?: number | string | null;
}) {
  const cell = "px-5 py-3 text-right tabular-nums";
  const before = costPrice == null ? null : Number(costPrice);
  const vat = before === null || costVat == null ? null : Number(costVat);
  return (
    <>
      <td className={`${cell} text-gray-900`}>
        {/* Added by someone who may not see costs, so nobody gave one yet */}
        {before === 0 && vat === null ? (
          <span className="text-xs text-gray-400">ไม่ได้ระบุ</span>
        ) : before === null ? (
          <span className="whitespace-nowrap text-xs text-amber-700">รอใบกำกับ</span>
        ) : (
          amountText(before)
        )}
      </td>
      <td className={`${cell} text-gray-600`}>
        {before !== null && vat === null ? (
          <span className="text-xs text-gray-400">ไม่ได้ระบุ</span>
        ) : (
          amountText(vat)
        )}
      </td>
      <td className={`${cell} text-gray-900`}>
        {amountText(before === null || vat === null ? null : before + vat)}
      </td>
    </>
  );
}

export function CostHeaders() {
  return (
    <>
      {["ทุนก่อน VAT", "ยอด VAT", "ทุนรวม VAT"].map((label) => (
        <th key={label} className="text-right px-5 py-3 font-medium text-gray-500 whitespace-nowrap">
          {label}
        </th>
      ))}
    </>
  );
}
