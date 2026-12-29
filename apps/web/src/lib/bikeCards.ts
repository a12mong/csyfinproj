import type { Motorcycle } from "@csyfinproj/shared";

/** Master data of a motorcycle: one card for each SKU. Colour, colour code and prices belong to each bike. */
export interface BikeCardApi {
  id: string;
  /** SKU: the "Version" column of the supplier's invoice */
  model_version: string;
  brand: string;
  model: string;
}

export interface CardListApi {
  cards: Array<BikeCardApi & { in_stock: number }>;
  /** SKUs of bikes in stock that have no card */
  missing: MissingCardApi[];
}

export interface MissingCardApi {
  model_version: string | null;
  brand: string;
  model: string | null;
  count: number;
  /** One of these bikes */
  motorcycle_id: string;
}

/** A bike's product code as it is printed on a delivery note: its SKU and its colour code, if it has one */
export const productCode = (c: { model_version: string | null; model_code: string | null }) =>
  `${c.model_version ?? ""}${c.model_code ?? ""}`;

/** Yamaha's codes: six characters for the model, then the colour, e.g. ABC100 + 010A. Any other code is all model. */
export function splitCode(text: string): { model_version: string | null; model_code: string | null } {
  const code = text.toUpperCase().replace(/\s+/g, "");
  const parts = /^([A-Z][A-Z0-9]{5})(\d{3}[A-Z])$/.exec(code);
  return parts ? { model_version: parts[1]!, model_code: parts[2]! } : { model_version: code || null, model_code: null };
}

/** What stock says of a bike nobody knows the model of; the same words as in the API */
export const UNKNOWN_MODEL = "ยังไม่ทราบรุ่น";

/** Why a bike in stock can't be sold yet, or null. An undefined price is one this user may not see. */
export function notForSale(bike: Pick<Motorcycle, "engineNumber" | "sellingPrice" | "model">): string | null {
  if (bike.model === UNKNOWN_MODEL) return "ยังไม่ทราบรุ่น เพิ่มรหัสรุ่นรถในคลังสินค้าก่อนขาย";
  if (!bike.engineNumber) return "ยังไม่มีเลขเครื่องยนต์ ใส่ในคลังสินค้าก่อนขาย";
  if (bike.sellingPrice === null) return "ยังไม่ตั้งราคาขาย";
  return null;
}
