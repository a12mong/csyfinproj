import type { ReactNode } from "react";

/** What is known about one thing, a line for each: its name on the left and its value on the right. In a Card */
export function Facts({ rows }: { rows: Array<{ label: string; value: ReactNode } | false | null | undefined> }) {
  return (
    <dl className="divide-y divide-gray-100">
      {rows.map(
        (row) =>
          row && (
            <div key={row.label} className="flex items-start justify-between gap-6 px-5 py-3 text-sm">
              <dt className="shrink-0 text-gray-500">{row.label}</dt>
              <dd className="min-w-0 break-words text-right text-gray-900">{row.value}</dd>
            </div>
          )
      )}
    </dl>
  );
}
