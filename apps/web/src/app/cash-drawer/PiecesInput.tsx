"use client";

import { formatPrice, round2 } from "@/lib/format";
import { inputClass } from "../payments/ui";
import { parseMoney } from "./parts";

const PIECES = ["1000", "500", "100", "50", "20", "10", "5", "2", "1", "0.5", "0.25"] as const;
const pieceLabel = (key: string) =>
  key === "0.5" ? "50 สตางค์" : key === "0.25" ? "25 สตางค์" : `${Number(key).toLocaleString("th-TH")} บาท`;

export interface Counted {
  /** Whether notes and coins are counted one kind at a time, or only the total is typed */
  mode: "pieces" | "total";
  pieces: Record<string, string>;
  total: string;
}

export const emptyCounted: Counted = { mode: "pieces", pieces: {}, total: "" };

const pieceCount = (value: string | undefined) => (/^\d{1,5}$/.test(value ?? "") ? Number(value) : 0);

/** The amount in the form; null while nothing was entered or something is not a number. */
export function countedAmount(counted: Counted): number | null {
  if (counted.mode === "total") return counted.total.trim() === "" ? null : parseMoney(counted.total);
  const typed = Object.values(counted.pieces).filter((v) => v.trim() !== "");
  if (typed.length === 0 || typed.some((v) => !/^\d{1,5}$/.test(v))) return null;
  return round2(PIECES.reduce((sum, key) => sum + Number(key) * pieceCount(counted.pieces[key]), 0));
}

/** What the API takes: pieces per note or coin, or null when only the total was typed. */
export function countedPieces(counted: Counted): Record<string, number> | null {
  if (counted.mode === "total") return null;
  return Object.fromEntries(
    PIECES.map((key) => [key, pieceCount(counted.pieces[key])] as const).filter(([, pieces]) => pieces > 0)
  );
}

export function PiecesInput({ value, onChange }: { value: Counted; onChange: (value: Counted) => void }) {
  return (
    <div>
      <div className="mb-3 flex gap-1.5 rounded-lg bg-gray-100 p-1">
        {(
          [
            ["pieces", "นับแยกธนบัตรและเหรียญ"],
            ["total", "กรอกยอดรวม"],
          ] as const
        ).map(([mode, label]) => (
          <button
            key={mode}
            type="button"
            aria-pressed={value.mode === mode}
            onClick={() => onChange({ ...value, mode })}
            className={`flex-1 rounded-md py-1.5 text-xs font-semibold transition-colors ${
              value.mode === mode ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-900"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {value.mode === "total" ? (
        <input
          aria-label="ยอดเงินที่นับได้"
          inputMode="decimal"
          placeholder="0.00"
          value={value.total}
          onChange={(e) => onChange({ ...value, total: e.target.value })}
          className={`${inputClass} text-right text-lg tabular-nums`}
        />
      ) : (
        <div className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2">
          {PIECES.map((key) => (
            <label key={key} className="flex items-center gap-2 text-sm">
              <span className="w-20 shrink-0 text-gray-600">{pieceLabel(key)}</span>
              <input
                aria-label={`จำนวน ${pieceLabel(key)}`}
                inputMode="numeric"
                placeholder="0"
                value={value.pieces[key] ?? ""}
                onChange={(e) => onChange({ ...value, pieces: { ...value.pieces, [key]: e.target.value } })}
                className="w-16 rounded-lg border border-gray-300 px-2 py-1 text-right text-sm tabular-nums focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
              <span className="flex-1 text-right text-xs tabular-nums text-gray-500">
                {formatPrice(Number(key) * pieceCount(value.pieces[key]))}
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}
