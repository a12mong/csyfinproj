import { Fragment, type ReactNode } from "react";
import { BIKE_LABELS, bikeFacts, type BikeLike } from "@/lib/bike";

/** What tells one bike from another. The shop always wants to see all of it together, in this order. */
interface Facts {
  /** SKU: the "Version" column of the supplier's invoice */
  model_version?: string | null;
  model?: string | null;
  color?: string | null;
  chassis_number: string;
  engine_number?: string | null;
}

const modelOf = (bike: Omit<Facts, "chassis_number">) =>
  [bike.model_version, bike.model].filter(Boolean).join(" ") || "ยังไม่ทราบรุ่น";
const colorOf = (bike: Omit<Facts, "chassis_number">) => bike.color || "ไม่ระบุสี";

/** SKU, model and colour as text */
export const describe = (bike: Omit<Facts, "chassis_number">) => `${modelOf(bike)} · ${colorOf(bike)}`;

/** SKU, model and colour in one line. A long model name is cut, never the colour. */
export function ModelColor({ bike }: { bike: Omit<Facts, "chassis_number"> }) {
  return (
    <span className="flex min-w-0 text-sm font-medium text-gray-900" title={describe(bike)}>
      <span className="truncate">{modelOf(bike)}</span>
      <span className="shrink-0 whitespace-pre"> · {colorOf(bike)}</span>
    </span>
  );
}

/** A number with its last six digits, by which staff tell bikes apart, made to stand out */
export function Frame({ number }: { number: string }) {
  return (
    <span className="whitespace-nowrap font-mono text-xs text-gray-500">
      {number.slice(0, -6)}
      <span className="text-base font-bold text-gray-900">{number.slice(-6)}</span>
    </span>
  );
}

export function Engine({ number }: { number: string | null | undefined }) {
  return (
    <span className="whitespace-nowrap text-xs text-gray-500">
      เครื่อง {number ? <span className="font-mono text-gray-900">{number}</span> : "ยังไม่มีเลข"}
    </span>
  );
}

/** Model, colour, frame number and engine number of a bike. `frame` and `engine` replace the numbers, e.g. by a field. */
export default function BikeFacts({ bike, frame, engine }: { bike: Facts; frame?: ReactNode; engine?: ReactNode }) {
  return (
    <span className="block min-w-0">
      <ModelColor bike={bike} />
      <span className="flex flex-wrap items-baseline gap-x-4">
        {frame ?? (
          <span className="whitespace-nowrap text-xs text-gray-500">
            ตัวถัง <Frame number={bike.chassis_number} />
          </span>
        )}
        {engine ?? <Engine number={bike.engine_number} />}
      </span>
    </span>
  );
}

/** The four with their labels, each always in the same place, for a bike that has a card or a page of its own */
export function BikeFields({ bike }: { bike: BikeLike }) {
  const { name, version, color, frame, engine } = bikeFacts(bike);
  const missing = "text-amber-700";
  const model = "name" in bike ? bike.name : bike.model;
  const values = [
    <span key="model" className={`break-words font-semibold ${model ? "" : missing}`}>
      {name}
      {version && <span className="font-mono text-xs font-normal text-gray-500"> {version}</span>}
    </span>,
    <span key="color" className={`break-words font-semibold ${bike.color ? "" : missing}`}>
      {color}
    </span>,
    <Frame key="frame" number={frame} />,
    engine ? <Frame key="engine" number={engine} /> : <span className={missing}>ยังไม่มี</span>,
  ];
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-2 gap-y-1 text-sm text-gray-900">
      {BIKE_LABELS.map((label, i) => (
        <Fragment key={label}>
          <dt className="text-xs text-gray-500">{label}</dt>
          <dd className="min-w-0">{values[i]}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
