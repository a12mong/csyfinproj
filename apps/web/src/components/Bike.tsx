import type { ReactNode } from "react";
import Link from "next/link";
import { BIKE_LABELS, bikeFacts, type BikeLike } from "@/lib/bike";

// Every screen shows a motorcycle with one of these, so that its model, colour,
// frame number and engine number always come together and in that order:
// BikeText in a card, a choice or a dialog; BikeHeads and BikeCells in a table;
// BikeList on the page of one motorcycle or sale.

const NO_ENGINE = <span className="whitespace-nowrap font-sans text-amber-700">ยังไม่มี</span>;

const nameOf = (name: string, href?: string) =>
  href ? (
    <Link href={href} className="font-medium text-primary-600 hover:underline">
      {name}
    </Link>
  ) : (
    <span className="font-medium">{name}</span>
  );

interface BikeProps {
  bike: BikeLike;
  /** Where the name of the model leads */
  href?: string;
  /** Also said of it, after the four, e.g. its year */
  note?: ReactNode;
  /** No longer on the bill: crossed out */
  gone?: boolean;
}

/** All four in two lines, which break between them where there is less room. */
export function BikeText({ bike, href, note, gone, className = "" }: BikeProps & { className?: string }) {
  const { name, version, color, frame, engine } = bikeFacts(bike);
  return (
    <span
      className={`block min-w-0 whitespace-normal text-left text-sm font-normal ${
        gone ? "text-gray-400 line-through" : "text-gray-900"
      } ${className}`}
    >
      {nameOf(name, href)}
      {version && <span className="whitespace-nowrap font-mono text-xs"> {version}</span>}{" "}
      <span className="whitespace-nowrap">สี {color}</span>
      <span className={`flex flex-wrap gap-x-3 text-xs ${gone ? "" : "text-gray-600"}`}>
        <span className="whitespace-nowrap">
          ตัวถัง <span className="font-mono">{frame}</span>
        </span>
        <span className="whitespace-nowrap">
          เครื่อง <span className="font-mono">{engine ?? NO_ENGINE}</span>
        </span>
        {note}
      </span>
    </span>
  );
}

/** A line for each of the four, with its label. */
export function BikeList({ bike, year }: { bike: BikeLike; year?: number }) {
  const { name, version, color, frame, engine } = bikeFacts(bike);
  const values = [
    <>
      {[name, year].filter(Boolean).join(" ")}
      {version && <span className="block font-mono text-xs font-normal text-gray-500">{version}</span>}
    </>,
    color,
    <span key="frame" className="font-mono">{frame}</span>,
    <span key="engine" className="font-mono">{engine ?? NO_ENGINE}</span>,
  ];
  return (
    <dl className="space-y-1.5 text-sm">
      {BIKE_LABELS.map((label, i) => (
        <div key={label} className="flex items-baseline justify-between gap-4">
          <dt className="shrink-0 text-gray-500">{label}</dt>
          <dd className="text-right font-medium text-gray-900">{values[i]}</dd>
        </div>
      ))}
    </dl>
  );
}

// Four columns need a wide screen. On a narrower one they are one column with all of it.
const WIDE = "hidden xl:table-cell";
const NARROW = "xl:hidden";

interface CellsProps {
  /** Padding and size of the table's other cells */
  className: string;
  /** Leaves out the column of narrow screens, where another cell of the row holds a BikeText */
  wideOnly?: boolean;
}

/** The heads above BikeCells */
export function BikeHeads({ className, wideOnly }: CellsProps) {
  return (
    <>
      {!wideOnly && <th className={`${className} ${NARROW}`}>รถ</th>}
      {BIKE_LABELS.map((label) => (
        <th key={label} className={`${className} ${WIDE}`}>
          {label}
        </th>
      ))}
    </>
  );
}

/** The motorcycle in a row of a table, a column for each of the four. Null: the row has none. */
export function BikeCells({
  bike,
  className,
  wideOnly,
  ...more
}: CellsProps & Omit<BikeProps, "bike"> & { bike: BikeLike | null | undefined }) {
  if (!bike) {
    return (
      <>
        {!wideOnly && <td className={`${className} ${NARROW}`}>—</td>}
        {BIKE_LABELS.map((label) => (
          <td key={label} className={`${className} ${WIDE}`}>
            —
          </td>
        ))}
      </>
    );
  }
  const { href, note, gone } = more;
  const { name, version, color, frame, engine } = bikeFacts(bike);
  const cell = `${className} ${WIDE} ${gone ? "text-gray-400 line-through" : "text-gray-900"}`;
  return (
    <>
      {!wideOnly && (
        <td className={`${className} ${NARROW}`}>
          <BikeText bike={bike} {...more} className="min-w-[11rem]" />
        </td>
      )}
      <td className={cell}>
        <span className="block min-w-[8rem] whitespace-normal">{nameOf(name, href)}</span>
        {(version || note) && (
          <span className={`flex gap-x-2 text-xs ${gone ? "" : "text-gray-500"}`}>
            {version && <span className="font-mono">{version}</span>}
            {note}
          </span>
        )}
      </td>
      <td className={cell}>{color}</td>
      <td className={`${cell} font-mono text-xs`}>{frame}</td>
      <td className={`${cell} font-mono text-xs`}>{engine ?? NO_ENGINE}</td>
    </>
  );
}
