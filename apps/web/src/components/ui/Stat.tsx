import type { ReactNode } from "react";

const TONES = {
  gray: "text-gray-900",
  blue: "text-primary-700",
  green: "text-green-600",
  amber: "text-amber-600",
  red: "text-red-600",
} as const;

/** One figure with its name, and lines about it below. The colours mean the same as those of a Badge */
export function Stat({
  label,
  value,
  note,
  tone = "gray",
  dense,
  bare,
}: {
  label: ReactNode;
  value: ReactNode;
  /** More than one gives each its own line */
  note?: ReactNode | ReactNode[];
  tone?: keyof typeof TONES;
  /** Less air, for many in a row or in a form */
  dense?: boolean;
  /** Without a box, for several inside one card */
  bare?: boolean;
}) {
  const lines = (Array.isArray(note) ? note : [note]).filter(Boolean);
  const box = bare ? "" : `rounded-xl border border-gray-200 bg-white shadow-sm ${dense ? "px-3 py-2.5" : "p-4"}`;
  return (
    <div className={`min-w-0 ${box}`.trimEnd()}>
      <p className="text-xs font-medium text-gray-500">{label}</p>
      <p className={`mt-0.5 break-words font-bold tabular-nums ${dense ? "text-lg" : "text-xl"} ${TONES[tone]}`}>{value}</p>
      {lines.map((line, i) => (
        <p key={i} className="mt-0.5 text-xs text-gray-500">
          {line}
        </p>
      ))}
    </div>
  );
}
