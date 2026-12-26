import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { searchOptions } from "../../../web/src/lib/options";

const WEB = join(__dirname, "../../../web/src");

describe("Select boxes in the web app", () => {
  const texts = ["เงินสด", "โอนธนาคาร", "สลิปจากแชท LINE", "สมชาย ใจดี — งวดที่ 3 — ค้าง ฿2,500", "สมหญิง ใจดี — งวดที่ 12 — ค้าง ฿1,250", "ค่าน้ำมัน"];
  const options = texts.map((text) => ({ value: text, text, disabled: false }));
  const found = (query: string) => searchOptions(options, query).map((o) => texts.indexOf(o.text));

  it("find what is typed: any part, several words in any order, amounts without the comma", () => {
    expect(found("")).toEqual([0, 1, 2, 3, 4, 5]);
    expect(found("ธนา")).toEqual([1]);
    expect(found(" line ")).toEqual([2]);
    expect(found("ใจดี")).toEqual([3, 4]);
    expect(found("2500 สมชาย")).toEqual([3]);
    expect(found("1,250")).toEqual([4]);
    expect(found("สมชาย 1250")).toEqual([]);
    // Some keyboards write "ำ" as two characters
    expect(found("ค่าน้\u0E4D\u0E32มัน")).toEqual([5]);
  });

  it("are all our own, which can be searched", () => {
    const files = readdirSync(WEB, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".tsx"));
    const native = files.filter((name) => /<select\b/.test(readFileSync(join(WEB, name), "utf8")));
    expect(native).toEqual([join("components", "Select.tsx")]);
  });
});
