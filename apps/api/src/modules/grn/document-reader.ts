import { spawn } from "child_process";
import sharp from "sharp";
import { mkdtemp, readFile, readdir, rm, writeFile } from "fs/promises";
import { availableParallelism, tmpdir } from "os";
import { join } from "path";
import { printOnly, straighten } from "./document-image.js";
import { mergeReadings, parseDocumentText, settleModels, withoutThaiFields } from "./document-parser.js";
import { locateBikes, readBikeTable, textOf, wordsOf, type Place, type Word } from "./document-table.js";

/**
 * Reads a photo or PDF of a supplier's document with Tesseract and Poppler,
 * programs that run on this server: nothing is sent to any outside service and
 * nothing is stored here. Installed by apps/api/Dockerfile; without them the
 * form still works by typing.
 */

const TIMEOUT_MS = 45_000;

export class ReaderUnavailableError extends Error {
  statusCode = 503;
}

// Each run takes up to 150 MB, and the server is small and does more than this
const AT_ONCE = Math.min(3, availableParallelism());
let running = 0;
const waiting: Array<() => void> = [];

/** Read a picture as soon as fewer than AT_ONCE others are being read. */
async function runTesseract(image: Buffer, pageMode: "4" | "6", language: string, characters?: string): Promise<Word[]> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return wordsOf(await tesseract(image, pageMode, language, characters));
  } finally {
    // Hand the place on, or give it up
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function tesseract(image: Buffer, pageMode: string, language: string, characters?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.TESSERACT_PATH ?? "tesseract",
      [
        ...["stdin", "stdout", "--oem", "1", "--psm", pageMode, "-l", language],
        ...(characters ? ["-c", `tessedit_char_whitelist=${characters}`] : []),
        "tsv",
      ],
      {
        env: { ...process.env, OMP_THREAD_LIMIT: "1" },
        stdio: ["pipe", "pipe", "ignore"],
        timeout: TIMEOUT_MS,
      }
    );
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stdin.on("error", () => {
      /* the process ended early; "close" reports it */
    });
    child.on("error", (err: NodeJS.ErrnoException) =>
      reject(
        err.code === "ENOENT"
          ? new ReaderUnavailableError("เซิร์ฟเวอร์นี้ยังไม่ได้ติดตั้งตัวอ่านเอกสาร กรุณากรอกเอง")
          : err
      )
    );
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else reject(Object.assign(new Error("อ่านรูปไม่สำเร็จ กรุณาถ่ายใหม่ให้ชัดหรือกรอกเอง"), { statusCode: 422 }));
    });
    child.stdin.end(image);
  });
}

/** The photo the right way up. Phones often save a page that lies on a table sideways. */
async function upright(photo: Buffer): Promise<Buffer> {
  /** How much of the photo can be read, this way up */
  const readable = async (turn: number) => {
    const picture = await sharp(photo).rotate(turn).resize({ width: 1500, height: 1500, fit: "inside" }).png({ compressionLevel: 1 }).toBuffer();
    return (await runTesseract(picture, "6", "eng")).filter((w) => w.sure > 70 && /^\W*[A-Za-z0-9-]{4,}\W*$/.test(w.text)).length;
  };
  const now = await readable(0);
  if (now >= 15) return photo;
  const turns = [90, 270, 180];
  const others = await Promise.all(turns.map(readable));
  const best = Math.max(...others);
  return best > now * 2 + 2 ? sharp(photo).rotate(turns[others.indexOf(best)]!).png({ compressionLevel: 1 }).toBuffer() : photo;
}

/** A photographed page with motorcycles on it */
export interface Sheet {
  /** The table laid straight, a JPEG. The `place` of a bike is on it */
  picture: Buffer | null;
  ratio: number;
  /** The number of bikes the page says there are */
  count: number | null;
  /** Lines of the table without a frame number that could be read */
  lost: Place[];
}

// One photo at a time: reading is CPU-heavy and must not slow the shop down
let queue: Promise<unknown> = Promise.resolve();

export function readDocumentPhoto(photo: Buffer) {
  const job = queue.then(async () => {
    const png = { compressionLevel: 1 };
    const opened = await sharp(photo, { limitInputPixels: 60_000_000 })
      .rotate() // follow the phone's orientation tag
      .resize({ width: 2600, height: 2600, fit: "inside", withoutEnlargement: true })
      .png(png)
      .toBuffer()
      .catch(() => {
        throw Object.assign(new Error("เปิดไฟล์รูปไม่ได้ รองรับเฉพาะ JPG และ PNG"), { statusCode: 400 });
      });
    const original = await straighten(await upright(opened));
    const print = await printOnly(original, 2600);

    // The photo is read several ways. Each brings out different details and makes
    // different mistakes, so the readings can check each other. Without the Thai
    // alphabet, codes and numbers come out best.
    const thai = [runTesseract(original, "4", "eng+tha"), runTesseract(print, "6", "eng+tha")];
    const latin = [runTesseract(print, "4", "eng")];
    const first = await Promise.all([...thai, ...latin]);
    const readPart = (picture: Buffer, language: string, characters?: string) => runTesseract(picture, "6", language, characters);
    const { table, count } = await locateBikes(original, first, readPart);
    // All that a delivery note says is in its table, which is read again by itself
    if (!table || !first.some((words) => parseDocumentText(textOf(words)).delivery_note)) {
      const [contrasted, sharpened] = await Promise.all([
        sharp(original).grayscale().normalise().png(png).toBuffer(),
        sharp(original).grayscale().resize({ width: 2600 }).sharpen().png(png).toBuffer(),
      ]);
      thai.push(runTesseract(original, "6", "eng+tha"), runTesseract(contrasted, "4", "eng+tha"));
      latin.push(runTesseract(sharpened, "6", "eng"), runTesseract(print, "6", "eng"));
    }
    const again = table ? readBikeTable(original, table, readPart) : null;
    const parsed = async (reading: Promise<Word[]>) => parseDocumentText(textOf(await reading));
    const [thaiRead, latinRead, tableRead] = await Promise.all([
      Promise.all(thai.map(parsed)),
      Promise.all(latin.map(parsed)),
      again,
    ]);
    const { lost, ...merged } = mergeReadings([...thaiRead, ...latinRead.map(withoutThaiFields)], tableRead?.rows);
    /** The table by itself, for staff to compare with, and what it says about the number of bikes */
    const sheet: Sheet = { picture: merged.bikes.length > 0 ? (tableRead?.picture ?? null) : null, ratio: tableRead?.ratio ?? 1, count, lost };
    if (merged.document_total !== null || merged.delivery_note) return { ...merged, sheets: [sheet] };
    // On a page with much white space the totals at the bottom right get lost
    // among the rest, and are read well on their own
    const { width, height } = await sharp(original).metadata();
    const corner = await sharp(original)
      .extract({
        left: Math.floor(width! * 0.52),
        top: Math.floor(height! * 0.7),
        width: Math.floor(width! * 0.48),
        height: Math.floor(height! * 0.25),
      })
      .png()
      .toBuffer();
    const { vat_rate, document_subtotal, document_vat, document_total } = await parsed(runTesseract(corner, "6", "eng"));
    if (document_total === null) return { ...merged, sheets: [sheet] };
    return { ...merged, sheets: [sheet], vat_rate, document_subtotal, document_vat, document_total };
  });
  queue = job.catch(() => undefined);
  return job;
}

// ─── PDF ──────────────────────────────────────────────────────────────────────

type Reading = Awaited<ReturnType<typeof readDocumentPhoto>>;

const MAX_PAGES = 5;
const isPdf = (file: Buffer) => file.subarray(0, 5).toString("latin1") === "%PDF-";

function runPoppler(program: "pdftotext" | "pdftoppm", args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, { stdio: ["ignore", "pipe", "ignore"], timeout: TIMEOUT_MS });
    const out: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.on("error", (err: NodeJS.ErrnoException) =>
      reject(
        err.code === "ENOENT"
          ? new ReaderUnavailableError("เซิร์ฟเวอร์นี้ยังไม่ได้ติดตั้งตัวอ่าน PDF กรุณาใช้รูปถ่ายหรือกรอกเอง")
          : err
      )
    );
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(out).toString("utf8"))
        : reject(Object.assign(new Error("เปิดไฟล์ PDF ไม่ได้ ไฟล์อาจเสียหรือมีรหัสผ่าน"), { statusCode: 422 }))
    );
  });
}

/** Put the pages of one document together; the header is on the first page, the totals on the last. */
function joinPages(pages: Reading[]): Reading {
  const joined = { ...pages[0]! };
  for (const page of pages.slice(1)) {
    for (const key of Object.keys(page) as Array<keyof Reading>) {
      if (joined[key] === null) (joined as Record<string, unknown>)[key] = page[key];
    }
  }
  joined.parts = pages.flatMap((p) => p.parts);
  joined.sheets = pages.flatMap((p) => p.sheets);
  joined.bikes = settleModels(pages.flatMap((p, sheet) => p.bikes.map((b) => ({ ...b, sheet }))));
  joined.check = [...new Set(pages.flatMap((p) => p.check))];
  return joined;
}

async function readDocumentPdf(pdf: Buffer): Promise<Reading> {
  const dir = await mkdtemp(join(tmpdir(), "receiving-"));
  try {
    const file = join(dir, "document.pdf");
    await writeFile(file, pdf);
    // Invoices sent by e-mail usually hold their text, which needs no guessing
    const text = await runPoppler("pdftotext", ["-layout", "-l", String(MAX_PAGES), file, "-"]);
    const written = parseDocumentText(text);
    if (written.bikes.length + written.parts.length > 0) {
      const bikes = settleModels(written.bikes).map((b) => ({
        ...b,
        // Only what is missing needs attention
        check: b.check.filter((c) => !b[c as keyof typeof b]),
      }));
      return { ...written, bikes, check: [], sheets: [] };
    }

    await runPoppler("pdftoppm", ["-r", "220", "-png", "-l", String(MAX_PAGES), file, join(dir, "page")]);
    const pages = (await readdir(dir)).filter((f) => f.endsWith(".png")).sort();
    const readings: Reading[] = [];
    for (const page of pages) readings.push(await readDocumentPhoto(await readFile(join(dir, page))));
    if (readings.length === 0) throw Object.assign(new Error("ไฟล์ PDF ไม่มีหน้าให้อ่าน"), { statusCode: 422 });
    return joinPages(readings);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Read a photo (JPG, PNG) or a PDF of a supplier's document. */
export const readDocumentFile = (file: Buffer): Promise<Reading> =>
  isPdf(file) ? readDocumentPdf(file) : readDocumentPhoto(file);
