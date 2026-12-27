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

/** Where a cell is on the picture of the table, in parts of its width and height */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}
/** The cells of one bike. The product code is the SKU and the code of the colour. */
export type Place = Partial<Record<"chassis_number" | "engine_number" | "product_code" | "color", Box>>;

export interface BikeTable {
  /** The middle of each row, in the column of frame numbers, from the top down */
  rows: number[];
  /** Whether `rows` are all the rows there are, also those that could not be read */
  complete: boolean;
  /** How much lower a row is a page width further to the right */
  slope: number;
  /** Height of the print */
  height: number;
  /** From one row to the next */
  pitch: number;
  /** Frame numbers, followed by the engine number where both are in one column */
  frame: Column;
  engine: Column | null;
  /** Whether the engine number stands behind the frame number, in one column with it */
  paired: boolean;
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

// ─── Yamaha's delivery note ───────────────────────────────────────────────────

/**
 * Yamaha's delivery note is a printed form, so the headings of its table tell
 * where everything else is, also what can't be read. Its first row is always
 * printed over a line of the table and gets lost easily. `unit` is the distance
 * from "(Frame No)" to "(Engine No)"; places below were measured on real notes.
 */
export interface Form {
  frame: { x: number; y: number };
  /** The middle of "(Product Code)" */
  code: number;
  unit: number;
  slope: number;
}
/** From the heading to the first row, and from one row to the next */
const FIRST_ROW = 0.118;
const NEXT_ROW = 0.148;
/** The middle of what stands under a heading, from the middle of that heading, and its width */
const UNDER = { frame: [0.115, 0.8], engine: [0.085, 0.58], code: [0.08, 0.49] } as const;

function findForm(readings: Word[][]): Form | null {
  const heading = (name: RegExp) => {
    const found = readings.flatMap((words) => words.filter((w) => name.test(w.text)));
    return found.length > 0 && { x: median(found.map((w) => (w.left + w.right) / 2)), y: median(found.map(middleOf)) };
  };
  const [code, frame, engine] = [heading(/^\W*Product$/i), heading(/^\W*Frame$/i), heading(/^\W*Engine$/i)];
  if (!code || !frame || !engine) return null;
  const unit = engine.x - frame.x;
  const slope = (engine.y - code.y) / (engine.x - code.x);
  const apart = (frame.x - code.x) / unit;
  return unit > 0.08 && unit < 0.25 && Math.abs(slope) < 0.08 && apart > 1.2 && apart < 1.7 ? { frame, code: code.x, unit, slope } : null;
}

/** The table on the form, with the rows down to the last one that was seen, or to the number printed below. */
function tableOf(form: Form, readings: Word[][], count: number | null): BikeTable {
  const { frame, unit, slope } = form;
  const under = ([middle, width]: readonly [number, number], from: number): Column => ({
    left: from + (middle - width / 2) * unit,
    right: from + (middle + width / 2) * unit,
  });
  const column = under(UNDER.frame, frame.x);
  const middle = (column.left + column.right) / 2;
  const top = frame.y + slope * (middle - frame.x) + FIRST_ROW * unit;
  const pitch = NEXT_ROW * unit;
  /** Which row each frame number that was seen is on, and where */
  const seen = new Map<number, number[]>();
  for (const word of readings.flatMap((words) => findShaped(words, FRAME))) {
    if (Math.abs((word.left + word.right) / 2 - middle) > unit * 0.3) continue;
    const row = Math.round((middleOf(word) - top) / pitch);
    if (row >= 0 && row < 60) seen.set(row, [...(seen.get(row) ?? []), middleOf(word)]);
  }
  // Further down, a photo taken at an angle has its rows closer together or further apart
  const last = Math.max(0, ...seen.keys());
  const known = [...seen].map(([row, ys]) => ({ row, y: median(ys) })).sort((a, b) => a.row - b.row);
  const step = known.length > 1 ? (known.at(-1)!.y - known[0]!.y) / (known.at(-1)!.row - known[0]!.row) : pitch;
  const from = known[0] ? known[0].y - known[0].row * step : top;
  const rows = Array.from({ length: Math.max(count ?? 0, last + 1) }, (_, i) => known.find((k) => k.row === i)?.y ?? from + i * step);
  return {
    rows,
    complete: true,
    slope,
    height: unit * 0.066,
    pitch: step,
    frame: column,
    engine: under(UNDER.engine, frame.x + unit),
    paired: false,
    code: under(UNDER.code, form.code),
    color: { left: frame.x - unit * 0.98, right: frame.x - unit * 0.42 },
  };
}

/** The number of bikes printed at the bottom of the form, above "จำนวน … คัน". */
async function countOn(page: Buffer, { frame, unit }: Form, read: ReadPicture): Promise<number | null> {
  const { width, height } = (await sharp(page).metadata()) as { width: number; height: number };
  const left = Math.round((frame.x + unit * 0.75) * width);
  const top = Math.round((frame.y + unit * 4.2) * width);
  const size = { width: Math.min(width - left, Math.round(unit * 1.65 * width)), height: Math.min(height - top, Math.round(unit * 1.1 * width)) };
  if (size.width < unit * width || size.height < unit * 0.4 * width) return null; // not on the photo
  const cut = await sharp(page).extract({ left, top, ...size }).png({ compressionLevel: 1 }).toBuffer();
  const readings = await Promise.all([read(cut, "eng"), printOnly(cut, Math.round(size.width * 1.5)).then((print) => read(print, "eng"))]);
  const numbers = readings.flat().flatMap((w) => {
    const digits = /^\W*(\d{1,3})\W*$/.exec(w.text)?.[1];
    const high = ((w.bottom - w.top) * size.width) / width / unit;
    const x = 0.75 + (w.left * size.width) / width / unit;
    return digits && w.sure >= 85 && high > 0.05 && high < 0.09 && x > 1.4 && x < 2.25 ? [Number(digits)] : [];
  });
  return new Set(numbers).size === 1 && numbers[0]! > 0 ? numbers[0]! : null;
}

/**
 * The table of motorcycles on a page, and the number of bikes the page says are
 * on it. Without the form's headings it is where frame numbers were seen.
 */
export async function locateBikes(page: Buffer, readings: Word[][], read: ReadPicture): Promise<{ table: BikeTable | null; count: number | null }> {
  const form = findForm(readings);
  if (!form) return { table: findBikeTable(readings), count: null };
  const count = await countOn(page, form, read);
  return { table: tableOf(form, readings, count), count };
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
    complete: false,
    slope: 0,
    height,
    pitch,
    frame,
    engine: engine && engine.left > frame.right - width * 0.1 ? engine : null,
    paired: !alone,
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

/**
 * On the form it is known where every row is. Each cell is then also read by
 * itself, in letters this high in pixels, which finds what is printed over a line.
 * With a wider margin the end of a long number is safe, with a narrow one the
 * tick marks beside it stay out.
 */
const CELL_READINGS = [
  { letters: 22, margin: 0.7 },
  { letters: 44, margin: 1.3 },
];
/** More bikes than this on one page would take too long to read cell by cell */
const MAX_CELL_ROWS = 40;

interface Line {
  text: string;
  middle: number;
}
type ReadPicture = (picture: Buffer, language: string, characters?: string) => Promise<Word[]>;

/** A part of the page as a picture. `width` is that of the whole page at this size, `top` in page widths. */
interface Band {
  picture: Buffer;
  width: number;
  height: number;
  top: number;
}

/** Cut a column out, or one cell of it, and read it with letters of this height. */
async function readCut(
  band: Band,
  table: BikeTable,
  column: Column,
  letters: number,
  read: (picture: Buffer) => Promise<Word[]>,
  cell?: number,
  beside = 0.7
): Promise<Line[]> {
  const margin = table.height * beside;
  const left = Math.max(0, Math.floor((column.left - margin) * band.width));
  const right = Math.min(band.width, Math.ceil((column.right + margin) * band.width));
  const top = cell === undefined ? 0 : Math.max(0, Math.round((cell - table.pitch * 0.4 - band.top) * band.width));
  const height = cell === undefined ? band.height : Math.min(band.height - top, Math.round(table.pitch * 0.82 * band.width));
  if (right - left < 10 || height < 5) return [];
  const scale = letters / (table.height * band.width);
  const width = Math.round((right - left) * scale);
  const edge = 20;
  const picture = await sharp(band.picture)
    .extract({ left, top, width: right - left, height })
    .resize({ width })
    .normalise()
    .extend({ top: edge, bottom: edge, left: edge, right: edge, background: "#fff" })
    .png({ compressionLevel: 1 })
    .toBuffer();
  return linesOf(await read(picture)).map((line) => ({
    text: line.map((w) => w.text).join(" "),
    // From widths of this picture to widths of the page
    middle: ((median(line.map(middleOf)) * (width + 2 * edge) - edge) / scale + top) / band.width + band.top,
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

/** What one reading saw in one row; empty where it saw nothing. */
function bikeFrom(cells: { frame: string; engine: string; code: string; color: string }): ParsedBike {
  const numbers = frameIn(cells.frame);
  // Remains of a table line can stand in front of the code
  const code = splitProductCode(cells.code.replace(/[^A-Z0-9]/g, "").slice(-10));
  const frame = cells.frame.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return {
    description: "",
    model_version: code?.version ?? null,
    model_code: code?.code ?? null,
    color: knownColor(cells.color.replace(/[^\u0E00-\u0E7F]/g, ""), 3),
    chassis_number: numbers?.chassis ?? "",
    engine_number: numbers?.engine || engineIn(cells.engine),
    unit_cost: null,
    check: ["chassis_number", "engine_number", "model_version", "model_code"],
    ...(frame.length >= 14 && frame.length <= 20 && frame.length !== 17 && { frame_text: frame }),
  };
}

/** One row of the table: what every reading saw in it, and where it is on the picture. */
export interface TableRow {
  /** One for each reading; the frame number is empty where it could not be read */
  bikes: ParsedBike[];
  place: Place;
}

/** The table laid straight, small enough to be sent to a phone, and what is in it */
export interface TableReading {
  picture: Buffer;
  /** Its width in heights */
  ratio: number;
  rows: TableRow[];
}

const PICTURE_WIDTH = 1600;

/**
 * The motorcycles in the table, read anew: several readings of each row, from
 * the top down. `page` is the photo laid straight.
 */
export async function readBikeTable(page: Buffer, table: BikeTable, read: ReadPicture): Promise<TableReading> {
  const { width, height } = (await sharp(page).metadata()) as { width: number; height: number };
  // Only the part of the page with the table, at its own size
  const top = Math.max(0, Math.floor((table.rows[0]! - table.pitch * 1.5) * width));
  const bottom = Math.min(height, Math.ceil((table.rows.at(-1)! + table.pitch * 1.5) * width));
  const cut = await sharp(page).extract({ left: 0, top, width, height: bottom - top }).png({ compressionLevel: 1 }).toBuffer();
  const bandOf = async (picture: Buffer): Promise<Band> => {
    const size = (await sharp(picture).metadata()) as { width: number; height: number };
    return { picture, ...size, top: top / width };
  };
  /** How much lower a row is in this column than in that of the frame numbers */
  const lower = (column: Column | null) => (column ? ((column.left + column.right - table.frame.left - table.frame.right) / 2) * table.slope : 0);
  const code = (picture: Buffer) => read(picture, "eng", CHARACTERS);
  const engine = (picture: Buffer) => read(picture, "eng", `${CHARACTERS}-`);
  const frame = (picture: Buffer) => read(picture, "eng", `${CHARACTERS}/-`);

  /** Column by column: each row that a frame number was seen in, or that is known to be there */
  const byColumn = READINGS.map(async ({ size, letters, asTaken }) => {
    const band = await bandOf(asTaken ? await sharp(cut).extractChannel("red").png().toBuffer() : await printOnly(cut, Math.round(width * size)));
    const column = (where: Column | null, read: (picture: Buffer) => Promise<Word[]>) => (where ? readCut(band, table, where, letters, read) : []);
    const [frames, engines, codes, colors] = await Promise.all([
      column(table.frame, frame),
      column(table.engine, engine),
      column(table.code, code),
      column(table.color, (picture) => read(picture, "tha")),
    ]);
    const near = (lines: Line[], y: number) =>
      lines
        .filter((l) => Math.abs(l.middle - y) < table.pitch * 0.5)
        .sort((a, b) => Math.abs(a.middle - y) - Math.abs(b.middle - y))[0];
    const found = frames.filter((line) => frameIn(line.text)).map((line) => line.middle);
    const unseen = table.complete ? table.rows.filter((y) => !found.some((f) => Math.abs(f - y) < table.pitch * 0.5)) : [];
    return [...found, ...unseen].map((middle) => {
      const beside = (lines: Line[], where: Column | null) => near(lines, middle + lower(where))?.text ?? "";
      const cells = {
        frame: near(frames, middle)?.text ?? "",
        engine: beside(engines, table.engine),
        code: beside(codes, table.code),
        color: beside(colors, table.color),
      };
      return { middle, bike: bikeFrom(cells) };
    });
  });

  /** Cell by cell */
  const byCell = async () => {
    const band = await bandOf(await printOnly(cut, width));
    const readings = table.rows.flatMap((middle) =>
      CELL_READINGS.map(async ({ letters, margin }) => {
        const cell = async (where: Column | null, read: (picture: Buffer) => Promise<Word[]>) =>
          where ? (await readCut(band, table, where, letters, read, middle + lower(where), margin)).map((line) => line.text).join("") : "";
        const [frames, engines, codes] = await Promise.all([cell(table.frame, frame), cell(table.engine, engine), cell(table.code, code)]);
        return { middle, bike: bikeFrom({ frame: frames, engine: engines, code: codes, color: "" }) };
      })
    );
    return Promise.all(readings);
  };

  const cells = table.complete && table.rows.length <= MAX_CELL_ROWS ? byCell() : [];
  const lines = [...(await Promise.all(byColumn)).flat(), ...(await cells)].sort((a, b) => a.middle - b.middle);
  const rows: Array<typeof lines> = [];
  for (const line of lines) {
    if (rows.length > 0 && line.middle - rows.at(-1)![0]!.middle < table.pitch * 0.5) rows.at(-1)!.push(line);
    else rows.push([line]);
  }

  // The picture has only the columns that are read: the rest of a page is nobody's business here
  const sides = [table.code, table.color, table.frame, table.engine].flatMap((c) => (c ? [c] : []));
  const left = Math.max(0, Math.floor((Math.min(...sides.map((c) => c.left)) - table.height * 1.5) * width));
  const right = Math.min(width, Math.ceil((Math.max(...sides.map((c) => c.right)) + table.height * 1.5) * width));
  const picture = await sharp(cut)
    .extract({ left, top: 0, width: right - left, height: bottom - top })
    .resize({ width: PICTURE_WIDTH, withoutEnlargement: true })
    .jpeg({ quality: 78 })
    .toBuffer();
  const box = (column: Column | null, middle: number): Box | undefined => {
    if (!column) return undefined;
    const from = Math.max(left, (column.left - table.height * 0.8) * width);
    const to = Math.min(right, (column.right + table.height * 0.8) * width);
    const high = Math.min(table.pitch, table.height * 2.6) * 1.1 * width;
    return {
      left: (from - left) / (right - left),
      width: (to - from) / (right - left),
      top: ((middle + lower(column)) * width - high / 2 - top) / (bottom - top),
      height: high / (bottom - top),
    };
  };
  return {
    picture,
    ratio: (right - left) / (bottom - top),
    rows: rows.map((row) => {
      const middle = median(row.map((line) => line.middle));
      const place = {
        chassis_number: box(table.frame, middle),
        engine_number: box(table.engine ?? (table.paired ? table.frame : null), middle),
        product_code: box(table.code, middle),
        color: box(table.color, middle),
      };
      return { bikes: row.map((line) => line.bike), place: JSON.parse(JSON.stringify(place)) as Place };
    }),
  };
}
