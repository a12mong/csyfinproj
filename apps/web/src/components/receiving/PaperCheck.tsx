"use client";

import { FormEvent, useEffect, useState } from "react";
import { Button, Input } from "@/components/ui";
import { API_BASE_URL } from "@/lib/api";
import { FRAME_LENGTH } from "@/lib/bike-code";
import { doubtsOf, type BikeApi, type BikeNoteApi, type BoxApi, type Doubt, type PrintedApi } from "@/lib/bikeReceiving";
import { describe } from "./BikeFacts";

/**
 * What staff look at after a photo of the delivery note was read: only the cells
 * that were not read clearly, each beside the very piece of paper it is on.
 */

type Save = (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;

/** A box for a code: capitals, but not its hint */
const CODE = "font-mono uppercase placeholder:font-sans placeholder:normal-case";

/** A cell of the paper, cut out of the photo */
export function PaperCell({ noteId, printed, cell }: { noteId: string; printed: PrintedApi | null; cell: keyof PrintedApi["place"] }) {
  const box = printed?.place[cell];
  if (!printed || !box) return null;
  return <PaperPiece url={`${API_BASE_URL}/bike-receivings/${noteId}/files/${printed.file}`} ratio={printed.ratio} box={box} />;
}

function PaperPiece({ url, ratio, box }: { url: string; ratio: number; box: BoxApi }) {
  const percent = (n: number) => `${n * 100}%`;
  return (
    <span
      className="relative block w-full max-w-md overflow-hidden rounded-lg border border-gray-200 bg-gray-100"
      style={{ aspectRatio: (box.width / box.height) * ratio }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={url}
        alt="ส่วนนี้ของใบส่งของ"
        className="absolute max-w-none"
        style={{
          width: percent(1 / box.width),
          height: percent(1 / box.height),
          left: percent(-box.left / box.width),
          top: percent(-box.top / box.height),
        }}
      />
    </span>
  );
}

/** Says that a typed frame number has a character too few or too many. It may be right all the same. */
export function FrameLength({ number }: { number: string }) {
  const { length } = number.replace(/[^A-Za-z0-9]/g, "");
  if (length === FRAME_LENGTH) return null;
  return (
    <p className="text-sm text-amber-700">
      มี {length} ตัว ปกติหมายเลขตัวถังมี {FRAME_LENGTH} ตัว
    </p>
  );
}

/** One cell: the piece of paper, what was read, and a button that says it is right */
export function DoubtField({ bike, doubt, noteId, busy, save }: { bike: BikeApi; doubt: Doubt; noteId: string; busy: boolean; save: Save }) {
  const [text, setText] = useState(doubt.value);
  useEffect(() => setText(doubt.value), [doubt.value]);
  const typed = text.trim();
  const isCode = doubt.cell !== "color";
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (typed && !(await save(bike, doubt.changes(isCode ? typed.toUpperCase() : typed)))) setText(doubt.value);
  }
  return (
    <form onSubmit={submit} className="space-y-1.5">
      <p className="text-sm font-semibold text-gray-900">{doubt.label}</p>
      <PaperCell noteId={noteId} printed={bike.printed} cell={doubt.cell} />
      <div className="flex max-w-md gap-2">
        <Input
          type="text"
          aria-label={`${doubt.label} คัน ${bike.chassis_number.slice(-6)}`}
          placeholder="อ่านไม่ได้ พิมพ์ตามใบ"
          autoCapitalize={isCode ? "characters" : "off"}
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          marked={!typed}
          className={isCode ? CODE : ""}
        />
        <Button type="submit" variant="successPlain" disabled={busy || !typed} className="shrink-0">
          {typed && typed === doubt.value ? "ตรงกัน" : "บันทึก"}
        </Button>
      </div>
      {doubt.cell === "chassis_number" && typed && <FrameLength number={typed} />}
    </form>
  );
}

/** How many bikes are asked about at once: answering one often settles others */
const AT_ONCE = 3;

/** The cells to look at, bike by bike. `bikes` are those to ask about. */
export function PaperDoubts({ note, bikes, busy, save }: { note: BikeNoteApi; bikes: BikeApi[]; busy: boolean; save: Save }) {
  const [all, setAll] = useState(false);
  const asked = bikes.map((bike) => ({ bike, doubts: doubtsOf(bike) })).filter(({ doubts }) => doubts.length > 0);
  const shown = all ? asked : asked.slice(0, AT_ONCE);
  /** With a line of the paper left out, the place on the list is not the row on the paper */
  const whole = note.elsewhere.length === 0 && note.unread.length === 0;
  const rest = asked.slice(shown.length).reduce((sum, { doubts }) => sum + doubts.length, 0);
  return (
    <>
      <ul className="grid gap-3 md:grid-cols-2">
        {shown.map(({ bike, doubts }) => (
          <li key={bike.id} className="space-y-3 rounded-xl border border-amber-400 bg-white p-3">
            <p className="text-xs text-gray-600">
              {whole && `แถวที่ ${note.bikes.filter((b) => b.on_document).indexOf(bike) + 1} · `}
              {describe(bike)}
              {!doubts.some((d) => d.cell === "chassis_number") && ` · ตัวถัง …${bike.chassis_number.slice(-6)}`}
            </p>
            {doubts.map((doubt) => (
              <DoubtField key={doubt.cell} bike={bike} doubt={doubt} noteId={note.id} busy={busy} save={save} />
            ))}
          </li>
        ))}
      </ul>
      {rest > 0 && (
        <Button variant="link" size="md" onClick={() => setAll(true)}>
          ดูอีก {rest} ช่อง
        </Button>
      )}
    </>
  );
}

/** A line of the paper without a frame number that could be read: staff type it. */
export function UnreadLine({ noteId, printed, busy, add }: { noteId: string; printed: PrintedApi; busy: boolean; add: (chassis: string) => Promise<unknown> }) {
  const [text, setText] = useState("");
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) void add(text.trim());
      }}
      className="space-y-1.5 rounded-xl border border-amber-400 bg-white p-3"
    >
      <p className="text-sm font-semibold text-gray-900">แถวนี้อ่านเลขตัวถังไม่ได้</p>
      <PaperCell noteId={noteId} printed={printed} cell="chassis_number" />
      <PaperCell noteId={noteId} printed={printed} cell="engine_number" />
      <div className="flex max-w-md gap-2">
        <Input
          type="text"
          aria-label="เลขตัวถังของแถวที่อ่านไม่ได้"
          placeholder="พิมพ์เลขตัวถังตามใบ"
          autoCapitalize="characters"
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={CODE}
        />
        <Button type="submit" variant="successPlain" disabled={busy || !text.trim()} className="shrink-0">
          เพิ่มรถ
        </Button>
      </div>
      {text.trim() && <FrameLength number={text} />}
    </form>
  );
}
