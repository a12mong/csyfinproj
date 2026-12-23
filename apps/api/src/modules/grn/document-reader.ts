import { spawn } from "child_process";
import sharp from "sharp";
import { mergeReadings, parseDocumentText, withoutThaiFields } from "./document-parser.js";

/**
 * Reads a photo of a supplier's document with Tesseract, a program that runs on
 * this server: the photo is not sent to any outside service and is not stored.
 * Installed by apps/api/Dockerfile; without it the form still works by typing.
 */

const TIMEOUT_MS = 45_000;

export class ReaderUnavailableError extends Error {
  statusCode = 503;
}

function runTesseract(image: Buffer, pageMode: "4" | "6", language: string): Promise<string> {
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
    let original: Buffer, enlarged: Buffer, contrasted: Buffer;
    try {
      const png = { compressionLevel: 1 };
      original = await sharp(photo, { limitInputPixels: 60_000_000 })
        .rotate() // follow the phone's orientation tag
        .resize({ width: 2600, height: 2600, fit: "inside", withoutEnlargement: true })
        .png(png)
        .toBuffer();
      const grey = sharp(original).grayscale();
      [enlarged, contrasted] = await Promise.all([
        grey.clone().resize({ width: 2600 }).sharpen().png(png).toBuffer(),
        grey.clone().normalise().png(png).toBuffer(),
      ]);
    } catch {
      throw Object.assign(new Error("เปิดไฟล์รูปไม่ได้ รองรับเฉพาะ JPG และ PNG"), { statusCode: 400 });
    }

    // The photo is read four ways. Each brings out different details and makes
    // different mistakes, so the readings can check each other.
    const [columns, block, dim, latin] = await Promise.all([
      runTesseract(original, "4", "eng+tha"),
      runTesseract(original, "6", "eng+tha"),
      runTesseract(contrasted, "4", "eng+tha"),
      runTesseract(enlarged, "6", "eng"),
    ]);
    return mergeReadings([
      ...[columns, block, dim].map(parseDocumentText),
      withoutThaiFields(parseDocumentText(latin)),
    ]);
  });
  queue = job.catch(() => undefined);
  return job;
}
