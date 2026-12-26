/** Colour and name of a bike nobody knows yet. Its papers or its item card fill them in. */
export const UNKNOWN_COLOR = "ไม่ระบุ";
export const UNKNOWN_MODEL = "ยังไม่ทราบรุ่น";

/** Master data of one SKU. Colour, colour code and prices belong to each bike. */
export interface Card {
  id: string;
  /** SKU: the "Version" column of the supplier's invoice */
  modelVersion: string;
  brand: string;
  model: string;
}

/** Characters that a photo reader takes for each other */
const LOOKALIKES = ["0ODQ", "1IL", "2Z", "5S", "6G", "8B"];

/** Whether two codes are the same but for a single character that a photo reader may have mixed up. */
function readAlike(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const differing = [...a].flatMap((char, i) => (char === b[i] ? [] : [[char, b[i]!] as const]));
  return differing.length === 1 && LOOKALIKES.some((set) => differing[0]!.every((char) => set.includes(char)));
}

/**
 * For an SKU without a card: the one it may have been misread from. Real SKUs also
 * differ by a single digit, so only characters that look alike count, and someone
 * has to say yes to it.
 */
export function nearCard<C extends Card>(cards: C[], version: string | null): C | null {
  const near = cards.filter((c) => version && readAlike(c.modelVersion, version));
  return near.length === 1 ? near[0]! : null;
}
