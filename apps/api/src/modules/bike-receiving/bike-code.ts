/**
 * Reads the barcodes on the label of a motorcycle.
 *
 * Any maker's 17-character frame number counts. A Yamaha label has two Code 39 barcodes. The lower one holds the 17-character
 * frame number. The upper one holds the year, the 5-character model, a 7-digit
 * serial number and a check character, e.g. "26TS1230234567C"; the model and the
 * last six digits also stand in the frame number, so it finds the same bike on
 * a list, but the full frame number can't be worked out from it.
 *
 * This file exists twice, word for word:
 * apps/api/src/modules/bike-receiving/bike-code.ts and
 * apps/web/src/lib/bike-code.ts, so the camera only stops at codes the API
 * takes. A unit test fails when they differ.
 */

export type BikeCode =
  | { kind: "frame"; chassis: string }
  | { kind: "label"; model: string; serial: string };

// Frame numbers never contain I, O or Q, and end in the serial number
const FRAME = /^[A-HJ-NPR-Z0-9]{11}\d{6}$/;
const LABEL = /^\d{2}([A-Z0-9]{5})(\d{7})([A-Z0-9])$/;
const CODE39 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";

/** The check character Code 39 calls "mod 43" */
function checkCharacter(text: string): string {
  const sum = [...text].reduce((total, c) => total + CODE39.indexOf(c), 0);
  return CODE39[sum % 43]!;
}

/** What a scanned text says about a bike, or null when it is some other barcode. */
export function parseBikeCode(raw: string): BikeCode | null {
  const text = raw.toUpperCase().trim().replace(/^\*|\*$/g, "");
  const joined = text.replace(/\s+/g, "");
  if (FRAME.test(joined)) return { kind: "frame", chassis: joined };

  const label = LABEL.exec(joined);
  if (label && checkCharacter(joined.slice(0, -1)) === label[3]) {
    return { kind: "label", model: label[1]!, serial: label[2]! };
  }

  // A QR code can hold the frame number among other details
  const frames = [...new Set(text.split(/[^A-Z0-9]+/).filter((word) => FRAME.test(word)))];
  return frames.length === 1 ? { kind: "frame", chassis: frames[0]! } : null;
}

/** Whether a scanned code belongs to the bike with this frame number. */
export function codeFits(code: BikeCode, chassis: string): boolean {
  if (code.kind === "frame") return code.chassis === chassis;
  return chassis.length === 17 && chassis.slice(3, 8) === code.model && chassis.slice(-6) === code.serial.slice(-6);
}

/** The maker and model part of a frame number. Bikes of one model share it. */
export const frameModel = (chassis: string): string => chassis.slice(0, 8);

/** Makers by the first three characters of the frame number, which are registered to them */
const MAKERS: Record<string, string> = {
  MLE: "Yamaha",
  RLC: "Yamaha",
  MH3: "Yamaha",
  JYA: "Yamaha",
  MLH: "Honda",
  RLH: "Honda",
  MH1: "Honda",
  JH2: "Honda",
};

/** The brand a frame number belongs to. The shop sells Yamaha, so that is the guess for others. */
export const brandOf = (chassis: string): string => MAKERS[chassis.slice(0, 3)] ?? "Yamaha";

/** How many characters differ between two frame numbers of the same length; otherwise Infinity. */
export function differingCharacters(a: string, b: string): number {
  if (a.length !== b.length) return Infinity;
  let count = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) count++;
  return count;
}
