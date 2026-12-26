import { describe, expect, it } from "vitest";
import { fontFile, SARABUN_CSS } from "../../src/lib/fonts";
import { printPage, splitIntoPages, type Cell, type Column, type PaperParts } from "../../src/lib/print-page";
import { DEFAULT_SHOP } from "../../src/lib/shop";
import { breakLines, fitLines, widthOf } from "../../src/lib/text-lines";

const FONT = { size: 3.5 };

describe("Lines of text", () => {
  it("are no wider than their place and lose nothing", () => {
    const texts = [
      "ยอดจัดไฟแนนซ์จาก บริษัท ตัวอย่างลีสซิ่ง จำกัด (สำนักงานใหญ่) ค่ารถจักรยานยนต์ YAMAHA GRAND FILANO HYBRID",
      "คำที่ยาวมากไม่มีเว้นวรรค".repeat(8),
      "MLE00000000100000".repeat(6),
    ];
    for (const text of texts) {
      for (const width of [20, 45, 110]) {
        const lines = breakLines(text, width, FONT);
        expect(lines.join("").replace(/ /g, "")).toBe(text.replace(/ /g, ""));
        for (const line of lines) expect(widthOf(line, FONT)).toBeLessThanOrEqual(width);
      }
    }
    expect(breakLines("  ", 20, FONT)).toEqual([""]);
  });

  it("break between Thai words, and keep signs with the word they belong to", () => {
    expect(breakLines("ค่ารถจักรยานยนต์ (สีแดง)", 20, FONT)).toEqual(["ค่ารถ", "จักรยานยนต์", "(สีแดง)"]);
    // Marks above and below a letter take no width
    expect(widthOf("ที่นี่", FONT)).toBe(widthOf("ทน", FONT));
  });

  it("get smaller where the place can't grow", () => {
    expect(fitLines("ชื่อสั้น", 60, 1, FONT)).toEqual({ lines: ["ชื่อสั้น"], scale: 1 });
    const long = "ห้างหุ้นส่วนจำกัด ชื่อร้านที่ยาวเป็นพิเศษ สาขาตัวอย่าง";
    const { lines, scale } = fitLines(long, 60, 1, FONT);
    expect(scale).toBeLessThan(1);
    expect(lines.join(" ").replace(/ /g, "")).toBe(long.replace(/ /g, ""));
    expect(fitLines("ยาว ".repeat(500), 60, 1, FONT)).toMatchObject({ scale: 0.5, lines: { length: 2 } });
  });
});

const COLUMNS: Column[] = [
  { label: "ที่", width: 10 },
  { label: "รายการ", width: 148 },
  { label: "บาท", width: 32, align: "right" },
];
const parts = (rows: Cell[][], more: Partial<PaperParts> = {}): PaperParts => ({
  title: "ใบทดสอบ",
  facts: ["เลขที่ <1>", "วันที่ 1"],
  party: { role: "ลูกค้า", name: "ก & ข", address: "1 ถนนทดสอบ", facts: ["โทร. 1"] },
  columns: COLUMNS,
  rows,
  notes: ["(หนึ่งบาทถ้วน)"],
  sums: [["ยอดรวม", 1234.5]],
  signatures: [["ผู้จ่ายเงิน"], ["ผู้รับเงิน", "ผู้รับ <b>"]],
  ...more,
});
const rowsOf = (n: number): Cell[][] => Array.from({ length: n }, (_, i) => [String(i + 1), `รายการที่ ${i + 1}`, "1.00"]);
const count = (html: string, text: string) => html.split(text).length - 1;
/** The papers of the page, as the text on them */
const papersOf = (html: string) =>
  html.split('<section class="paper">').slice(1).map((paper) => paper.split("</section>")[0]!.replace(/<[^>]*>/g, "\n"));

describe("Papers with an original and a copy", () => {
  it("take one sheet up to nine lines, and go on to the next with the page number", () => {
    for (const [lines, pages] of [[1, 1], [9, 1], [10, 2], [18, 2], [30, 4]] as const) {
      const html = printPage(DEFAULT_SHOP, parts(rowsOf(lines)));
      expect(count(html, 'class="sheet"'), `${lines} lines`).toBe(pages);
      const papers = papersOf(html);
      expect(papers).toHaveLength(pages * 2);
      papers.forEach((paper, i) => {
        const page = Math.floor(i / 2) + 1;
        // Each sheet has the same page of both
        expect(paper).toContain(i % 2 === 0 ? "ต้นฉบับ" : "สำเนา");
        if (pages === 1) expect(paper).not.toContain("หน้า 1/1");
        else expect(paper).toContain(`หน้า ${page}/${pages}`);
        // Heading, customer and signatures on all of them, the totals on the last
        for (const text of [DEFAULT_SHOP.name, "เลขที่ &lt;1&gt;", "ก &amp; ข", "ผู้จ่ายเงิน", "(ผู้รับ &lt;b&gt;)"]) expect(paper).toContain(text);
        for (const text of ["1,234.50", "(หนึ่งบาทถ้วน)"]) expect(paper.includes(text)).toBe(page === pages);
        expect(paper.includes("ยังมีหน้าต่อไป")).toBe(page < pages);
      });
      for (let i = 1; i <= lines; i++) expect(count(html, `<div>รายการที่ ${i}</div>`)).toBe(2);
    }
  });

  it("have a sheet each when chosen, with more lines on it", () => {
    const html = printPage(DEFAULT_SHOP, parts(rowsOf(40), { copies: "separate" }));
    expect(count(html, 'class="sheet full"')).toBe(4);
    expect(papersOf(html).map((p) => /ต้นฉบับ|สำเนา/.exec(p)![0] + /หน้า (\S+)/.exec(p)![1])).toEqual(["ต้นฉบับ1/2", "ต้นฉบับ2/2", "สำเนา1/2", "สำเนา2/2"]);
    expect(html).toContain('href="?copies=together"');
    expect(printPage(DEFAULT_SHOP, parts(rowsOf(1)))).not.toContain("?copies=");
  });

  it("split only a row that is longer than a page", () => {
    const details = Array.from({ length: 20 }, (_, i) => `รายละเอียด ${i + 1}.`);
    const pages = splitIntoPages([["1", "สั้น", "1.00"], ["2", { text: "ยาว", details }, "2.00"], ["3", "ท้าย", "3.00"]], COLUMNS, 50);
    expect(pages[0]).toHaveLength(1);
    const all = pages.flat().join("");
    for (const text of [...details, "2.00", "ท้าย"]) expect(count(all, `>${text}<`), text).toBe(1);
  });

  it("keep a long frame number on one line", () => {
    const columns: Column[] = [{ label: "ตัวถัง", width: 36, code: true }, { label: "บาท", width: 32 }];
    const [[row]] = splitIntoPages([["CHASSIS-1798268012131185", "1.00"]], columns, 50) as [[string]];
    expect(row).toMatch(/<div class="small" style="font-size:[\d.]+mm;line-height:[\d.]+mm">CHASSIS-1798268012131185<\/div>/);
  });

  it("draw the line before the amounts straight through the totals", () => {
    const html = printPage(DEFAULT_SHOP, parts(rowsOf(1)));
    const last = Number(html.match(/<col style="width:([\d.]+)mm"><\/colgroup>/)![1]);
    const line = Number([...html.split("</section>")[0]!.matchAll(/<i style="left:([\d.]+)mm">/g)].at(-1)![1]);
    const amounts = Number(html.match(/\.foot \.amounts \{ width: ([\d.]+)mm/)![1]);
    // Inside a frame of 0.25 mm on both sides
    expect(amounts).toBe(last);
    expect(line + amounts).toBeCloseTo(190 - 0.25 * 2);
  });

  it("bring their font", () => {
    for (const name of SARABUN_CSS.match(/sarabun-[\w-]+\.woff2/g)!) expect(fontFile(name)).toContain(name);
    expect(fontFile("../package.json")).toBeNull();
  });
});
