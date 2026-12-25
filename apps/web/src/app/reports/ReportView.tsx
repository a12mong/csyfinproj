import type { Report, ReportColumn, ReportRow, ReportSheet } from "./types";

const ALIGN = { left: "text-left", right: "text-right", center: "text-center" } as const;
const alignOf = (column: ReportColumn) => ALIGN[column.align ?? "left"];
const HEAD = "px-3 py-2 text-xs font-semibold text-gray-600";
const CELL = "px-3 py-1.5 text-gray-800";

function TableHead({ columns }: { columns: ReportColumn[] }) {
  if (!columns.some((c) => c.group)) {
    return (
      <tr>
        {columns.map((c, i) => (
          <th key={i} className={`${HEAD} ${alignOf(c)}`}>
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
              <th key={i} rowSpan={2} className={`${HEAD} ${alignOf(c)}`}>
                {c.label}
              </th>
            );
          }
          // The first of the group carries its heading over all of them
          if (columns[i - 1]?.group === c.group) return null;
          const rest = columns.slice(i).findIndex((other) => other.group !== c.group);
          return (
            <th key={i} colSpan={rest < 0 ? columns.length - i : rest} className={`${HEAD} text-center`}>
              {c.group}
            </th>
          );
        })}
      </tr>
      <tr>
        {columns.map((c, i) =>
          c.group ? (
            <th key={i} className={`${HEAD} ${alignOf(c)}`}>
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
      <tr className="bg-gray-50">
        <td colSpan={columns.length} className="px-3 py-2 font-semibold text-gray-900">
          {row.text}
        </td>
      </tr>
    );
  }
  const labelled = row.kind === "total" ? columns.length - row.cells.length : 0;
  const isTotal = row.kind === "total";
  return (
    <tr className={isTotal ? "font-semibold border-t border-gray-300" : "hover:bg-gray-50"}>
      {isTotal && (
        <td colSpan={labelled} className={CELL}>
          {row.label}
        </td>
      )}
      {row.cells.map((text, i) => (
        <td key={i} className={`${CELL} ${alignOf(columns[labelled + i]!)}`}>
          {text}
        </td>
      ))}
    </tr>
  );
}

function SheetView({ sheet }: { sheet: ReportSheet }) {
  const { columns, rows, summary = [], footnotes = [] } = sheet;
  return (
    <section className="bg-white rounded-xl border border-gray-200 shadow-sm">
      <header className="px-5 py-4 border-b border-gray-200">
        <h3 className="text-sm font-semibold text-gray-900">{sheet.title}</h3>
        <p className="text-xs text-gray-500 mt-0.5">{sheet.period}</p>
        {sheet.heading?.map((line) => (
          <p key={line} className="text-xs text-gray-500">
            {line}
          </p>
        ))}
      </header>
      {rows.length === 0 ? (
        <p className="px-5 py-8 text-sm text-gray-500 text-center">{sheet.empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="min-w-full text-sm">
            <thead className="border-b border-gray-200">
              <TableHead columns={columns} />
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((row, i) => (
                <TableRow key={i} row={row} columns={columns} />
              ))}
            </tbody>
          </table>
        </div>
      )}
      {(summary.length > 0 || footnotes.length > 0) && (
        <footer className="px-5 py-4 border-t border-gray-200 space-y-3">
          {summary.length > 0 && (
            <dl className="grid grid-cols-[auto_auto] gap-x-6 gap-y-1 w-fit text-sm">
              {summary.map(({ label, value }) => (
                <div key={label} className="contents">
                  <dt className="text-gray-600">{label}</dt>
                  <dd className="font-semibold text-gray-900 text-right">{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {footnotes.map((note) => (
            <p key={note} className="text-xs text-gray-500">
              {note}
            </p>
          ))}
        </footer>
      )}
    </section>
  );
}

/** A report as it prints, plus what to check before relying on it. */
export default function ReportView({ report }: { report: Report }) {
  return (
    <div className="space-y-4">
      {report.checks.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900">
          <p className="font-semibold">ตรวจก่อนใช้ (ไม่พิมพ์ลงกระดาษ)</p>
          <ul className="mt-1.5 list-disc pl-5 space-y-1">
            {report.checks.map((check) => (
              <li key={check}>{check}</li>
            ))}
          </ul>
        </div>
      )}
      {report.sheets.map((sheet) => (
        <SheetView key={sheet.title} sheet={sheet} />
      ))}
    </div>
  );
}
