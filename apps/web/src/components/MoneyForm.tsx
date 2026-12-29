import { useState, type ReactNode } from "react";
import DateInput from "@/components/DateInput";
import { CASH, MoneyChannel, SlipInput, slipMissing, slipOf, type Channel, type MoneyHow } from "@/components/MoneyChannel";
import { WithheldTax } from "@/components/WithheldTax";
import { formatPrice, round2, toNum, todayLocalISO } from "@/lib/format";
import { Button, Field, Input, Notice } from "@/components/ui";

export interface Money {
  amount: number;
  /** YYYY-MM-DD */
  date: string;
  /** Undefined when nothing changes hands */
  channel?: Channel;
  /** Tax a finance company kept back, on top of `amount` */
  withheld: number;
  notes: string;
  slip: File | null;
}

/** Money in or out: how much, when, cash or transfer. Each button saves the same in its own way. */
export function MoneyForm({
  amountLabel,
  suggested,
  max,
  channelLabel,
  fromFinance = false,
  notesRequired = false,
  notesPlaceholder = "ไม่บังคับ",
  buttons,
  children,
}: {
  amountLabel: string;
  suggested: number | null;
  /** What may come in at most, tax that was kept back included */
  max?: number;
  /** Left out when nothing changes hands */
  channelLabel?: string;
  /** Transferred by a finance company: it may have kept back tax, and there is not always a slip */
  fromFinance?: boolean;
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
  const [withheldText, setWithheld] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const value = toNum(amount);
  const withheld = fromFinance ? toNum(withheldText) : 0;
  /** Less than what is owed. Not more than what came in: that is a part of the money, and no tax */
  const missing = max !== undefined && value > 0 && withheld === 0 ? round2(max - value) : 0;
  function problem(): string | null {
    if (value <= 0) return "กรุณาใส่จำนวนเงิน";
    if (withheld < 0 || withheld >= value) return "ภาษีหัก ณ ที่จ่ายต้องน้อยกว่ายอดที่เข้าบัญชี";
    if (max !== undefined && round2(value + withheld) > max) {
      return `ใส่ได้ไม่เกิน ${formatPrice(max)}${withheld > 0 ? " รวมภาษีที่ถูกหัก" : ""}`;
    }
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
        withheld,
        notes: notes.trim(),
        slip: fromFinance ? how.slip : channelLabel ? slipOf(how) : null,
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
        <Field label={amountLabel}>
          <Input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={amount}
            placeholder="0"
            onChange={(e) => setAmount(e.target.value)}
            className="text-right font-semibold tabular-nums"
          />
        </Field>
        <Field label="วันที่">
          <DateInput required max={todayLocalISO()} value={date} onChange={setDate} />
        </Field>
      </div>
      {channelLabel && <MoneyChannel label={channelLabel} value={how} onChange={setHow} />}
      {fromFinance && (
        <>
          <WithheldTax
            label="ภาษีหัก ณ ที่จ่าย (ถ้ามี)"
            value={withheldText}
            onChange={setWithheld}
            missing={missing < value ? missing : 0}
            than="ยอดที่ค้าง"
          />
          <SlipInput file={how.slip} onChange={(slip) => setHow({ ...how, slip })} label="แนบหลักฐานการโอน (ถ้ามี)" />
        </>
      )}
      <Field label={notesRequired ? "เหตุผล" : "หมายเหตุ"}>
        <Input maxLength={500} value={notes} placeholder={notesPlaceholder} onChange={(e) => setNotes(e.target.value)} />
      </Field>
      {error && (
        <Notice tone="error">{error}</Notice>
      )}
      <div className="flex flex-col gap-2">
        {buttons.map((b, i) => (
          <Button
            key={b.label}
            variant={i === 0 ? "primary" : "plain"}
            size="lg"
            disabled={saving}
            onClick={() => save(b.onSave)}
            className="w-full"
          >
            {saving && i === 0 ? "กำลังบันทึก…" : b.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
