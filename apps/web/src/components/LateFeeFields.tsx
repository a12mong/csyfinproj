"use client";

import type { LateFeeTerms } from "@csyfinproj/shared";
import Select from "@/components/Select";
import { formatPrice } from "@/lib/format";
import { usePreview } from "@/lib/usePreview";

/** The most the Contract Committee's hire-purchase notice allows, % per year of the overdue amount */
export const LEGAL_CAP_RATE = 5;

export interface LateFeeForm {
  type: "none" | LateFeeTerms["type"];
  value: string;
  period: LateFeeTerms["period"];
  grace_days: string;
  capped: boolean;
  cap_rate: string;
  round_down: boolean;
}

export function toLateFeeForm(terms: LateFeeTerms | null | undefined): LateFeeForm {
  return {
    type: terms?.type ?? "none",
    value: terms ? String(terms.value) : "",
    period: terms?.period ?? "year",
    grace_days: String(terms?.grace_days ?? 0),
    capped: terms ? terms.cap_rate !== null : true,
    cap_rate: String(terms?.cap_rate ?? LEGAL_CAP_RATE),
    round_down: terms?.round_down ?? true,
  };
}

const TYPES = [
  { value: "none", label: "ไม่คิดค่าปรับ" },
  { value: "percent", label: "คิดเป็น %" },
  { value: "fixed", label: "จำนวนเงินคงที่" },
] as const;

const PERIODS: Record<LateFeeTerms["type"], Array<{ value: LateFeeTerms["period"]; label: string; max?: number }>> = {
  percent: [
    { value: "year", label: "% ต่อปี", max: 100 },
    { value: "month", label: "% ต่อเดือน", max: 30 },
    { value: "day", label: "% ต่อวัน", max: 5 },
    { value: "once", label: "% ครั้งเดียวต่องวด", max: 100 },
  ],
  fixed: [
    { value: "day", label: "บาทต่อวัน" },
    { value: "once", label: "บาท ครั้งเดียวต่องวด" },
  ],
};

const twoDecimals = (s: string) => /^\d*\.?\d{0,2}$/.test(s.trim());

/** What is wrong with the form, or null when it can be saved. */
export function lateFeeError(form: LateFeeForm): string | null {
  if (form.type === "none") return null;
  const value = Number(form.value);
  if (!(value > 0) || !twoDecimals(form.value)) return "กรอกค่าปรับมากกว่า 0 ทศนิยมไม่เกิน 2 ตำแหน่ง";
  const max = PERIODS[form.type].find((p) => p.value === form.period)?.max;
  if (max !== undefined && value > max) return `ค่าปรับแบบนี้ใส่ได้ไม่เกิน ${max}%`;
  const grace = Number(form.grace_days);
  if (form.grace_days.trim() === "" || !Number.isInteger(grace) || grace < 0 || grace > 60) {
    return "วันผ่อนผันต้องเป็นจำนวนเต็ม 0 ถึง 60 วัน";
  }
  const cap = Number(form.cap_rate);
  if (form.capped && (!(cap > 0) || cap > 100 || !twoDecimals(form.cap_rate))) return "กรอกเพดานมากกว่า 0 แต่ไม่เกิน 100";
  return null;
}

/** The terms in one short line, for the summary before saving. */
export function lateFeeSummary(form: LateFeeForm): string {
  if (form.type === "none") return "ไม่คิด";
  const unit = PERIODS[form.type].find((p) => p.value === form.period)?.label ?? "";
  const grace = Number(form.grace_days) > 0 ? ` ผ่อนผัน ${form.grace_days} วัน` : "";
  const cap = form.capped ? ` ไม่เกิน ${form.cap_rate}% ต่อปี` : "";
  return `${form.value}${unit.startsWith("%") ? "" : " "}${unit}${grace}${cap}`;
}

/** API body for a form that lateFeeError accepts. */
export function fromLateFeeForm(form: LateFeeForm): LateFeeTerms | null {
  if (form.type === "none") return null;
  return {
    type: form.type,
    value: Number(form.value),
    period: form.period,
    grace_days: Number(form.grace_days),
    cap_rate: form.capped ? Number(form.cap_rate) : null,
    round_down: form.round_down,
  };
}

const EXAMPLE_AMOUNT = 2500;
const EXAMPLE_DAYS = 30;

const INPUT =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

/** Late fee terms: used for the shop's default, a new contract and an existing one. */
export default function LateFeeFields({
  form,
  onChange,
  exampleAmount = EXAMPLE_AMOUNT,
  unset = false,
}: {
  form: LateFeeForm;
  onChange: (form: LateFeeForm) => void;
  /** Installment amount the worked example uses */
  exampleAmount?: number;
  /** Nobody has chosen yet: no type is shown as picked, and picking "none" counts as a choice */
  unset?: boolean;
}) {
  const set = (patch: Partial<LateFeeForm>) => onChange({ ...form, ...patch });
  const error = lateFeeError(form);
  const terms = error ? null : fromLateFeeForm(form);
  const amount = exampleAmount > 0 ? exampleAmount : EXAMPLE_AMOUNT;
  const days = Math.max(EXAMPLE_DAYS, (terms?.grace_days ?? 0) + 1);

  let path: string | null = null;
  if (terms) {
    const params = new URLSearchParams({
      type: terms.type,
      value: String(terms.value),
      period: terms.period,
      grace_days: String(terms.grace_days),
      round_down: String(terms.round_down),
      amount: String(amount),
      days: String(days),
    });
    if (terms.cap_rate !== null) params.set("cap_rate", String(terms.cap_rate));
    path = `/late-fees/preview?${params}`;
  }
  const { data: example } = usePreview<{ text: string; fee: number; capped: boolean; uncapped: number }>(path);
  const aboveLegal = terms !== null && (terms.cap_rate === null || terms.cap_rate > LEGAL_CAP_RATE);

  return (
    <fieldset className="space-y-3">
      <legend className="block text-sm font-medium text-gray-700 mb-1">ค่าปรับชำระล่าช้า</legend>
      <div className="grid grid-cols-3 gap-2">
        {TYPES.map((t) => (
          <button
            key={t.value}
            type="button"
            aria-pressed={!unset && form.type === t.value}
            onClick={() =>
              (unset || t.value !== form.type) &&
              // The number means something else in the other unit, so it is cleared
              set({ type: t.value, value: "", period: t.value === "fixed" ? "day" : "year" })
            }
            className={`rounded-lg border px-2 py-2 text-sm font-medium transition-colors ${
              !unset && form.type === t.value
                ? "border-primary-500 bg-primary-50 text-primary-700"
                : "border-gray-200 text-gray-600 hover:border-gray-300"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {unset && (
        <p className="text-xs text-gray-500">
          ยังไม่ได้เลือก ถ้าปล่อยไว้ ร้านยังใส่ค่าปรับเริ่มต้นให้สัญญานี้ภายหลังได้
        </p>
      )}

      {form.type !== "none" && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="late-fee-value" className="block text-sm text-gray-700 mb-1">
                ค่าปรับ <span className="text-red-500">*</span>
              </label>
              <input
                id="late-fee-value"
                type="number"
                min={0}
                step={0.01}
                value={form.value}
                onChange={(e) => set({ value: e.target.value })}
                className={INPUT}
              />
            </div>
            <div>
              <label htmlFor="late-fee-period" className="block text-sm text-gray-700 mb-1">หน่วย</label>
              <Select
                id="late-fee-period"
                value={form.period}
                onChange={(e) => set({ period: e.target.value as LateFeeForm["period"] })}
                className={INPUT}
              >
                {PERIODS[form.type].map((p) => (
                  <option key={p.value} value={p.value}>{p.label}</option>
                ))}
              </Select>
            </div>
            <div>
              <label htmlFor="late-fee-grace" className="block text-sm text-gray-700 mb-1">ผ่อนผันให้ (วัน)</label>
              <input
                id="late-fee-grace"
                type="number"
                min={0}
                max={60}
                value={form.grace_days}
                onChange={(e) => set({ grace_days: e.target.value })}
                className={INPUT}
              />
              <p className="mt-1 text-xs text-gray-500">ช้าไม่เกินนี้ไม่คิด ถ้าเกินจะนับจากวันครบกำหนด</p>
            </div>
            <div>
              <label htmlFor="late-fee-rounding" className="block text-sm text-gray-700 mb-1">การปัดเศษ</label>
              <Select
                id="late-fee-rounding"
                value={form.round_down ? "down" : "none"}
                onChange={(e) => set({ round_down: e.target.value === "down" })}
                className={INPUT}
              >
                <option value="down">ปัดลงเป็นบาทเต็ม</option>
                <option value="none">ไม่ปัด (มีสตางค์)</option>
              </Select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-sm text-gray-700">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={form.capped} onChange={(e) => set({ capped: e.target.checked })} />
              จำกัดไม่เกิน
            </label>
            <input
              type="number"
              aria-label="เพดานค่าปรับ % ต่อปี"
              min={0}
              step={0.01}
              value={form.cap_rate}
              disabled={!form.capped}
              onChange={(e) => set({ cap_rate: e.target.value })}
              className="w-20 rounded-lg border border-gray-300 px-2 py-1 text-sm disabled:bg-gray-100 disabled:text-gray-400"
            />
            <span>% ต่อปีของค่างวดที่ค้าง</span>
          </div>

          {error && <p className="text-xs text-red-600">{error}</p>}
          {aboveLegal && (
            <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
              สคบ. กำหนดให้คิดค่าปรับสัญญาเช่าซื้อรถได้ไม่เกิน {LEGAL_CAP_RATE}% ต่อปีของค่างวดที่ค้าง
              ค่าที่ตั้งไว้อาจเกินเพดานนี้
            </p>
          )}
          {terms && example && (
            <div className="rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600 space-y-0.5">
              <p>{example.text}</p>
              <p>
                ตัวอย่าง: ค้างค่างวด {formatPrice(amount)} ช้า {days} วัน ค่าปรับ{" "}
                <strong className="text-gray-900">{formatPrice(example.fee)}</strong>
                {example.capped && ` (คำนวณได้ ${formatPrice(example.uncapped)} แต่ถูกจำกัดที่เพดาน)`}
              </p>
            </div>
          )}
        </>
      )}
    </fieldset>
  );
}
