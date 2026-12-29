import type { Tone } from "@/components/ui";
import { postForm } from "@/lib/api";
import { productCode, splitCode, type BikeCardApi } from "@/lib/bikeCards";

// ─── API shapes (snake_case from backend) ─────────────────────────────────────

export type BikeNoteStage = "receiving" | "submitted" | "approved" | "cancelled";
type Person = { id: string; name: string } | null;

export interface FileApi {
  id: string;
  mime_type: string;
}

/** A part of a picture, in parts of its width and height */
export interface BoxApi {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where a bike stands on the paper: the cells of its line, on a picture of the table */
export interface PrintedApi {
  file: string;
  /** Width of the picture in heights */
  ratio: number;
  place: Partial<Record<"chassis_number" | "engine_number" | "product_code" | "color", BoxApi>>;
}

export interface BikeApi {
  id: string;
  chassis_number: string;
  engine_number: string | null;
  /** The one in stock, or before that, the one its frame number belongs to */
  brand: string;
  model: string | null;
  /** SKU: the "Version" column of the supplier's invoice */
  model_version: string | null;
  model_code: string | null;
  color: string | null;
  /** The item card of its SKU, which says brand and model. Not told once the bike is in stock */
  card: BikeCardApi | null;
  /** Without a card: the one whose SKU is nearly the same. The photo may have been read wrongly */
  near_card: BikeCardApi | null;
  year: number | null;
  /** False: it came with the truck but is not on the delivery note */
  on_document: boolean;
  /** Fields read from a photo that nobody has confirmed */
  unsure: string[];
  /** Those of them that were not read clearly. What was read clearly needs no look */
  doubtful: string[];
  printed: PrintedApi | null;
  condition_note: string | null;
  /** Pictures of the bike or its label, sent by /bike-receivings/:id/files/:file */
  label_photos: FileApi[];
  /** On the paper, but staff said that it was not on the truck */
  missing: boolean;
  /** Before the note is submitted: when it was compared with the bike. After: that it came in, compared or not */
  received_at: string | null;
  received_by: Person;
  /** How it was compared with the bike itself. `document`: not at all, it was taken over from the delivery note */
  scan_method: "camera" | "scanner" | "manual" | "document" | null;
  motorcycle_id: string | null;
  motorcycle_status: "in_stock" | "reserved" | "sold" | null;
  invoice: { id: string; invoice_number: string; status: "draft" | "confirmed" } | null;
  /** Scanned, but not on the paper: the row of the paper that is probably this bike, read wrongly from the photo */
  looks_like: string | null;
}

export interface BikeNoteApi {
  id: string;
  note_number: string;
  supplier_name: string;
  supplier_doc_number: string | null;
  received_date: string;
  notes: string | null;
  stage: BikeNoteStage;
  /** Number of bikes the paper says are on the truck */
  expected_count: number | null;
  return_reason: string | null;
  /**
   * Against the paper. A bike and the row it looks like count as one. Before the note is submitted,
   * `received` are the bikes that will be: all on the paper but the missing ones. `compared`: with the bike itself.
   */
  counts: { received: number; compared: number; on_paper: number; missing: number; extra: number };
  received_by: Person;
  submitted_at: string | null;
  submitted_by: Person;
  approved_at: string | null;
  approved_by: Person;
  updated_at: string;
  files: FileApi[];
  /** The delivery note has to be photographed before this can be submitted */
  needs_photo: boolean;
  /** Lines of the paper that could not be read, while bikes are missing on the list */
  unread: PrintedApi[];
  /** Bikes on the paper that are not on the list, since the shop had them already when it was read */
  elsewhere: ElsewhereApi[];
  bikes: BikeApi[];
}

export type ElsewhereApi = Pick<BikeApi, "brand" | "model" | "model_version" | "color" | "chassis_number" | "engine_number"> & {
  /** Where the bike is, in words. Null when it is nowhere any more and can be added to this note */
  where: string | null;
  /** The open note it is on */
  note: { id: string; note_number: string } | null;
};

export type ScanOutcome =
  | { result: "received" | "added" | "already"; bike_id: string }
  | ({ result: "choose" } & ScanQuestion);

/** The label doesn't settle which bike it is: staff say so, with the same scan and `bike_id` or `chassis_number` */
export interface ScanQuestion {
  /** The number on the label, and whose it is */
  field: "chassis_number" | "engine_number";
  number: string;
  /** Whether the bikes in `likely` have this very number */
  exact: boolean;
  likely: string[];
  /** What its frame number probably is */
  chassis_number: string | null;
}

export interface DocumentReadApi {
  added: number;
  skipped: Array<{ chassis_number: string; reason: string }>;
  problem: string | null;
  supplier_doc_number: string | null;
  /** The supplier printed on the paper, when it could be read */
  supplier_name: string | null;
}

export const STAGE_LABELS: Record<BikeNoteStage, string> = {
  receiving: "กำลังรับ",
  submitted: "รออนุมัติ",
  approved: "เข้าสต็อกแล้ว",
  cancelled: "ยกเลิก",
};

export const STAGE_TONES: Record<BikeNoteStage, Tone> = {
  receiving: "blue",
  submitted: "amber",
  approved: "green",
  cancelled: "red",
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** POST a file in the field "file". */
export async function uploadFile<T>(path: string, file: Blob): Promise<T> {
  const form = new FormData();
  form.append("file", file, file instanceof File ? file.name : "photo.jpg");
  return (await postForm<{ data: T }>(path, form)).data;
}

export const DOCUMENT_TYPES = "image/jpeg,image/png,application/pdf";

/** How many of the bikes the paper says belong on this note: some may be somewhere else already */
export const expectedHere = (note: BikeNoteApi) =>
  note.expected_count && Math.max(0, note.expected_count - note.elsewhere.filter((b) => b.where).length);

/** Its frame number was read from a photo, and neither a barcode nor a person has confirmed it */
export const frameUnsure = (bike: BikeApi) => bike.unsure.includes("chassis_number");

/** Whether someone held its numbers against the bike itself: by a scan, or by eye */
export const compared = (bike: BikeApi) => !!bike.received_at && bike.scan_method !== "document";

/** Something to look at on the paper: a cell, or for a product code the two fields that are in it */
export interface Doubt {
  cell: keyof PrintedApi["place"];
  label: string;
  value: string;
  /** What to save when this text is right */
  changes: (text: string) => Record<string, string | null>;
}

/** The cells of a bike that were not read clearly, and nobody has looked at. */
export function doubtsOf(bike: BikeApi): Doubt[] {
  const one = (cell: "chassis_number" | "engine_number" | "color", label: string): Doubt[] =>
    bike.doubtful.includes(cell) ? [{ cell, label, value: bike[cell] ?? "", changes: (text) => ({ [cell]: text || null }) }] : [];
  const code = bike.doubtful.includes("model_version") || bike.doubtful.includes("model_code");
  return [
    ...(code ? [{ cell: "product_code" as const, label: "รหัสสินค้า", value: productCode(bike), changes: splitCode }] : []),
    ...one("color", "สี"),
    ...one("chassis_number", "หมายเลขตัวถัง"),
    ...one("engine_number", "หมายเลขเครื่อง"),
  ];
}

export const messageOf = (err: unknown, fallback: string) =>
  err instanceof Error && err.message ? err.message : fallback;

/**
 * Bikes of one kind together: same SKU, or while that is unknown, the same
 * model part of the frame number.
 */
export function groupBySku<T>(
  rows: T[],
  read: (row: T) => { sku: string | null | undefined; chassis: string }
): Array<{ key: string; sku: string | null; rows: T[] }> {
  const groups = new Map<string, { key: string; sku: string | null; rows: T[] }>();
  for (const row of rows) {
    const { sku, chassis } = read(row);
    const key = sku ? `sku:${sku}` : `frame:${chassis.slice(0, 8)}`;
    const group = groups.get(key) ?? { key, sku: sku || null, rows: [] };
    group.rows.push(row);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** "ดำ 5 · แดง 5" */
export function countColors(colors: Array<string | null>): string {
  const counts = new Map<string, number>();
  for (const color of colors) {
    const name = color || "ไม่ระบุสี";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, n]) => `${name} ${n}`).join(" · ");
}

// Keys of the Thai (Kedmanee) layout in the order of the Latin ones below. A
// barcode scanner types like a keyboard, so on a computer set to Thai its codes
// arrive in Thai letters.
const LATIN_KEYS = "1234567890-qwertyuiopasdfghjklzxcvbnmQWERTYUIOPASDFGHJKLZXCVBNM./$%+";
const THAI_KEYS = "ๅ/-ภถุึคตจขๆไำพะัีรนยฟหกดเ้่าสผปแอิืท๐\"ฎฑธํ๊ณฯญฤฆฏโฌ็๋ษศ()ฉฮฺ์?ใฝ๓๔๙";

/** What was typed, as if the keyboard had been set to English. Text without Thai letters stays as it is. */
export function fromThaiKeys(text: string): string {
  if (!/[\u0E00-\u0E7F]/.test(text)) return text;
  return [...text]
    .map((c) => {
      const at = THAI_KEYS.indexOf(c);
      return at < 0 ? c : LATIN_KEYS[at]!;
    })
    .join("");
}
