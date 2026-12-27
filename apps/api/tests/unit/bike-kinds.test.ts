import { describe, expect, it } from "vitest";
import { FIELDS, kindsOf, settleBikes, type Field, type KnownBike, type Settling } from "../../src/modules/grn/bike-kinds";
import type { SeenBike } from "../../src/modules/grn/document-parser";

// Made-up models. Their frame numbers start MLETS123111 and MLETS567111
const START = "MLETS123111";
const stock = (serial: number, extra: Partial<KnownBike> = {}): KnownBike => ({
  chassis_number: `${START}${200000 + serial}`,
  engine_number: `T35NE-01${2000 + serial}`,
  model_version: "TS6300",
  model_code: "010A",
  color: "ดำ",
  ...extra,
});
const KNOWN = kindsOf([stock(1), stock(2), stock(3, { model_code: "010B", color: "แดง" })]);

const saw = (frame: string, engine = "", version: string | null = null, code: string | null = null, color: string | null = null): SeenBike => ({
  chassis_number: frame, engine_number: engine, model_version: version, model_code: code, color,
});
/** A bike as the readings of a photo give it: the first one stands for what they agreed on */
const read = (...seen: SeenBike[]): Settling => ({ ...seen[0]!, engine_number: seen[0]!.engine_number || null, seen, settled: new Set<Field>() });
const times = (n: number, one: SeenBike) => Array.from({ length: n }, () => one);
const answer = (bike: Settling, values: Partial<Record<Field, string>>): Settling => ({
  ...bike, ...values, settled: new Set([...bike.settled, ...(Object.keys(values) as Field[])]),
});

describe("Bikes read from a photo of a delivery note", () => {
  it("corrects the parts that belong to the model, and asks nothing when the serial numbers are clear", () => {
    const [bike] = settleBikes([read(...times(5, saw(`${START}234567`, "TS5NE-012341", "TSG300", "010A", "ดำ")))], KNOWN);
    expect(bike).toMatchObject({
      chassis_number: `${START}234567`, engine_number: "T35NE-012341", model_version: "TS6300", model_code: "010A", color: "ดำ", doubtful: [],
    });
  });

  it("asks only for the numbers that the readings disagree on", () => {
    const [bike] = settleBikes(
      [read(saw(`${START}234567`, "T35NE-012341", "TS6300", "010A", "ดำ"), ...times(2, saw(`${START}234567`, "T35NE-012347")), ...times(2, saw(`${START}234587`, "T35NE-012341")))],
      KNOWN
    );
    expect(bike!.doubtful).toEqual(["chassis_number", "engine_number"]);
  });

  it("completes a line that is printed over a line of the table", () => {
    // The tops of the letters are gone, and the product code can't be read at all
    const over = read(...times(4, saw("MLETS1Z3111234567", "", null, null, "แดง")));
    const plain = read(...times(4, saw(`${START}234568`, "T35NE-012342", "TS6300", "010A", "ดำ")));
    const [bike] = settleBikes([over, plain], KNOWN);
    expect(bike).toMatchObject({ chassis_number: `${START}234567`, model_version: "TS6300", model_code: "010B", color: "แดง", engine_number: null });
    expect(bike!.doubtful).toEqual(["engine_number"]);
  });

  it("finds the serial number behind a start that was read with a character too many", () => {
    const wide = { ...saw(""), frame_text: "MLETS1Z23111234567" };
    const [bike] = settleBikes([read(saw("MLETS1Z2311123456"), wide, wide)], KNOWN);
    expect(bike!.chassis_number).toBe(`${START}234567`);
    expect(bike!.doubtful).toContain("chassis_number");
  });

  it("asks about a model the shop doesn't know for one bike only, and uses the answer for the others", () => {
    const seen = (n: number) => read(...times(5, saw(`MLETS567111${234560 + n}`, `E3SNE-01234${n}`, "TSS500", "010A", "ดำ")));
    const bikes = [1, 2, 3].map(seen);
    const first = settleBikes(bikes, KNOWN);
    expect(first.map((b) => b.doubtful)).toEqual([["chassis_number", "engine_number", "model_version"], [], []]);

    // Staff correct the first one; each question is answered by itself
    const code = settleBikes([answer(bikes[0]!, { model_version: "TS5500", model_code: "010A" }), ...bikes.slice(1)], KNOWN);
    expect(code[0]!.doubtful).toEqual(["chassis_number", "engine_number"]);
    const all = settleBikes(
      [answer(bikes[0]!, { model_version: "TS5500", model_code: "010A", chassis_number: "MLETS567111234561", engine_number: "E35NE-012341" }), ...bikes.slice(1)],
      KNOWN
    );
    expect(all.flatMap((b) => b.doubtful)).toEqual([]);
    expect(all.map((b) => [b.engine_number, b.model_version])).toEqual([
      ["E35NE-012341", "TS5500"], ["E35NE-012342", "TS5500"], ["E35NE-012343", "TS5500"],
    ]);
  });

  it("asks about a new SKU rather than making it the one the shop knows", () => {
    const bikes = [1, 2].map((n) => read(...times(4, saw(`${START}23456${n}`, `T35NE-01234${n}`, "TS6500", "010A", "ดำ"))));
    const settled = settleBikes(bikes, KNOWN);
    expect(settled.map((b) => b.model_version)).toEqual(["TS6500", "TS6500"]);
    expect(settled.map((b) => b.doubtful)).toEqual([["model_version"], []]);
  });

  it("leaves a frame number that starts otherwise as it is: it may be the next model year", () => {
    const [bike] = settleBikes([read(...times(5, saw("MLETS123411234567", "T35NE-012341", "TS6300", "010A", "ดำ")))], KNOWN);
    expect(bike!.chassis_number).toBe("MLETS123411234567");
    expect(bike!.doubtful).toContain("chassis_number");
  });

  it("guesses a start that something covers from the bikes beside it, and asks", () => {
    const covered = read(saw("MLE49T29411234569"), saw("MLETS1Z9411234569"), saw("MLL4ST2J111234569"));
    const beside = read(...times(4, saw("MLETS567111234560", "T46NE-012340", "TS5500", "010A", "ดำ")));
    const other = read(...times(4, saw("MLETS123111234568", "T35NE-012342", "TS1200", "010A", "ดำ")));
    const [bike] = settleBikes([covered, beside, other], []);
    expect(bike!.chassis_number).toBe("MLETS123111234569");
    expect(bike!.doubtful).toContain("chassis_number");
  });

  it("asks when a serial number stands out from those that came with it by a digit that is easily misread", () => {
    const bikes = [1, 2, 3, 4].map((n) => read(...times(5, saw(`${START}${n === 3 ? "07" : "01"}066${n}`, `T35NE-01234${n}`, "TS6300", "010A", "ดำ"))));
    expect(settleBikes(bikes, KNOWN).map((b) => b.doubtful)).toEqual([[], [], ["chassis_number"], []]);
  });

  it("takes a colour as the paper has it when the shop calls it otherwise", () => {
    const known = kindsOf([stock(1, { color: "ดำด้าน" })]);
    const plain = read(...times(4, saw(`${START}234567`, "T35NE-012341", "TS6300", "010A", "ดำ")));
    expect(settleBikes([plain], known)[0]).toMatchObject({ color: "ดำ", model_code: "010A", doubtful: [] });
    // Hardly readable: then someone has to look
    const faint = read(...times(4, saw(`${START}234567`, "T35NE-012341", "TS6300", "010A")), saw(`${START}234567`, "", null, null, "แดง"));
    expect(settleBikes([faint], known)[0]!.doubtful).toEqual(["color"]);
  });

  it("asks about two bikes with one engine number", () => {
    const bikes = [1, 2].map((n) => read(...times(5, saw(`${START}23456${n}`, "T35NE-012341", "TS6300", "010A", "ดำ"))));
    expect(settleBikes(bikes, KNOWN).map((b) => b.doubtful)).toEqual([["engine_number"], ["engine_number"]]);
  });

  it("never touches what a person or a label settled", () => {
    const bike = answer(read(...times(5, saw(`${START}234567`, "T35NE-012341", "TS6300", "010A", "ดำ"))), {
      chassis_number: "MLETS999111000001", engine_number: "X1", model_version: "OTHER", model_code: "999Z", color: "เงิน",
    });
    expect(settleBikes([bike], KNOWN)[0]).toMatchObject({
      chassis_number: "MLETS999111000001", engine_number: "X1", model_version: "OTHER", model_code: "999Z", color: "เงิน", doubtful: [],
    });
  });

  it("learns nothing from an SKU that was read wrongly once and went into stock", () => {
    const kinds = kindsOf([...Array.from({ length: 8 }, (_, i) => stock(i)), stock(9, { model_version: "TSG300" })]);
    expect(kinds.map((k) => k.version)).toEqual(["TS6300"]);
    expect(kinds[0]!.engine).toEqual({ prefix: "T35NE", digits: 6 });
    // Two that differ by a digit are two SKUs
    expect(kindsOf([...Array.from({ length: 8 }, (_, i) => stock(i)), stock(9, { model_version: "TS6400" })])).toHaveLength(2);
  });

  it("knows a new SKU by its item card", () => {
    const bikes = [1, 2].map((n) => read(...times(4, saw(`MLETS56711123456${n}`, `T46NE-01234${n}`, "TS7700", "010A", "ดำ"))));
    expect(settleBikes(bikes, [], ["TS7700"])[0]!.doubtful).toEqual(["chassis_number", "engine_number"]);
    expect(FIELDS).toContain("model_version");
  });
});
