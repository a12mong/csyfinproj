import { useState, type ReactNode } from "react";
import DateInput from "@/components/DateInput";
import { CASH, MoneyChannel, slipMissing, slipOf, type Channel, type MoneyHow } from "@/components/MoneyChannel";
import { formatPrice, toNum, todayLocalISO } from "@/lib/format";

const INPUT =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";
const LABEL = "mb-1 block text-xs font-medium text-gray-600";

export interface Money {
  amount: number;
  /** YYYY-MM-DD */
  date: string;
  /** Undefined when nothing changes hands */
  channel?: Channel;
  notes: string;
  slip: File | null;
}

/** Money in or out: how much, when, cash or transfer. Each button saves the same in its own way. */
export function MoneyForm({
  amountLabel,
  suggested,
  max,
  channelLabel,
  notesRequired = false,
  notesPlaceholder = "ไม่บังคับ",
  buttons,
  children,
}: {
  amountLabel: string;
  suggested: number | null;
  max?: number;
  /** Left out when nothing changes hands */
  channelLabel?: string;
  /** What is missing when the reason is left out */
  notesRequired?: boolean;
  notesPlaceholder?: string;
  /** The first is the main one. Throwing keeps the form open and shows why */
  buttons: Array<{ label: string; onSave: (money: Money) => Promise<void> }>;
  children?: ReactNode;
}) {
  const [amount, setAmount] = useState(suggested === null ? "" : String(suggested));
  const [date, setDate] = useState(todayLocalISO());
  const [how, setHow] = useState<MoneyHow>(CASH);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = toNum(amount);
  function problem(): string | null {
    if (value <= 0) return "กรุณาใส่จำนวนเงิน";
    if (max !== undefined && value > max) return `ใส่ได้ไม่เกิน ${formatPrice(max)}`;
    if (!date) return "กรุณาเลือกวันที่";
    if (channelLabel && slipMissing(how)) return "เงินโอนต้องแนบสลิป";
    if (notesRequired && notes.trim().length < 3) return "กรุณาใส่เหตุผล";
    return null;
  }

  async function save(onSave: (money: Money) => Promise<void>) {
    if (saving) return;
    const refused = problem();
    setError(refused);
    if (refused) return;
    setSaving(true);
    try {
      await onSave({
        amount: value,
        date,
        ...(channelLabel && { channel: how.channel }),
        notes: notes.trim(),
        slip: channelLabel ? slipOf(how) : null,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {children}
      <div className="grid grid-cols-2 gap-3">
        <label>
          <span className={LABEL}>{amountLabel}</span>
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={amount}
            placeholder="0"
            onChange={(e) => setAmount(e.target.value)}
            className={`${INPUT} text-right font-semibold tabular-nums`}
          />
        </label>
        <label>
          <span className={LABEL}>วันที่</span>
          <DateInput required max={todayLocalISO()} value={date} onChange={setDate} className={INPUT} />
        </label>
      </div>
      {channelLabel && <MoneyChannel label={channelLabel} value={how} onChange={setHow} />}
      <label className="block">
        <span className={LABEL}>{notesRequired ? "เหตุผล" : "หมายเหตุ"}</span>
        <input type="text" maxLength={500} value={notes} placeholder={notesPlaceholder} onChange={(e) => setNotes(e.target.value)} className={INPUT} />
      </label>
      {error && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}
      <div className="flex flex-col gap-2">
        {buttons.map((b, i) => (
          <button
            key={b.label}
            type="button"
            disabled={saving}
            onClick={() => save(b.onSave)}
            className={`w-full rounded-lg px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-50 ${
              i === 0
                ? "bg-primary-600 text-white hover:bg-primary-700"
                : "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
            }`}
          >
            {saving && i === 0 ? "กำลังบันทึก…" : b.label}
          </button>
        ))}
      </div>
    </div>
  );
}
