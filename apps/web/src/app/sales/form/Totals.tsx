import type { ReactNode } from "react";
import { formatPrice } from "@/lib/format";

/** One line of a sum; what comes off is shown in green with a minus. Words stand where there is no amount yet */
export function Line({ label, amount, minus = false }: { label: ReactNode; amount: number | string; minus?: boolean }) {
  return (
    <div className="flex justify-between gap-4 py-1 text-sm text-gray-600">
      <span className="min-w-0">{label}</span>
      <span className={`shrink-0 font-medium tabular-nums ${minus ? "text-green-700" : "text-gray-900"}`}>
        {minus && "- "}
        {typeof amount === "string" ? amount : formatPrice(amount)}
      </span>
    </div>
  );
}

export function Sum({ label, amount, strong = true }: { label: string; amount: number; strong?: boolean }) {
  return (
    <div className="mt-1 flex items-baseline justify-between gap-4 border-t border-gray-200 pt-2">
      <span className="text-sm font-semibold text-gray-900">{label}</span>
      <span className={`text-xl font-bold tabular-nums ${strong ? "text-primary-600" : "text-gray-900"}`}>{formatPrice(amount)}</span>
    </div>
  );
}

export const Box = ({ tone = "plain", children }: { tone?: "plain" | "blue"; children: ReactNode }) => (
  <div className={`rounded-xl border px-4 py-3 ${tone === "blue" ? "border-primary-100 bg-primary-50" : "border-gray-200 bg-gray-50"}`}>
    {children}
  </div>
);
