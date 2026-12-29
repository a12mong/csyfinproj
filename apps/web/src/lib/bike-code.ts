/**
 * Reads the barcodes on the label of a motorcycle.
 *
 * Makers and factories print different ones, mostly in Code 39:
 *
 *   MLETS123011234567   the 17-character frame number, of any maker
 *   26TS1230234567C     year, five characters of the model, serial number of
 *                       seven digits, check character: a short form of the
 *                       frame number. The model and the last six digits also
 *                       stand in the frame number.
 *   35E3X4E0123456-     the same with the engine number E3X4E-0123456. Some
 *                       bikes have only this one.
 *
 * A short number finds a bike on a list, but the frame number can't be worked
 * out from it. Distributors add characters of their own in front or behind, so a
 * number also counts when it stands inside a longer text.
 *
 * This file exists twice, word for word:
 * apps/api/src/modules/bike-receiving/bike-code.ts and
 * apps/web/src/lib/bike-code.ts, so the camera only stops at codes the API
 * takes. A unit test fails when they differ.
 */

export type BikeCode =
  | { kind: "frame"; chassis: string }
  /** Of the frame, or of the engine when the prefix ends in E */
  | { kind: "short"; prefix: string; serial: string };

/** The numbers of a bike on a list */
export interface BikeNumbers {
  chassis_number: string;
  engine_number: string | null;
}

/** How long the frame numbers of nearly every maker are */
export const FRAME_LENGTH = 17;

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

// Frame numbers never contain I, O or Q, and end in the serial number
const FRAME = /^[A-HJ-NPR-Z0-9]{11}\d{6}$/;
const FRAME_INSIDE = new RegExp(`(?:${Object.keys(MAKERS).join("|")})[A-HJ-NPR-Z0-9]{8}\\d{6}`, "g");
/** An engine number by itself: Yamaha and Honda end the first part in E */
const ENGINE = /^([A-Z0-9]{3,4}E)-?(\d{6,7})$/;
const CODE39 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-. $/+%";

/** The check character Code 39 calls "mod 43" */
function checkCharacter(text: string): string {
  const sum = [...text].reduce((total, c) => total + CODE39.indexOf(c), 0);
  return CODE39[sum % 43]!;
}

/** Year, short number and check character. The check can be any character, even a space, which scanners drop. */
function labelIn(text: string): { prefix: string; serial: string } | null {
  for (const digits of [7, 6]) {
    const m = new RegExp(`^(\\d\\d([A-Z0-9]{5})(\\d{${digits}}))(.?)$`).exec(text);
    if (m && checkCharacter(m[1]!) === (m[4] || " ")) return { prefix: m[2]!, serial: m[3]!.padStart(7, "0") };
  }
  return null;
}

const clean = (raw: string) => raw.toUpperCase().trim().replace(/^\*|\*$/g, "");
const only = (text: string) => text.replace(/[^A-Z0-9]/g, "");

/** What a scanned text says about a bike, or null when it is some other barcode. */
export function parseBikeCode(raw: string): BikeCode | null {
  const text = clean(raw);
  const joined = text.replace(/\s+/g, "");
  if (FRAME.test(joined)) return { kind: "frame", chassis: joined };

  const label = labelIn(joined);
  if (label) return { kind: "short", ...label };
  const engine = ENGINE.exec(joined);
  if (engine) return { kind: "short", prefix: engine[1]!, serial: engine[2]!.padStart(7, "0") };

  // A frame number among other details, as in a QR code, or with characters added to it
  const words = text.split(/[^A-Z0-9]+/).filter((word) => FRAME.test(word));
  const frames = new Set(words.length > 0 ? words : (joined.match(FRAME_INSIDE) ?? []));
  return frames.size === 1 ? { kind: "frame", chassis: [...frames][0]! } : null;
}

/** An engine number in its two parts; the serial number has six or seven digits */
export function engineParts(engine: string | null): { prefix: string; serial: string } | null {
  const m = /^(.*[A-Z])(\d{5,8})$/.exec(only((engine ?? "").toUpperCase()));
  return m ? { prefix: m[1]!, serial: m[2]!.padStart(7, "0") } : null;
}

/** The five characters of a frame number that stand on the short label */
export const modelOf = (chassis: string): string => (chassis.length === FRAME_LENGTH ? chassis.slice(3, 8) : "");

/** By which of its numbers a scanned text belongs to a bike, or null when it doesn't. */
export function codeFits(raw: string, bike: BikeNumbers): "frame" | "label" | "engine" | null {
  const code = parseBikeCode(raw);
  const chassis = bike.chassis_number;
  if (code?.kind === "frame") return code.chassis === chassis ? "frame" : null;

  const engine = engineParts(bike.engine_number);
  if (code) {
    if (modelOf(chassis) === code.prefix && chassis.slice(-6) === code.serial.slice(-6)) return "label";
    return engine && engine.prefix === code.prefix && engine.serial === code.serial ? "engine" : null;
  }
  // Characters were added to it that nobody told us about. A label whose check
  // character is wrong was misread by the camera, and could name another bike.
  if (/^\d\d[A-Z0-9]{5}\d{7}.$/.test(clean(raw))) return null;
  const text = only(clean(raw));
  if (chassis.length >= 10 && text.includes(only(chassis))) return "frame";
  if (modelOf(chassis) && new RegExp(`${modelOf(chassis)}\\d?${chassis.slice(-6)}`).test(text)) return "label";
  if (engine && engine.prefix.length >= 3 && new RegExp(`${engine.prefix}0*${Number(engine.serial)}`).test(text)) return "engine";
  return null;
}

/** The maker and model part of a frame number. Bikes of one model share it. */
export const frameModel = (chassis: string): string => chassis.slice(0, 8);

/** The brand a frame number belongs to. The shop sells Yamaha, so that is the guess for others. */
export const brandOf = (chassis: string): string => MAKERS[chassis.slice(0, 3)] ?? "Yamaha";
