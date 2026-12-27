import type { ReportColumn, ReportRow, ReportSheet } from "./types";

const ALIGN = { left: "text-left", right: "text-right", center: "text-center" } as const;
/** Side padding: narrower where there are many columns */
const paddingOf = (columns: ReportColumn[]) => (columns.length > 10 ? "px-1.5" : "px-2");
/** Padding, alignment, and a line where one group of columns meets the next, as between income and expense */
const styleOf = (columns: ReportColumn[], i: number, align = columns[i]!.align ?? "left") => {
  const [before, group] = [columns[i - 1]?.group, columns[i]!.group];
  return `${paddingOf(columns)} ${ALIGN[align]} ${before && group && before !== group ? "border-l border-gray-200 pl-4" : ""}`;
};
const HEAD = "py-2 first:pl-4 last:pr-4 font-medium text-gray-500 align-bottom whitespace-normal";
const CELL = "py-1.5 first:pl-4 last:pr-4 text-gray-700";
/** Cells keep to one line (globals.css); only longer names may wrap */
const wrapOf = (text: string) =>
  text.includes("\n")
    ? `whitespace-pre-line tabular-nums ${text.length > 24 ? "min-w-[8.5rem]" : ""}`
    : text.length > 20 && /[ก-๙]| .* /.test(text)
      ? "min-w-[8.5rem] whitespace-normal"
      : "tabular-nums";

function TableHead({ columns }: { columns: ReportColumn[] }) {
  if (!columns.some((c) => c.group)) {
    return (
      <tr>
        {columns.map((c, i) => (
          <th key={i} className={`${HEAD} ${styleOf(columns, i)}`}>
            {c.label}
          </th>
        ))}
      </tr>
    );
  }
  return (
    <>
      <tr>
        {columns.map((c, i) => {
          if (!c.group) {
            return (
              <th key={i} rowSpan={2} className={`${HEAD} ${styleOf(columns, i)}`}>
                {c.label}
              </th>
            );
          }
          // The first of the group carries its heading over all of them
          if (columns[i - 1]?.group === c.group) return null;
          const rest = columns.slice(i).findIndex((other) => other.group !== c.group);
          return (
            <th
              key={i}
              colSpan={rest < 0 ? columns.length - i : rest}
              className={`${HEAD} ${styleOf(columns, i, "center")} text-gray-700`}
            >
              {c.group}
            </th>
          );
        })}
      </tr>
      <tr>
        {columns.map((c, i) =>
          c.group ? (
            <th key={i} className={`${HEAD} ${styleOf(columns, i)}`}>
              {c.label}
            </th>
          ) : null
        )}
      </tr>
    </>
  );
}

function TableRow({ row, columns }: { row: ReportRow; columns: ReportColumn[] }) {
  if (row.kind === "group") {
    return (
      <tr className="bg-gray-50/70">
        <td colSpan={columns.length} className="pl-4 pr-2 py-1.5 font-semibold text-gray-900">
          {row.text}
        </td>
      </tr>
    );
  }
  const labelled = row.kind === "total" ? columns.length - row.cells.length : 0;
  const isTotal = row.kind === "total";
  return (
    <tr className={isTotal ? "font-semibold bg-gray-50/70" : "hover:bg-gray-50"}>
      {isTotal && (
        <td colSpan={labelled} className={`${CELL} ${paddingOf(columns)}`}>
          {row.label}
        </td>
      )}
      {row.cells.map((text, i) => (
        <td key={i} className={`${CELL} ${styleOf(columns, labelled + i)} ${wrapOf(text)}`}>
          {text}
        </td>
      ))}
    </tr>
  );
}

/** One sheet of a report, as it prints: the days and main figures on top, then the table. */
export default function ReportView({ sheet }: { sheet: ReportSheet }) {
  const { columns, rows, period, heading = [], summary = [], footnotes = [] } = sheet;
  // A sheet with many columns fits a laptop only in the smaller size
  const size = columns.length > 8 ? "text-xs" : "text-sm";
  return (
    <section className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      <header className="flex flex-wrap items-baseline gap-x-6 gap-y-1 px-4 py-2.5 border-b border-gray-100 text-sm">
        <h2 className="font-semibold text-gray-900">{period}</h2>
        {summary.map(({ label, value }) => (
          <p key={label} className="text-gray-500">
            {label} <span className="font-semibold text-gray-900 tabular-nums">{value}</span>
          </p>
        ))}
        {heading.length > 0 && <p className="text-xs text-gray-500">{heading.join(" · ")}</p>}
      </header>
      {rows.length === 0 ? (
        <p className="px-4 py-10 text-sm text-gray-400 text-center">{sheet.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className={`w-full ${size}`}>
            <thead className="border-b border-gray-100 bg-gray-50">
              <TableHead columns={columns} />
            </thead>
            <tbody className="divide-y divide-gray-50">
              {rows.map((row, i) => (
                <TableRow key={i} row={row} columns={columns} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {footnotes.length > 0 && (
        <footer className="px-4 py-2 border-t border-gray-100 text-xs text-gray-500">
          {footnotes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </footer>
      )}
    </section>
  );
}
