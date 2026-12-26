// A motorcycle is always shown with the same four things, in the same order and
// never one without the others: its model, its colour, its frame number and its
// engine number. Screens draw it with components/Bike.tsx; the papers and reports
// have the same in the API's lib/bike.ts.

export const BIKE_LABELS = ["แบบ/รุ่นรถ", "สี", "หมายเลขตัวถัง", "หมายเลขเครื่อง"] as const;

/**
 * A motorcycle in any of the API's answers. The engine number may be null, but an
 * answer that leaves it out does not fit: the API has to send it first.
 */
export type BikeLike =
  | {
      brand: string;
      model: string;
      /** The supplier's code of the model, the shop's SKU */
      modelVersion?: string | null;
      color?: string | null;
      chassisNumber: string;
      engineNumber: string | null;
    }
  | ({
      model_version?: string | null;
      color: string | null;
      chassis_number: string;
      engine_number: string | null;
    } & ({ name: string } | { brand: string; model: string | null }));

export interface BikeFacts {
  name: string;
  version: string | null;
  color: string;
  frame: string;
  /** Null until it is read off the bike or its purchase tax invoice */
  engine: string | null;
}

export function bikeFacts(bike: BikeLike): BikeFacts {
  const name = "name" in bike ? bike.name : bike.model ? `${bike.brand} ${bike.model}` : "ยังไม่ทราบรุ่น";
  const color = bike.color || "ไม่ระบุสี";
  return "chassisNumber" in bike
    ? { name, version: bike.modelVersion || null, color, frame: bike.chassisNumber, engine: bike.engineNumber }
    : { name, version: bike.model_version || null, color, frame: bike.chassis_number, engine: bike.engine_number };
}

/** All four in one text, where only plain text can stand, e.g. a question to confirm. */
export function bikeText(bike: BikeLike): string {
  const { name, color, frame, engine } = bikeFacts(bike);
  return `${name} สี ${color} เลขตัวถัง ${frame} เลขเครื่อง ${engine ?? "ยังไม่มี"}`;
}
