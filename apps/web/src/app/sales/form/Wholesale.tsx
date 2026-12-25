import { useState } from "react";
import type { Motorcycle } from "@csyfinproj/shared";
import { MoneyChannel, type MoneyHow } from "@/components/MoneyChannel";
import { formatPrice, sumMoney, toNum, todayLocalISO } from "@/lib/format";
import { CREDIT_DAYS, dueText, shortFrame } from "@/lib/sales";
import type { wholesaleFigures } from "./figures";
import { byModel, Field, INPUT } from "./pickers";
import { Line, Sum } from "./Totals";

export interface BikeLine {
  id: string;
  bike: Motorcycle;
  price: string;
}

const PRICE = `${INPUT} !w-28 shrink-0 text-right font-semibold tabular-nums`;

/** The motorcycles of the bill with one price for each model, or for each motorcycle when they differ. */
export function BillLines({ lines, onChange }: { lines: BikeLine[]; onChange: (lines: BikeLine[]) => void }) {
  const [apart, setApart] = useState<string[]>([]);
  const setPrice = (ids: string[], price: string) =>
    onChange(lines.map((l) => (ids.includes(l.id) ? { ...l, price } : l)));
  const input = (rows: BikeLine[], label: string) => (
    <input
      type="number"
      inputMode="decimal"
      min={0}
      step="0.01"
      aria-label={`ราคาส่ง ${label}`}
      value={rows[0]!.price}
      placeholder="ราคาส่ง"
      onChange={(e) => setPrice(rows.map((r) => r.id), e.target.value)}
      className={PRICE}
    />
  );
  const remove = (row: BikeLine) => (
    <button
      type="button"
      aria-label={`เอาคัน ${row.bike.chassisNumber} ออก`}
      onClick={() => onChange(lines.filter((l) => l.id !== row.id))}
      className="px-1 text-lg leading-none text-gray-400 hover:text-red-600"
    >
      ×
    </button>
  );

  return (
    <section className="overflow-hidden rounded-xl border border-gray-200">
      <h4 className="flex items-center justify-between gap-3 border-b border-gray-100 bg-gray-50 px-4 py-2.5 text-sm font-semibold text-gray-900">
        <span>รถในบิล {lines.length} คัน</span>
        <span className="text-xs font-normal text-gray-500">ราคาส่งต่อคัน รวม VAT</span>
      </h4>
      {lines.length === 0 && <p className="px-4 py-8 text-center text-sm text-gray-500">ติ๊กเลือกรถจากรายการรถพร้อมขาย</p>}
      {byModel(lines, (l) => l.bike).map(({ key, rows }) => {
        // Prices that already differ can't be shown in one box
        const single = !apart.includes(key) && rows.every((r) => r.price === rows[0]!.price);
        return (
          <div key={key} className="border-b border-gray-100 px-4 py-3 last:border-0">
            <div className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-gray-900">
                  {key} · {rows.length} คัน
                </p>
                {rows.length > 1 && single && (
                  <button
                    type="button"
                    onClick={() => setApart([...apart, key])}
                    className="text-xs font-medium text-primary-600 hover:underline"
                  >
                    แยกราคารายคัน
                  </button>
                )}
              </div>
              {single && input(rows, key)}
              <span className="hidden w-24 shrink-0 text-right text-sm font-semibold tabular-nums text-gray-900 sm:block">
                {formatPrice(sumMoney(rows, (r) => r.price))}
              </span>
            </div>
            <ul className="mt-1 text-xs text-gray-500">
              {rows.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-0.5">
                  <span>
                    {r.bike.color} <span className="font-mono">{shortFrame(r.bike.chassisNumber)}</span>
                  </span>
                  <span className="flex items-center gap-2">
                    {!single && input([r], r.bike.chassisNumber)}
                    {remove(r)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

export function CreditDays({
  value,
  standard,
  from = todayLocalISO(),
  onChange,
}: {
  value: string;
  /** The shop's usual credit, offered beside the common ones */
  standard: number;
  /** Day the credit starts, YYYY-MM-DD */
  from?: string;
  onChange: (days: string) => void;
}) {
  const choices = [...new Set([...CREDIT_DAYS, standard])].sort((a, b) => a - b).map(String);
  const [typing, setTyping] = useState(!choices.includes(value));
  const pill = (on: boolean) =>
    `rounded-lg border px-3 py-2 text-sm font-semibold transition-colors ${
      on ? "border-primary-500 bg-primary-50 text-primary-700" : "border-gray-300 bg-white text-gray-600 hover:border-gray-400"
    }`;
  const days = toNum(value);
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-gray-600">เครดิต</p>
      <div className="flex flex-wrap items-center gap-2">
        {choices.map((d) => (
          <button
            key={d}
            type="button"
            aria-pressed={!typing && value === d}
            onClick={() => {
              setTyping(false);
              onChange(d);
            }}
            className={pill(!typing && value === d)}
          >
            {d} วัน
          </button>
        ))}
        {typing ? (
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={365}
            autoFocus
            aria-label="จำนวนวันเครดิต"
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className={`${INPUT} !w-24 text-right`}
          />
        ) : (
          <button type="button" onClick={() => setTyping(true)} className={pill(false)}>
            กำหนดเอง
          </button>
        )}
        {value !== "" && days >= 0 && days <= 365 && (
          <span className="text-sm text-gray-600">ครบกำหนด {dueText(from, days)}</span>
        )}
      </div>
    </div>
  );
}

export function WholesaleTotals({
  figures: f,
  paidNow,
  onPaidNow,
  how,
  onHow,
}: {
  figures: ReturnType<typeof wholesaleFigures>;
  paidNow: string;
  onPaidNow: (amount: string) => void;
  how: MoneyHow;
  onHow: (how: MoneyHow) => void;
}) {
  return (
    <div className="space-y-3">
      <div>
        <Line label="รวมทั้งบิล (รวม VAT)" amount={f.total} />
        {f.uses.map(
          ({ deposit, amount }) =>
            amount > 0 && <Line key={deposit.id} label={`หักมัดจำ ${deposit.deposit_number}`} amount={amount} minus />
        )}
        {f.today > 0 && <Line label="จ่ายวันนี้" amount={f.today} minus />}
        <Sum label="ค้างชำระ" amount={f.left} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="จ่ายวันนี้ (ถ้ามี)" error={f.left < 0 ? "มากกว่ายอดของบิล" : null}>
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={paidNow}
            placeholder="0"
            onChange={(e) => onPaidNow(e.target.value)}
            className={`${INPUT} text-right font-semibold tabular-nums`}
          />
        </Field>
        {f.today > 0 && <MoneyChannel label="รับเงินวันนี้เป็น" value={how} onChange={onHow} />}
      </div>
    </div>
  );
}
