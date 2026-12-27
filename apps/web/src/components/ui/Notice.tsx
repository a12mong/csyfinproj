import type { HTMLAttributes } from "react";

const TONES = {
  error: "border-red-200 bg-red-50 text-red-700",
  warning: "border-amber-200 bg-amber-50 text-amber-800",
  success: "border-green-200 bg-green-50 text-green-800",
  info: "border-blue-200 bg-blue-50 text-blue-800",
  /** Neither good nor bad yet */
  plain: "border-gray-200 bg-gray-50 text-gray-900",
} as const;

/** A coloured box with something to know. An error is also read out by screen readers */
export function Notice({ tone, className = "", ...props }: HTMLAttributes<HTMLDivElement> & { tone: keyof typeof TONES }) {
  return (
    <div
      role={tone === "error" ? "alert" : undefined}
      {...props}
      className={`rounded-lg border px-4 py-3 text-sm ${TONES[tone]} ${className}`.trimEnd()}
    />
  );
}
