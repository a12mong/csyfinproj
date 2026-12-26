// A motorcycle is always shown with the same four things, in the same order and
// never one without the others: its model, its colour, its frame number and its
// engine number. Every answer, paper and report that names one takes them from here.
// The web has the same in components/Bike.tsx.

/** What to select of a motorcycle that is going to be shown */
export const BIKE_FIELDS = {
  brand: true,
  model: true,
  modelVersion: true,
  color: true,
  chassisNumber: true,
  engineNumber: true,
} as const;

export interface BikeFields {
  brand: string;
  model: string;
  /** The supplier's code of the model, the shop's SKU */
  modelVersion: string | null;
  color: string;
  chassisNumber: string;
  /** Null until it is read off the bike or its purchase tax invoice */
  engineNumber: string | null;
}

/** Labels of the four, in their order */
export const BIKE_LABELS = ["แบบ/รุ่นรถ", "สี", "หมายเลขตัวถัง", "หมายเลขเครื่อง"] as const;

export const bikeName = (b: Pick<BikeFields, "brand" | "model">) => `${b.brand} ${b.model}`;

/** One text for each label. A number that is not known yet shows as a dash. */
export const bikeCells = (b: BikeFields, name = bikeName(b)): [string, string, string, string] => [
  name,
  b.color,
  b.chassisNumber,
  b.engineNumber ?? "-",
];

/** Model and colour, for the first line on a receipt */
export const bikeAndColor = (b: BikeFields) => `${bikeName(b)} สี${b.color}`;
/** Both numbers, for the line below */
export const bikeNumbers = (b: BikeFields) => `เลขตัวถัง ${b.chassisNumber} · เลขเครื่อง ${b.engineNumber ?? "-"}`;
/** All four in one text */
export const bikeText = (b: BikeFields) => `${bikeAndColor(b)} · ${bikeNumbers(b)}`;

/** Where a search text is part of either number: staff read out whichever they can see */
export const bikeNumberHas = (q: string) => ({
  OR: [{ chassisNumber: { contains: q } }, { engineNumber: { contains: q } }],
});

/** A motorcycle inside an answer in snake_case */
export const bikeAnswer = (b: BikeFields & { id: string }) => ({
  id: b.id,
  name: bikeName(b),
  model_version: b.modelVersion,
  color: b.color,
  chassis_number: b.chassisNumber,
  engine_number: b.engineNumber,
});
