import { spawn } from "child_process";
import sharp from "sharp";
import { mkdtemp, readFile, readdir, rm, writeFile } from "fs/promises";
import { availableParallelism, tmpdir } from "os";
import { join } from "path";
import { printOnly, straighten } from "./document-image.js";
import { mergeReadings, parseDocumentText, settleModels, withoutThaiFields } from "./document-parser.js";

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
async function runTesseract(image: Buffer, pageMode: "4" | "6", language: string): Promise<string> {
  if (running >= AT_ONCE) await new Promise<void>((resolve) => waiting.push(resolve));
  else running++;
  try {
    return await tesseract(image, pageMode, language);
  } finally {
    // Hand the place on, or give it up
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

function tesseract(image: Buffer, pageMode: "4" | "6", language: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.TESSERACT_PATH ?? "tesseract",
      ["stdin", "stdout", "--oem", "1", "--psm", pageMode, "-l", language],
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

// One photo at a time: reading is CPU-heavy and must not slow the shop down
let queue: Promise<unknown> = Promise.resolve();

export function readDocumentPhoto(photo: Buffer) {
  const job = queue.then(async () => {
    let original: Buffer, contrasted: Buffer, sharpened: Buffer, print: Buffer;
    try {
      const png = { compressionLevel: 1 };
      original = await straighten(
        await sharp(photo, { limitInputPixels: 60_000_000 })
          .rotate() // follow the phone's orientation tag
          .resize({ width: 2600, height: 2600, fit: "inside", withoutEnlargement: true })
          .png(png)
          .toBuffer()
      );
      [contrasted, sharpened, print] = await Promise.all([
        sharp(original).grayscale().normalise().png(png).toBuffer(),
        sharp(original).grayscale().resize({ width: 2600 }).sharpen().png(png).toBuffer(),
        printOnly(original, 2600),
      ]);
    } catch {
      throw Object.assign(new Error("เปิดไฟล์รูปไม่ได้ รองรับเฉพาะ JPG และ PNG"), { statusCode: 400 });
    }

    // The photo is read several ways. Each brings out different details and makes
    // different mistakes, so the readings can check each other. Without the Thai
    // alphabet, codes and numbers come out best.
    const [thai, latin] = await Promise.all([
      Promise.all([
        runTesseract(original, "4", "eng+tha"),
        runTesseract(original, "6", "eng+tha"),
        runTesseract(contrasted, "4", "eng+tha"),
        runTesseract(print, "6", "eng+tha"),
      ]),
      Promise.all([
        runTesseract(sharpened, "6", "eng"),
        runTesseract(print, "4", "eng"),
        runTesseract(print, "6", "eng"),
      ]),
    ]);
    const merged = mergeReadings([
      ...thai.map(parseDocumentText),
      ...latin.map((text) => withoutThaiFields(parseDocumentText(text))),
    ]);
    if (merged.document_total !== null) return merged;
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
    const { vat_rate, document_subtotal, document_vat, document_total } = parseDocumentText(
      await runTesseract(corner, "6", "eng")
    );
    if (document_total === null) return merged;
    return { ...merged, vat_rate, document_subtotal, document_vat, document_total };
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
  joined.bikes = settleModels(pages.flatMap((p) => p.bikes));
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
      return { ...written, bikes, check: [] };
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
