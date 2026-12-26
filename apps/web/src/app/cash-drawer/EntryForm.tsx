"use client";

import { useState, type FormEvent } from "react";
import DateInput from "@/components/DateInput";
import FormModal from "@/components/FormModal";
import Select from "@/components/Select";
import { apiFetch } from "@/lib/api";
import { formatDate, formatPrice, sumMoney } from "@/lib/format";
import { alertInfo, confirm, toastSuccess } from "@/lib/swal";
import { Label, Notice, inputClass } from "../payments/ui";
import { Button, errorText, parseMoney } from "./parts";
import { PARTS_SALES, type Category, type Direction, type Drawer, type Entry } from "./types";

interface LineForm {
  key: number;
  category: string;
  description: string;
  reference: string;
  amount: string;
  transfer: string;
}

let nextKey = 0;
const emptyLine = (category = ""): LineForm => ({
  key: ++nextKey,
  category,
  description: "",
  reference: "",
  amount: "",
  transfer: "",
});
const lineOf = (e: Entry): LineForm => ({
  key: ++nextKey,
  category: e.category,
  description: e.description ?? "",
  reference: e.reference ?? "",
  amount: String(e.amount),
  transfer: e.transfer_amount ? String(e.transfer_amount) : "",
});

function lineError(line: LineForm, categories: Category[]): string | null {
  const category = categories.find((c) => c.key === line.category);
  if (!category) return "กรุณาเลือกประเภทรายการ";
  const amount = parseMoney(line.amount);
  const transfer = parseMoney(line.transfer);
  if (amount === null || transfer === null) return `${category.label}: จำนวนเงินไม่ถูกต้อง`;
  if (amount + (line.category === PARTS_SALES ? transfer : 0) <= 0) return `${category.label}: กรุณาระบุจำนวนเงิน`;
  if (category.needs_description && line.description.trim().length < 2) return `${category.label}: กรุณาระบุว่าเป็นค่าอะไร`;
  return null;
}

const toBody = (line: LineForm) => ({
  category: line.category,
  description: line.description.trim() || undefined,
  reference: line.reference.trim() || undefined,
  amount: parseMoney(line.amount)!,
  ...(line.category === PARTS_SALES && { transfer_amount: parseMoney(line.transfer)! }),
});

/** The day's parts total, split by where the money went. Only the cash part is in the drawer. */
function PartsAmounts({ line, onChange }: { line: LineForm; onChange: (patch: Partial<LineForm>) => void }) {
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      {(
        [
          ["amount", "เงินสด (อยู่ในเก๊ะ)"],
          ["transfer", "ลูกค้าโอน (ไม่อยู่ในเก๊ะ)"],
        ] as const
      ).map(([field, label]) => (
        <div key={field}>
          <Label htmlFor={`parts-${field}`}>{label}</Label>
          <input
            id={`parts-${field}`}
            inputMode="decimal"
            placeholder="0.00"
            autoFocus={field === "amount"}
            value={line[field]}
            onChange={(e) => onChange({ [field]: e.target.value })}
            className={`${inputClass} text-right tabular-nums`}
          />
        </div>
      ))}
    </div>
  );
}

export type EntryFormMode = { kind: "new"; direction: Direction } | { kind: "parts" } | { kind: "edit"; entry: Entry };

const TITLES = { cash_in: "บันทึกเงินเข้าเก๊ะ", cash_out: "บันทึกเงินออกจากเก๊ะ" };

export function EntryForm({
  mode,
  drawer,
  onClose,
  onSaved,
}: {
  mode: EntryFormMode;
  drawer: Drawer;
  onClose: () => void;
  onSaved: () => void;
}) {
  const direction: Direction =
    mode.kind === "edit" ? mode.entry.direction : mode.kind === "new" ? mode.direction : "cash_in";
  const isParts = mode.kind === "parts" || (mode.kind === "edit" && mode.entry.category === PARTS_SALES);
  // The parts total has its own button and form
  const categories = drawer.categories.filter((c) => c.direction === direction && (isParts || c.key !== PARTS_SALES));
  const [lines, setLines] = useState<LineForm[]>(() => [
    mode.kind === "edit" ? lineOf(mode.entry) : emptyLine(isParts ? PARTS_SALES : ""),
  ]);
  const [date, setDate] = useState(mode.kind === "edit" ? mode.entry.date : drawer.today);
  const [afterCount, setAfterCount] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);

  // That day was counted and still waits for the manager: a forgotten row can go into it
  const countedDay = mode.kind === "edit" ? undefined : drawer.waiting.find((c) => c.date === date);
  const total = sumMoney(lines, (l) => parseMoney(l.amount));

  function change(key: number, patch: Partial<LineForm>) {
    setTouched(true);
    setError(null);
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  }

  async function close() {
    if (touched && !(await confirm({ title: "ปิดโดยไม่บันทึก?", confirmText: "ปิด", cancelText: "กลับไปกรอก", icon: "warning" }))) {
      return;
    }
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    const wrong = lines.map((l) => lineError(l, categories)).find(Boolean) ?? (date ? null : "กรุณาเลือกวันที่");
    if (wrong) {
      setError(wrong);
      return;
    }
    setSaving(true);
    try {
      if (mode.kind === "edit") {
        await apiFetch(`/cash-drawer/entries/${mode.entry.id}`, { method: "PATCH", body: JSON.stringify(toBody(lines[0]!)) });
        toastSuccess("แก้ไขแล้ว รอผู้จัดการอนุมัติ");
      } else {
        const res = await apiFetch<{ data: { doc_number: string }; warnings?: string[] }>("/cash-drawer/entries", {
          method: "POST",
          body: JSON.stringify({ date, lines: lines.map(toBody), after_count: afterCount }),
        });
        if (res.warnings?.length) alertInfo(`บันทึก ${res.data.doc_number} แล้ว`, res.warnings.join("\n"));
        else toastSuccess(`บันทึก ${res.data.doc_number} แล้ว รอผู้จัดการอนุมัติ`);
      }
      onSaved();
    } catch (err) {
      setError(errorText(err, "บันทึกไม่สำเร็จ"));
      setSaving(false);
    }
  }

  const title = mode.kind === "edit" ? `แก้ไข ${mode.entry.doc_number}` : isParts ? "ยอดขายอะไหล่ประจำวัน" : TITLES[direction];

  return (
    <FormModal open onClose={close} title={title} maxWidth={isParts || mode.kind === "edit" ? "max-w-lg" : "max-w-3xl"}>
      <form onSubmit={submit} className="space-y-4">
        <div className="max-w-[12rem]">
          <Label required htmlFor="cash-entry-date">
            วันที่
          </Label>
          <DateInput
            id="cash-entry-date"
            required
            value={date}
            max={drawer.today}
            disabled={mode.kind === "edit"}
            onChange={setDate}
            className={`${inputClass} disabled:bg-gray-100`}
          />
        </div>

        {countedDay && (
          <fieldset className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
            <legend className="sr-only">ก่อนหรือหลังนับเงิน</legend>
            <p>นับเงินของวันที่ {formatDate(date)} ไปแล้ว รายการนี้เกิดเมื่อไร</p>
            {(
              [
                [true, "หลังนับเงิน (ไปรวมกับการนับครั้งถัดไป)"],
                [false, "ก่อนนับเงิน แต่ลืมบันทึก (รวมในยอดที่นับแล้ว)"],
              ] as const
            ).map(([value, label]) => (
              <label key={label} className="flex items-center gap-2">
                <input type="radio" name="after-count" checked={afterCount === value} onChange={() => setAfterCount(value)} />
                {label}
              </label>
            ))}
          </fieldset>
        )}

        {lines.map((line, i) => (
          <div key={line.key} className={lines.length > 1 ? "space-y-3 rounded-lg border border-gray-200 p-3" : "space-y-3"}>
            {isParts ? (
              <PartsAmounts line={line} onChange={(patch) => change(line.key, patch)} />
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_1fr_9rem]">
                <div>
                  <Label required htmlFor={`cash-category-${line.key}`}>
                    ประเภท
                  </Label>
                  <Select
                    id={`cash-category-${line.key}`}
                    value={line.category}
                    onChange={(e) => change(line.key, { category: e.target.value })}
                    className={inputClass}
                  >
                    <option value="">เลือกประเภท</option>
                    {categories.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </Select>
                </div>
                <div>
                  <Label
                    required={categories.find((c) => c.key === line.category)?.needs_description}
                    htmlFor={`cash-description-${line.key}`}
                  >
                    ชื่อรายการ
                  </Label>
                  <input
                    id={`cash-description-${line.key}`}
                    maxLength={255}
                    placeholder="เช่น ข้าวกลางวัน 4 คน"
                    value={line.description}
                    onChange={(e) => change(line.key, { description: e.target.value })}
                    className={inputClass}
                  />
                </div>
                <div>
                  <Label required htmlFor={`cash-amount-${line.key}`}>
                    จำนวนเงิน
                  </Label>
                  <input
                    id={`cash-amount-${line.key}`}
                    inputMode="decimal"
                    placeholder="0.00"
                    value={line.amount}
                    onChange={(e) => change(line.key, { amount: e.target.value })}
                    className={`${inputClass} text-right tabular-nums`}
                  />
                </div>
              </div>
            )}
            <div className="flex items-end justify-between gap-3">
              <div className="w-full max-w-xs">
                <Label htmlFor={`cash-reference-${line.key}`}>{isParts ? "เลขที่ใบงาน/เอกสาร" : "เลขที่ใบเสร็จ"}</Label>
                <input
                  id={`cash-reference-${line.key}`}
                  maxLength={100}
                  placeholder="ไม่บังคับ"
                  value={line.reference}
                  onChange={(e) => change(line.key, { reference: e.target.value })}
                  className={inputClass}
                />
              </div>
              {lines.length > 1 && (
                <button
                  type="button"
                  onClick={() => setLines((prev) => prev.filter((l) => l.key !== line.key))}
                  className="shrink-0 pb-2 text-sm font-medium text-red-600 hover:text-red-700"
                  aria-label={`ลบรายการที่ ${i + 1}`}
                >
                  ลบรายการ
                </button>
              )}
            </div>
          </div>
        ))}

        {mode.kind === "new" && (
          <div className="flex items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => setLines((prev) => [...prev, emptyLine()])}
              className="text-sm font-medium text-primary-600 hover:text-primary-700"
            >
              + เพิ่มอีกรายการ
            </button>
            <p className="text-sm text-gray-700">
              รวม <span className="font-semibold tabular-nums">{formatPrice(total)}</span>
            </p>
          </div>
        )}

        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-end gap-2 border-t border-gray-100 pt-4">
          <Button onClick={close}>ยกเลิก</Button>
          <Button type="submit" tone="primary" disabled={saving}>
            {saving ? "กำลังบันทึก…" : "บันทึก"}
          </Button>
        </div>
      </form>
    </FormModal>
  );
}
