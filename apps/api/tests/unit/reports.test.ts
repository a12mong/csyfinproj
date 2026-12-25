import { describe, expect, it } from "vitest";
import { asMoments, dayOf, longDate, monthOf, periodText, shortDate } from "../../src/modules/reports/format";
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
const print = (reports: Report[], printNow = false) => reportsHtml(reports, { shop, printNow, notices: [] });

describe("Days on a report", () => {
  it("takes the day in Thailand, not in UTC", () => {
    expect(dayOf(new Date("2026-12-24T17:00:00Z"))).toEqual(date("2026-12-25"));
    expect(dayOf(new Date("2026-12-24T16:59:59Z"))).toEqual(date("2026-12-24"));
    expect(asMoments(monthOf(date("2026-12-25")))).toEqual({
      gte: new Date("2026-11-30T17:00:00Z"),
      lt: new Date("2026-12-31T17:00:00Z"),
    });
  });

  it("writes them as the shop does, in either calendar", () => {
    expect(shortDate(date("2026-01-05"), true)).toBe("05/01/2569");
    expect(shortDate(date("2026-01-05"), false)).toBe("05/01/2026");
    expect(shortDate(null, true)).toBe("-");
    expect(longDate(date("2026-12-25"), true)).toBe("25 ธันวาคม 2569");
    expect(periodText({ from: date("2026-12-25"), to: date("2026-12-25") }, true)).toBe("ประจำวันที่ 25 ธันวาคม 2569");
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

  it("gives the summary a page of its own when the last one is full", () => {
    const summary = Array.from({ length: 8 }, (_, i) => ({ label: `ยอด ${i}`, value: "1" }));
    const full = splitIntoPages(sheet(lines(200)))[0]!.length;
    expect(splitIntoPages(sheet(lines(full)))).toHaveLength(1);
    expect(splitIntoPages(sheet(lines(full), { summary }))).toEqual([lines(full), []]);
  });
});

describe("reportsHtml", () => {
  it("numbers the pages of each report on its own and says when more follow", () => {
    const html = print([report([sheet(lines(80))]), report([sheet(lines(1))])]);
    expect(html.match(/หน้า \d+\/\d+/g)).toEqual(["หน้า 1/2", "หน้า 2/2", "หน้า 1/1"]);
    expect(html.match(/ยังมีหน้าต่อไป/g)).toHaveLength(1);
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

  it("opens the print dialog only when asked to", () => {
    expect(print([report([sheet([])])], true)).toContain("data-print-now");
    expect(print([report([sheet([])])])).not.toContain("data-print-now");
  });
});
