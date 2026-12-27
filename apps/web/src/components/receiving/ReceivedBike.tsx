import type { ReactNode } from "react";
import type { BikeApi } from "@/lib/bikeReceiving";
import { BikeFields } from "./BikeFacts";

const MARK_STYLES = {
  look: "bg-amber-100 text-amber-900",
  bad: "bg-red-100 text-red-800",
  good: "bg-green-100 text-green-800",
  plain: "bg-gray-100 text-gray-700",
} as const;

export interface Mark {
  text: string;
  tone: keyof typeof MARK_STYLES;
}

/** One motorcycle of a receiving note: what is particular about it, its four facts and the picture of its label. */
export default function ReceivedBike({
  bike,
  marks,
  photo,
  tone = "plain",
  children,
}: {
  bike: BikeApi;
  marks: Mark[];
  photo?: ReactNode;
  tone?: "plain" | "look" | "bad";
  /** What can be done about it */
  children?: ReactNode;
}) {
  const border = { plain: "border-gray-200", look: "border-amber-400", bad: "border-red-300" }[tone];
  return (
    <li className={`flex flex-col rounded-xl border bg-white p-3 ${border}`}>
      {marks.length > 0 && (
        <p className="mb-2 flex flex-wrap gap-1.5">
          {marks.map((mark) => (
            <span key={mark.text} className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${MARK_STYLES[mark.tone]}`}>
              {mark.text}
            </span>
          ))}
        </p>
      )}
      <div className="flex gap-3">
        <div className="min-w-0 flex-1">
          <BikeFields bike={bike} />
        </div>
        {photo}
      </div>
      {bike.condition_note && (
        <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">ตำหนิ: {bike.condition_note}</p>
      )}
      {children}
    </li>
  );
}
