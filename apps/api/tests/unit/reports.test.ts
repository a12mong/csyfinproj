import { describe, expect, it } from "vitest";
import { BUDDHIST_DATES, CE_DATES } from "../../src/lib/dates";
import { scopeCss } from "../../src/lib/html";
import { widthOf } from "../../src/lib/text-lines";
import { asMoments, count, dayOf, money, monthOf, periodText } from "../../src/modules/reports/format";
import { reportsHtml, splitIntoPages } from "../../src/modules/reports/print";
import type { Report, Row, Sheet } from "../../src/modules/reports/report";

const shop = { name: "ร้าน <ทดสอบ>", short_name: "ทดสอบ", branch: "สำนักงานใหญ่", tax_id: "0", address: "-", phone: "-" };
const date = (s: string) => new Date(`${s}T00:00:00.000Z`);
const line = (n: number): Row => ({ kind: "line", cells: [String(n), "รายการ"] });
const lines = (n: number) => Array.from({ length: n }, (_, i) => line(i + 1));

const sheet = (rows: Row[], extra: Partial<Sheet> = {}): Sheet => ({
  title: "รายงานทดสอบ",
  period: "วันนี้",
  orientation: "portrait",
  columns: [
    { label: "ลำดับ", width: 20, align: "right" },
    { label: "รายการ", width: 100 },
  ],
  rows,
  empty: "ไม่มีรายการ",
  ...extra,
});
const report = (sheets: Sheet[], checks: string[] = []): Report => ({ key: "sales_vat", title: "รายงานทดสอบ", sheets, checks });
const print = (reports: Report[], printNow = false) => reportsHtml(reports, { shop, dates: CE_DATES, printNow, notices: [] });

describe("Figures on a report", () => {
  it("writes a zero without a minus", () => {
    expect([count(-0), count(0), count(-1200)]).toEqual(["0", "0", "-1,200"]);
    expect([money(-0), money(-0.001), money(-0.01), money(null)]).toEqual(["0.00", "0.00", "-0.01", "-"]);
  });
});

describe("Days on a report", () => {
  it("takes the day in Thailand, not in UTC", () => {
    expect(dayOf(new Date("2026-12-24T17:00:00Z"))).toEqual(date("2026-12-25"));
    expect(dayOf(new Date("2026-12-24T16:59:59Z"))).toEqual(date("2026-12-24"));
    expect(asMoments(monthOf(date("2026-12-25")))).toEqual({
      gte: new Date("2026-11-30T17:00:00Z"),
      lt: new Date("2026-12-31T17:00:00Z"),
    });
  });

  it("names one day, or the first and the last", () => {
    expect(periodText({ from: date("2026-12-25"), to: date("2026-12-25") }, CE_DATES)).toBe("ประจำวันที่ 25/12/2026");
    expect(periodText({ from: date("2026-12-01"), to: date("2026-12-25") }, CE_DATES)).toBe("วันที่ 01/12/2026 ถึง 25/12/2026");
    expect(periodText({ from: date("2026-12-01"), to: date("2026-12-25") }, BUDDHIST_DATES)).toBe("วันที่ 01/12/2569 ถึง 25/12/2569");
  });
});

describe("splitIntoPages", () => {
  it("keeps every row once and in order", () => {
    const pages = splitIntoPages(sheet(lines(200)));
    expect(pages.length).toBeGreaterThan(3);
    expect(pages.flat()).toEqual(lines(200));
  });

  it("repeats a group's heading where its lines go on, and never leaves a heading alone at the foot", () => {
    const group = (text: string): Row => ({ kind: "group", text });
    const total: Row = { kind: "total", label: "รวม", cells: ["1"] };
    for (let before = 30; before < 60; before++) {
      const pages = splitIntoPages(sheet([group("A"), ...lines(before), total, group("B"), ...lines(5), total]));
      for (const page of pages) expect(page.at(-1)?.kind).not.toBe("group");
    }
    const [, second] = splitIntoPages(sheet([group("A"), ...lines(90), total]));
    expect(second![0]).toEqual(group("A (ต่อ)"));
  });

  it("never starts a page with a total", () => {
    const total: Row = { kind: "total", label: "รวม", cells: ["1"] };
    for (let n = 30; n < 60; n++) {
      const rows = [...lines(n), total, total];
      const pages = splitIntoPages(sheet(rows));
      expect(pages.flat()).toEqual(rows);
      for (const page of pages) expect(page[0]!.kind).toBe("line");
    }
  });

  it("keeps room for the summary on every page, so that all of them look the same", () => {
    const summary = Array.from({ length: 8 }, (_, i) => ({ label: `ยอด ${i}`, value: "1" }));
    const perPage = (extra: Partial<Sheet>) => splitIntoPages(sheet(lines(200), extra)).slice(0, -1).map((page) => page.length);
    const [plain, summed] = [perPage({}), perPage({ summary })];
    expect(new Set(plain).size).toBe(1);
    expect(new Set(summed).size).toBe(1);
    expect(summed[0]).toBeLessThan(plain[0]!);
  });
});

describe("reportsHtml", () => {
  it("numbers the pages of each report on its own and says when more follow", () => {
    const html = print([report([sheet(lines(80))]), report([sheet(lines(1))])]);
    expect(html.match(/หน้า \d+\/\d+/g)).toEqual(["หน้า 1/2", "หน้า 2/2", "หน้า 1/1"]);
    expect(html.match(/ยังมีหน้าต่อไป/g)).toHaveLength(1);
  });

  it("never changes the columns: a figure too long for its own gets smaller letters", () => {
    const columns = [
      { label: "รายการ", width: 150 },
      { label: "ยอด", width: 20, align: "right" as const },
    ];
    const html = (amount: string) => print([report([sheet([{ kind: "total", label: "รวม", cells: [amount] }], { columns })])]);
    const widths = (page: string) => page.match(/<col style="width:[\d.]+mm">/g);
    const [short, long] = [html("1.00"), html("112,757,900.00")];
    expect(widths(short)).toHaveLength(2);
    expect(widths(long)).toEqual(widths(short));
    expect(short).toContain('<td class="right">1.00</td>');
    // Without a height of its own, or its row would be taller than the page has room for
    expect(long).toMatch(/<td class="right"><span style="font-size:[\d.]+mm;line-height:0">112,757,900\.00<\/span><\/td>/);
  });

  it("breaks a cell where it says so, and counts both lines", () => {
    const two = Array.from({ length: 60 }, (_, i): Row => ({ kind: "line", cells: [String(i), "26/12/2026\nขายสด"] }));
    expect(print([report([sheet(two)])])).toContain("26/12/2026<br>ขายสด");
    expect(splitIntoPages(sheet(two)).length).toBeGreaterThan(splitIntoPages(sheet(lines(60))).length);
  });

  it("puts every part of a sheet in the same place on each page", () => {
    const html = print([report([sheet(lines(150), { summary: [{ label: "ยอดปิด", value: "9" }], footnotes: ["หมายเหตุ"] })])]);
    const pages = html.split("<section").slice(1);
    expect(pages.length).toBeGreaterThan(2);
    const places = pages.map((page) => page.match(/style="top:[^"]+"/g)!.join());
    expect(new Set(places).size).toBe(1);
    // What closes the report is on the last page only
    expect(pages.map((page) => page.includes("ยอดปิด") && page.includes("หมายเหตุ"))).toEqual(pages.map((_, i) => i === pages.length - 1));
  });

  it("goes on to the next line with a note wider than the paper, and keeps room for it", () => {
    const long = "กำไรขั้นต้น = ราคาขายรถรวม VAT หักราคาทุนรวม VAT บวกค่าคอมมิชชันและมัดจำที่ร้านเก็บไว้ หักรายจ่าย ไม่นับเงินเข้าธนาคาร เงินมัดจำและเงินฝากของลูกค้า และเงินคืนลูกค้า";
    const html = (note: string) => print([report([sheet(lines(1), { footnotes: [note] })])]);
    const printed = html(long).match(/<p class="note">(.+?)<\/p>/)![1]!.split("<br>");
    expect(printed.length).toBeGreaterThan(1);
    expect(printed.join("").replace(/\s/g, "")).toBe(long.replace(/\s/g, ""));
    // 190 mm between the margins, in letters of 8.5 points
    for (const text of printed) expect(widthOf(text, { size: 3 })).toBeLessThanOrEqual(190);
    const closingFrom = (page: string) => Number(page.match(/class="closing" style="top:([\d.]+)mm/)![1]);
    expect(closingFrom(html("สั้น")) - closingFrom(html(long))).toBeCloseTo((printed.length - 1) * 4.5);
  });

  it("escapes names and shows checks on screen only", () => {
    const html = print([report([sheet([{ kind: "line", cells: ["1", "<img src=x>"] }])], ["ตรวจ <b>ยอด</b>"])]);
    expect(html).toContain("ร้าน &lt;ทดสอบ&gt;");
    expect(html).not.toContain("<img");
    const bar = html.slice(html.indexOf('class="bar no-print"'), html.indexOf("<section"));
    expect(bar).toContain("ตรวจ &lt;b&gt;ยอด");
  });

  it("wastes no page on an empty sheet, unless the report has nothing at all", () => {
    const empty = sheet([], { empty: "ไม่มีรถ" });
    expect(print([report([empty, sheet(lines(1))])])).not.toContain("ไม่มีรถ");
    expect(print([report([empty, sheet([], { empty: "ไม่มีอะไหล่" })])]).match(/<section/g)).toHaveLength(1);
  });

  it("puts documents on sheets behind the reports, each with rules of their own", () => {
    const html = reportsHtml([report([sheet(lines(1))])], {
      shop,
      dates: CE_DATES,
      printNow: false,
      notices: [],
      papers: ['<div class="sheet">ใบที่หนึ่ง</div>', '<div class="sheet">ใบที่สอง</div>'],
    });
    expect(html.indexOf("รายงานทดสอบ</h2>")).toBeLessThan(html.indexOf("ใบที่หนึ่ง"));
    const style = html.match(/<style>([\s\S]*?)<\/style>/)![1]!;
    // Both have a .sheet and a .list, laid out differently
    for (const rule of [".reports .sheet{", ".papers .sheet{", ".reports .list{", ".papers .list{"]) expect(style).toContain(rule);
    expect(style).not.toMatch(/(^|[},])\s*\.(sheet|list)\b/);
  });

  it("opens the print dialog only when asked to", () => {
    expect(print([report([sheet([])])], true)).toContain("data-print-now");
    expect(print([report([sheet([])])])).not.toContain("data-print-now");
  });
});

describe("scopeCss", () => {
  it("keeps rules inside one part of a page, also those in a media query", () => {
    const css = `/* a { b } */ @page { size: A4; } body { margin: 0; } h1, .a > .b { color: red; }
      @media print { .a { top: 0; } @supports (x: y) { body { zoom: .9; } } }`;
    expect(scopeCss(css, ".x").replace(/\s+/g, " ")).toBe(
      "@page{ size: A4; }.x{ margin: 0; }.x h1,.x .a > .b{ color: red; }@media print{.x .a{ top: 0; }@supports (x: y){.x{ zoom: .9; }}}"
    );
    expect(() => scopeCss(".a { color: red;", ".x")).toThrow();
  });
});
