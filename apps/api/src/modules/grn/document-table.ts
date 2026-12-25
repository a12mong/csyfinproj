import sharp from "sharp";
import { printOnly } from "./document-image.js";
import { knownColor, likelyDigits, splitProductCode, type ParsedBike } from "./document-parser.js";

/**
 * Reads the table of motorcycles on a photo a second time, column by column.
 * On a whole page Tesseract loses characters between table lines, tick marks and
 * stamps. A column cut out, enlarged and read with only the characters that can
 * be in it comes out far better.
 */

/** A word on a page. Places are measured in page widths, so that readings of any size compare. */
export interface Word {
  text: string;
  line: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** 0 to 100: how sure Tesseract is */
  sure: number;
}

/** The words in Tesseract's TSV output. */
export function wordsOf(tsv: string): Word[] {
  const words: Word[] = [];
  let width = 1;
  for (const row of tsv.split("\n").slice(1)) {
    const cells = row.split("\t");
    const [left, top, w, h] = cells.slice(6, 10).map(Number) as [number, number, number, number];
    if (cells[0] === "1") width = w;
    const text = cells[11]?.trim();
    if (cells[0] !== "5" || !text) continue;
    words.push({
      text,
      line: cells.slice(1, 5).join("."),
      left: left / width,
      right: (left + w) / width,
      top: top / width,
      bottom: (top + h) / width,
      sure: Number(cells[10]),
    });
  }
  return words;
}

function linesOf(words: Word[]): Word[][] {
  const lines = new Map<string, Word[]>();
  for (const w of words) lines.set(w.line, [...(lines.get(w.line) ?? []), w]);
  return [...lines.values()];
}

/** The page as text, line by line. */
export const textOf = (words: Word[]): string =>
  linesOf(words)
    .map((line) => line.map((w) => w.text).join(" "))
    .join("\n");

// ─── Where the table is ───────────────────────────────────────────────────────

interface Column {
  left: number;
  right: number;
}

export interface BikeTable {
  /** The middle of each row that was seen, from the top down */
  rows: number[];
  /** Height of the print */
  height: number;
  /** From one row to the next */
  pitch: number;
  /** Frame numbers, followed by the engine number where both are in one column */
  frame: Column;
  engine: Column | null;
  /** Product code of a delivery note, e.g. ABC10010A */
  code: Column | null;
  color: Column | null;
}

// A frame number starts with the maker and the model, nearly all letters: ABCDE123456789012
const FRAME = /^(?=(?:.?[A-Z]){4})[A-Z][A-Z0-9]{9,11}[0-9OQSBZIL]{5,7}([/|][A-Z0-9]{3,6}-?\d{4,8})?$/i;
const ENGINE = /^[A-Z][A-Z0-9]{2,5}-\d{5,8}\W*$/i;
const PRODUCT_CODE = /^[A-Z][A-Z0-9]{5}\d{3}[A-Z0-9]$/i;

const middleOf = (w: { top: number; bottom: number }) => (w.top + w.bottom) / 2;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;

/** Words of one line that lie close together and make up a text of this shape, as one word. */
function findShaped(words: Word[], shape: RegExp): Word[] {
  const found: Word[] = [];
  for (const line of linesOf(words)) {
    for (let i = 0; i < line.length; i++) {
      let joined = { ...line[i]!, text: line[i]!.text.replace(/^[^A-Za-z0-9]+/, "") };
      for (let j = i; j < Math.min(line.length, i + 4); j++) {
        const next = line[j]!;
        if (j > i) {
          if (next.left - joined.right > (joined.bottom - joined.top) * 1.2) break;
          joined = { ...joined, text: joined.text + next.text, right: next.right, bottom: Math.max(joined.bottom, next.bottom), top: Math.min(joined.top, next.top) };
        }
        if (shape.test(joined.text)) {
          found.push(joined);
          i = j;
          break;
        }
      }
    }
  }
  return found;
}

/** Where a column must be when nothing in it was recognised: under its heading. */
function underHeading(readings: Word[][], heading: RegExp, width: number): Column | null {
  const middles = readings.flatMap((words) => words.filter((w) => heading.test(w.text)).map((w) => (w.left + w.right) / 2));
  if (middles.length === 0) return null;
  const middle = median(middles);
  return { left: middle - width / 2, right: middle + width / 2 };
}

/** Leaves out what is not under the rest. */
function columnOf(words: Word[]): (Column & { words: Word[] }) | null {
  if (words.length === 0) return null;
  const left = median(words.map((w) => w.left));
  const right = median(words.map((w) => w.right));
  const under = words.filter((w) => Math.abs(w.left - left) < 0.05 && Math.abs(w.right - right) < 0.05);
  return { left, right, words: under };
}

/** The table of motorcycles, from where the readings of a page saw frame numbers. */
export function findBikeTable(readings: Word[][]): BikeTable | null {
  const frame = columnOf(readings.flatMap((words) => findShaped(words, FRAME)));
  if (!frame) return null;
  const height = median(frame.words.map((w) => w.bottom - w.top));

  const rows: number[][] = [];
  for (const y of frame.words.map(middleOf).sort((a, b) => a - b)) {
    if (rows.length > 0 && y - rows.at(-1)!.at(-1)! < height * 0.6) rows.at(-1)!.push(y);
    else rows.push([y]);
  }
  const middles = rows.map(median);
  const gaps = middles.slice(1).map((y, i) => y - middles[i]!);
  const pitch = Math.min(gaps.length > 0 ? Math.min(...gaps) : Infinity, height * 3);

  const beside = (w: Word) => middles.some((y) => Math.abs(middleOf(w) - y) < pitch * 0.6);
  const inRows = (shape: RegExp, where: (w: Word) => boolean) =>
    columnOf(readings.flatMap((words) => findShaped(words, shape)).filter((w) => beside(w) && where(w)));
  // On a delivery note the engine number is a little shorter than the frame number; so is the product code
  const width = frame.right - frame.left;
  const alone = !frame.words.some((w) => /[/|]/.test(w.text));
  const engine = alone
    ? (inRows(ENGINE, (w) => w.left > frame.right) ?? underHeading(readings, /^\W*Engine/i, width * 0.8))
    : null;
  const code =
    inRows(PRODUCT_CODE, (w) => w.right < frame.left) ?? underHeading(readings, /^\W*Product/i, width * 0.75);
  return {
    rows: middles,
    height,
    pitch,
    frame,
    engine: engine && engine.left > frame.right - width * 0.1 ? engine : null,
    code,
    color: code && frame.left - code.right > height * 4 ? { left: code.right + height, right: frame.left - height } : null,
  };
}

// ─── Reading it again ─────────────────────────────────────────────────────────

/**
 * Each reading gets the table at another size, relative to the photo, and letters
 * of another height in pixels. Without the lines, rows printed over one can be
 * read; `asTaken` keeps the finest details of the others.
 */
const READINGS = [
  { size: 0.8, letters: 44, asTaken: false },
  { size: 1.35, letters: 62, asTaken: false },
  { size: 1, letters: 44, asTaken: true },
  { size: 1, letters: 62, asTaken: true },
];
/** I, O and Q are in none of the numbers. */
const CHARACTERS = "ABCDEFGHJKLMNPRSTUVWXYZ0123456789";

interface Line {
  text: string;
  middle: number;
}
type ReadPicture = (picture: Buffer, language: string, characters?: string) => Promise<Word[]>;

/** The lines of one column of the table, read on its own. */
async function readColumn(
  band: { picture: Buffer; width: number; top: number },
  table: BikeTable,
  column: Column,
  letters: number,
  read: (picture: Buffer) => Promise<Word[]>
): Promise<Line[]> {
  const margin = table.height * 0.7;
  const left = Math.max(0, Math.floor((column.left - margin) * band.width));
  const right = Math.min(band.width, Math.ceil((column.right + margin) * band.width));
  const scale = letters / (table.height * band.width);
  const width = Math.round((right - left) * scale);
  const edge = 20;
  const { height } = (await sharp(band.picture).metadata()) as { height: number };
  const picture = await sharp(band.picture)
    .extract({ left, top: 0, width: right - left, height })
    .resize({ width })
    .normalise()
    .extend({ top: edge, bottom: edge, left: edge, right: edge, background: "#fff" })
    .png({ compressionLevel: 1 })
    .toBuffer();
  return linesOf(await read(picture)).map((line) => ({
    text: line.map((w) => w.text).join(" "),
    // From widths of this picture to widths of the page
    middle: (median(line.map(middleOf)) * (width + 2 * edge) - edge) / scale / band.width + band.top,
  }));
}

/** A serial number, if most of it was read as digits. */
function serialIn(read: string): string | null {
  const serial = likelyDigits(read);
  return /^\d+$/.test(serial) && read.replace(/\D/g, "").length > read.length / 2 ? serial : null;
}

function frameIn(text: string): { chassis: string; engine: string } | null {
  const m = /([A-Z][A-Z0-9]{10})([A-Z0-9]{6})(.*)$/.exec(text.toUpperCase().replace(/[^A-Z0-9/-]/g, ""));
  if (!m) return null;
  const serial = serialIn(m[2]!);
  if (!serial) return null;
  return { chassis: (m[1]! + serial).replace(/[OQ]/g, "0").replace(/I/g, "1"), engine: engineIn(m[3]!) };
}

function engineIn(text: string): string {
  const m = /([A-Z][A-Z0-9]{2,5})-([A-Z0-9]{5,8})(?![A-Z0-9])/.exec(text.toUpperCase().replace(/[^A-Z0-9-]/g, ""));
  if (!m) return "";
  const serial = serialIn(m[2]!);
  return serial ? `${m[1]}-${serial}` : "";
}

/**
 * The motorcycles in the table, read anew: several readings of each line, from
 * the top down. `page` is the photo laid straight.
 */
export async function readBikeTable(page: Buffer, table: BikeTable, read: ReadPicture): Promise<ParsedBike[][]> {
  const { width, height } = (await sharp(page).metadata()) as { width: number; height: number };
  // Only the part of the page with the table, at its own size
  const top = Math.max(0, Math.floor((table.rows[0]! - table.pitch * 1.5) * width));
  const bottom = Math.min(height, Math.ceil((table.rows.at(-1)! + table.pitch * 1.5) * width));
  const cut = await sharp(page).extract({ left: 0, top, width, height: bottom - top }).png({ compressionLevel: 1 }).toBuffer();
  const readings = await Promise.all(
    READINGS.map(async ({ size, letters, asTaken }) => {
      const picture = asTaken ? await sharp(cut).extractChannel("red").png().toBuffer() : await printOnly(cut, Math.round(width * size));
      const band = { picture, width: Math.round(width * size), top: top / width };
      const column = (where: Column | null, language: string, characters?: string) =>
        where ? readColumn(band, table, where, letters, (column) => read(column, language, characters)) : [];
      const [frames, engines, codes, colors] = await Promise.all([
        column(table.frame, "eng", `${CHARACTERS}/-`),
        column(table.engine, "eng", `${CHARACTERS}-`),
        column(table.code, "eng", CHARACTERS),
        column(table.color, "tha"),
      ]);
      const beside = (lines: Line[], y: number) =>
        lines
          .filter((l) => Math.abs(l.middle - y) < table.pitch * 0.5)
          .sort((a, b) => Math.abs(a.middle - y) - Math.abs(b.middle - y))[0]?.text ?? "";
      return frames.flatMap(({ text, middle }) => {
        const numbers = frameIn(text);
        if (!numbers) return [];
        // Remains of a table line can stand in front of the code
        const code = splitProductCode(beside(codes, middle).replace(/[^A-Z0-9]/g, "").slice(-10));
        const bike: ParsedBike = {
          description: "",
          model_version: code?.version ?? null,
          model_code: code?.code ?? null,
          color: knownColor(beside(colors, middle).replace(/[^\u0E00-\u0E7F]/g, ""), 3),
          chassis_number: numbers.chassis,
          engine_number: numbers.engine || engineIn(beside(engines, middle)),
          unit_cost: null,
          check: ["chassis_number", "engine_number", "model_version", "model_code"],
        };
        return [{ bike, middle }];
      });
    })
  );
  const rows: Array<Array<{ bike: ParsedBike; middle: number }>> = [];
  for (const line of readings.flat().sort((a, b) => a.middle - b.middle)) {
    if (rows.length > 0 && line.middle - rows.at(-1)![0]!.middle < table.pitch * 0.5) rows.at(-1)!.push(line);
    else rows.push([line]);
  }
  return rows.map((row) => row.map((line) => line.bike));
}
