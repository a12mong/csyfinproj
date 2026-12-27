import type { ReactNode } from "react";

const TONES = {
  gray: "bg-gray-100 text-gray-600",
  blue: "bg-blue-50 text-blue-700",
  green: "bg-green-50 text-green-700",
  amber: "bg-amber-50 text-amber-700",
  red: "bg-red-50 text-red-700",
  sky: "bg-sky-50 text-sky-700",
  orange: "bg-orange-50 text-orange-700",
  purple: "bg-purple-50 text-purple-700",
  indigo: "bg-indigo-50 text-indigo-700",
} as const;

/**
 * gray = over or not started, blue = running, green = done, amber = waits for
 * somebody, red = refused or late. The others only tell kinds of things apart.
 */
export type Tone = keyof typeof TONES;

/** A status or a kind, in one or two words */
export function Badge({ tone = "gray", className = "", children }: { tone?: Tone; className?: string; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]} ${className}`.trimEnd()}>
      {children}
    </span>
  );
}
