import type { ReactNode } from "react";
import { Badge } from "@/components/ui";
import type { BikeApi } from "@/lib/bikeReceiving";
import { BikeFields } from "./BikeFacts";

const MARK_TONES = { look: "amber", bad: "red", good: "green", plain: "gray" } as const;

export interface Mark {
  text: string;
  tone: keyof typeof MARK_TONES;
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
            <Badge key={mark.text} tone={MARK_TONES[mark.tone]}>
              {mark.text}
            </Badge>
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
