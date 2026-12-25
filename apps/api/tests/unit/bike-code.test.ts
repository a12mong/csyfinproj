import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { brandOf, codeFits, frameModel, parseBikeCode } from "../../src/modules/bike-receiving/bike-code";
import { differingCharacters, matchMisread, readAgain } from "../../src/modules/bike-receiving/misread";
import { parseDocumentText, settleModels } from "../../src/modules/grn/document-parser";

// Laid out like the label of a real motorcycle; the numbers are made up
const FRAME = "MLETS123111234567";
const LABEL = "26TS1230234567C";

describe("Barcodes on a motorcycle's label", () => {
  it("reads the lower barcode as the frame number", () => {
    expect(parseBikeCode(FRAME)).toEqual({ kind: "frame", chassis: FRAME });
    expect(parseBikeCode(`*${FRAME}*`)).toEqual({ kind: "frame", chassis: FRAME });
    expect(parseBikeCode(" mlets123 111234567 ")).toEqual({ kind: "frame", chassis: FRAME });
  });

  it("reads the upper barcode, and finds the same bike with it", () => {
    const code = parseBikeCode(LABEL)!;
    expect(code).toEqual({ kind: "label", model: "TS123", serial: "0234567" });
    expect(codeFits(code, FRAME)).toBe(true);
    expect(codeFits(code, "MLETS123111234568")).toBe(false);
    expect(codeFits(code, "MLEAB456111234567")).toBe(false);
  });

  it("refuses an upper barcode whose check character is wrong", () => {
    expect(parseBikeCode("26TS1230234577C")).toBeNull();
    expect(parseBikeCode("26TS1230234567A")).toBeNull();
  });

  it("refuses other barcodes", () => {
    for (const other of ["8850999320014", "XYZ1", "ABCD-010C", "", "MLETS12311123456", "MLETS123I11234567"]) {
      expect(parseBikeCode(other)).toBeNull();
    }
  });

  it("finds the one frame number inside a longer code", () => {
    expect(parseBikeCode(`https://x.example/?f=${FRAME}&c=XYZ1`)).toEqual({ kind: "frame", chassis: FRAME });
    expect(parseBikeCode(`${FRAME};MLETS123111234568`)).toBeNull();
  });

  it("groups models", () => {
    expect(frameModel(FRAME)).toBe("MLETS123");
  });

  it("takes the frame numbers of other makers, and knows their brands", () => {
    for (const [frame, brand] of [["MLHXY1234T5000001", "Honda"], ["MH3AB12C111000001", "Yamaha"], ["ZZZAB12C111000001", "Yamaha"]]) {
      expect(parseBikeCode(frame!)).toEqual({ kind: "frame", chassis: frame });
      expect(brandOf(frame!)).toBe(brand);
    }
  });

  it("has the same copy in the web app", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    expect(read("../../../web/src/lib/bike-code.ts")).toBe(read("../../src/modules/bike-receiving/bike-code.ts"));
  });
});

describe("Numbers read wrongly from a photo", () => {
  const f = (serial: string) => `MLETS123111${serial}`;
  const pairs = (read: string[], real: string[]) => Object.fromEntries(matchMisread(read.map(f), real.map(f)));

  it("counts differing characters", () => {
    expect(differingCharacters(f("000005"), f("000007"))).toBe(1);
    expect(differingCharacters("ABC", "ABCD")).toBe(Infinity);
  });

  it("finds the bike a wrong number belongs to", () => {
    expect(pairs(["234587", "200000"], ["234567", "911111"])).toEqual({ [f("234587")]: f("234567") });
    expect(pairs(["234999"], ["234567"])).toEqual({}); // too far off
  });

  it("doesn't choose between two bikes that are equally close", () => {
    expect(pairs(["234569"], ["234567", "234568"])).toEqual({});
  });

  it("takes the closest first, which leaves one candidate for the others", () => {
    // The second is two digits from both bikes, until the first has taken one of them
    expect(pairs(["234577", "234598"], ["234567", "234568"])).toEqual({
      [f("234577")]: f("234567"),
      [f("234598")]: f("234568"),
    });
  });
});

describe("A page photographed twice", () => {
  const f = (serial: string) => `MLETS123111${serial}`;
  it("doesn't list a bike twice when its number is read differently", () => {
    expect([...readAgain([f("234567"), f("234588")], [f("234567"), f("234568")])]).toEqual([f("234588")]);
  });

  it("keeps the bikes of another page, however close their numbers are", () => {
    expect([...readAgain([f("234569"), f("234570")], [f("234567"), f("234568")])]).toEqual([]);
  });
});

describe("Lists of motorcycles", () => {
  it("reads frame numbers that stand alone, with the engine number in a column of its own or missing", () => {
    const { bikes, document_type } = parseDocumentText(
      ["1 TESTER XY1200 010A ดำ MLEAB456111000001 E00AA-000001", "2 TESTER XY1200 010B แดง MLEAB456111000002"].join("\n")
    );
    expect(document_type).toBe("motorcycle");
    expect(bikes.map((b) => [b.chassis_number, b.engine_number])).toEqual([
      ["MLEAB456111000001", "E00AA-000001"],
      ["MLEAB456111000002", ""],
    ]);
  });

  it("repairs colours whose Thai letters come out of a photo or PDF in pieces", () => {
    const read = (color: string) => parseDocumentText(`1 TESTER XY1200 010A ${color} MH3AB12C111000001`).bikes[0]!.color;
    expect(["ดา", "ขาว-ดา", "นาเงิน", "น้้าเงิน-เทา", "นำตาล", "แดง"].map(read)).toEqual([
      "ดำ", "ขาว-ดำ", "น้ำเงิน", "น้ำเงิน-เทา", "น้ำตาล", "แดง",
    ]);
  });

  it("lets the lines of one model correct each other", () => {
    const line = (serial: string, version: string | null, description: string, code = "010A", color = "ดำ") => ({
      description,
      model_version: version,
      model_code: code,
      color,
      chassis_number: `MLEAB456111${serial}`,
      engine_number: "",
      unit_cost: 40200,
      check: [],
    });
    const misread = () => false;
    const lines = [
      line("000001", "XY1200", "TESTER : Electric/Disc/SW (UBS)"),
      line("000003", null, "7 TESTER : Electric/Disc/SW (UBS) XY1200 010 4", "0108", "แดง"),
      line("000004", "XY200", "a 8 TESTER: Electric/Disc/SW (UBS)", "0106", "ขาว"),
      line("000005", "XY1200", "TESTER : Electric/Disc/SW (UBS)"),
    ];
    const settled = settleModels(lines, misread);
    expect(new Set(settled.map((b) => b.model_version))).toEqual(new Set(["XY1200"]));
    expect(new Set(settled.map((b) => b.description))).toEqual(new Set(["TESTER : Electric/Disc/SW (UBS)"]));
    // 8 can only be a B; 6 could be several letters, so it is left out
    expect(settled.map((b) => b.model_code)).toEqual(["010A", "010B", null, "010A"]);
    // The code says which colour it is, so bikes of one colour have one code
    const black = lines.map((l) => ({ ...l, color: "ดำ" }));
    expect(new Set(settleModels(black, misread).map((b) => b.model_code))).toEqual(new Set(["010A"]));
  });
});
