import { esc } from "./html.js";
import { SARABUN_CSS } from "./fonts.js";
import { sampleFields, type Shop } from "./shop.js";
import { breakLines, fitLines, widthOf, type Font } from "./text-lines.js";

// Receipts, tax invoices and wholesale bills. Every paper has the same places for
// the heading, the customer, the list, the totals and the signatures, however much
// is on it: only the lines of the list move. What does not fit goes on to a next
// page with the same places. The original and the copy share an A4 sheet that is cut
// in the middle; papers of wholesale can also have a sheet each. All of it is laid
// out here and not by the browser. Sizes are in millimetres.

export const baht = (n: number) =>
  new Intl.NumberFormat("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

const WIDTH = 190;
/** One paper on half of the sheet, or on all of it */
const HEIGHT = { half: 130, full: 278.5 };
/** Below the original down to the cut, and from there to the copy: the cut is the middle of the sheet */
const CUT = { above: 10.5, below: 8 };

const PT = 0.3528;
const TEXT = { size: 10 * PT, line: 4.6 };
const SMALL = { size: 9 * PT, line: 4.1 };
const SHOP = { size: 12.5 * PT, line: 5.5, bold: true };
const TITLE = { size: 14 * PT, line: 6.3, bold: true };

const HEAD = { height: 21, right: 68, gap: 4 };
const PARTY = { top: 22.3, height: 15.3, right: 70, gap: 3, pad: 2 };
const LIST = { top: 38.9, head: 6 };
const FOOT = { height: 15, line: 4.7, labels: 40, amounts: 32, pad: 1.5 };
const SIGN = { height: 16, space: 6.5 };
const CELL = { x: 1.5, y: 0.5, border: 0.27 };
/** Around the list and the totals */
const FRAME = 0.25;

const listHeight = (paper: number) => paper - LIST.top - LIST.head - FOOT.height - SIGN.height;

const mm = (n: number) => `${Number(n.toFixed(2))}mm`;

export const PAPER_STYLE = `
  ${SARABUN_CSS}
  /* No margins: a browser would print its own date and address there */
  @page { size: A4 portrait; margin: 0; }
  * { box-sizing: border-box; }
  body { margin: 0; color: #111; font-family: 'Sarabun', 'Noto Sans Thai', 'Leelawadee UI', Thonburi, 'Loma', Tahoma, sans-serif; font-size: ${mm(TEXT.size)}; line-height: ${mm(TEXT.line)}; -webkit-text-size-adjust: 100%; }
  .sheet { width: 210mm; height: 296mm; padding: 8mm 10mm 0; margin: 0 auto; background: #fff; overflow: hidden; break-inside: avoid; }
  .sheet + .sheet { break-before: page; }
  .cut { height: ${mm(CUT.above)}; border-bottom: 1px dashed #999; margin-bottom: ${mm(CUT.below)}; }

  .paper { position: relative; width: ${mm(WIDTH)}; height: ${mm(HEIGHT.half)}; overflow: hidden; white-space: nowrap; }
  .full .paper { height: ${mm(HEIGHT.full)}; }
  .paper > * { position: absolute; left: 0; width: 100%; }
  .small { font-size: ${mm(SMALL.size)}; line-height: ${mm(SMALL.line)}; color: #333; }
  .bold { font-weight: bold; }
  .right { text-align: right; }
  .center { text-align: center; }

  .head { top: 0; height: ${mm(HEAD.height)}; display: flex; justify-content: space-between; }
  .shop { font-size: ${mm(SHOP.size)}; line-height: ${mm(SHOP.line)}; font-weight: bold; }
  .title { font-size: ${mm(TITLE.size)}; line-height: ${mm(TITLE.line)}; font-weight: bold; }
  .copy { height: 5.2mm; display: flex; justify-content: flex-end; align-items: center; gap: 2mm; }
  .copy b { border: 0.25mm solid #333; border-radius: 0.8mm; padding: 0 2mm; line-height: 4.4mm; }

  .party { top: ${mm(PARTY.top)}; height: ${mm(PARTY.height)}; display: flex; justify-content: space-between; border: 0.25mm solid #333; border-radius: 1mm; padding: 0.5mm ${mm(PARTY.pad)}; }
  /* Room for the vowels below the name and above the address */
  .name { display: flex; gap: 1.5mm; height: ${mm(TEXT.line)}; margin-bottom: 0.9mm; }

  .list { top: ${mm(LIST.top)}; bottom: ${mm(FOOT.height + SIGN.height)}; border: ${mm(FRAME)} solid #333; border-bottom: 0; overflow: hidden; }
  .list table { width: 100%; table-layout: fixed; border-collapse: separate; border-spacing: 0; }
  .list th { height: ${mm(LIST.head)}; padding: 0 ${mm(CELL.x)}; background: #f1f1f1; border-bottom: 0.25mm solid #333; text-align: left; font-size: ${mm(SMALL.size)}; }
  /* Frame numbers in small letters stand on the same line as the rest of the row */
  .list td { padding: ${mm(CELL.y)} ${mm(CELL.x)}; vertical-align: baseline; }
  .list tr + tr td { border-top: ${mm(CELL.border)} solid #ddd; }
  .list th.right, .list td.right { text-align: right; }
  .list th.center, .list td.center { text-align: center; }
  /* The lines between the columns reach down to the totals, whatever is on the list */
  .list i { position: absolute; top: 0; bottom: 0; border-left: 0.25mm solid #999; }
  .same { display: inline; margin-left: 2mm; }

  .foot { bottom: ${mm(SIGN.height)}; height: ${mm(FOOT.height)}; display: flex; border: ${mm(FRAME)} solid #333; line-height: ${mm(FOOT.line)}; }
  .foot > div { padding: 0.2mm ${mm(FOOT.pad)}; }
  .foot > div > div { height: ${mm(FOOT.line)}; }
  .foot .notes { flex: 1; }
  .foot .labels { width: ${mm(FOOT.labels)}; text-align: right; }
  /* Below the last column of the list */
  .foot .amounts { width: ${mm(FOOT.amounts - FRAME * 2)}; text-align: right; border-left: 0.25mm solid #999; }
  .foot .labels div:last-child, .foot .amounts div:last-child { font-weight: bold; }

  .sign { bottom: 0; height: ${mm(SIGN.height)}; padding-top: ${mm(SIGN.space)}; display: flex; text-align: center; }
  .sign > div { width: 50%; }

  .void { top: ${mm(LIST.top)}; bottom: ${mm(FOOT.height + SIGN.height)}; display: flex; align-items: flex-end; justify-content: center; padding-bottom: 8mm; }
  .void > div { border: 1mm solid #dc2626; color: #dc2626; padding: 1mm 6mm; text-align: center; transform: rotate(-8deg); opacity: .8; }
  .void span { display: block; font-size: 8mm; line-height: 11mm; font-weight: bold; }
  .void .long { font-size: 5mm; line-height: 7.5mm; }

  .bar { background: #fff; border-bottom: 1px solid #d1d5db; padding: 10px 14px; font-size: 14px; line-height: 1.5; }
  .bar > div { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 10px; }
  .bar a, .bar button { padding: 8px 16px; background: #fff; color: #111; border: 1px solid #9ca3af; border-radius: 8px; font: inherit; text-decoration: none; cursor: pointer; }
  .bar a[aria-current] { background: #dbeafe; border-color: #2563eb; color: #1e40af; font-weight: bold; }
  .bar button { background: #2563eb; border-color: #2563eb; color: #fff; font-weight: bold; padding: 8px 26px; }
  .bar p { max-width: 190mm; margin: 10px auto 0; border: 1px solid #d97706; background: #fffbeb; color: #92400e; padding: 6px 12px; }
  @media (pointer: coarse) { .bar { font-size: 20px; } }
  @media print { .bar { display: none; } }
  @media screen {
    body { background: #e5e7eb; }
    .sheet { margin: 6mm auto; box-shadow: 0 1px 4px rgba(0, 0, 0, .3); }
  }
  /* iPhone and iPad keep margins of their own: the same sheet, a little smaller */
  @supports (-webkit-touch-callout: none) {
    @media print { .sheet { width: ${mm(WIDTH)}; height: 280mm; padding: 0; zoom: .92; } }
  }
`;

export interface Column {
  label: string;
  width: number;
  align?: "center" | "right";
  /** Holds a number that must stay on one line, e.g. the frame number: small, and smaller when it is long */
  code?: boolean;
}

/** Plain text, or with small lines below */
export type Cell = string | { text: string; details: string[] };

export interface PaperParts {
  title: string;
  /** The title in English */
  subtitle?: string;
  /** The number and the date */
  facts: [string, string];
  /** Who the paper is for. Up to three facts, e.g. the phone number */
  party: { role: string; name: string; address: string; facts: string[] };
  /** The widths add up to 190; the last column holds the amounts */
  columns: Column[];
  /** One cell for each column */
  rows: Cell[][];
  /** Up to three lines beside the totals */
  notes: string[];
  /** Up to three; the last one stands out */
  sums: Array<[label: string, amount: number]>;
  /** Who signs, and the name below */
  signatures: [[role: string, name?: string], [role: string, name?: string]];
  /** Across the list on every page */
  stamp?: { text: string[]; detail?: string };
  /** Offers a sheet each for the original and the copy, and whether that is chosen */
  copies?: "together" | "separate";
}

/** What `?copies=` asks for */
export const copiesOf = (query: { copies?: unknown }): PaperParts["copies"] =>
  query.copies === "separate" ? "separate" : "together";

// ─── The list ─────────────────────────────────────────────────────────────────

interface Line {
  html: string;
  height: number;
}

/** What is printed in a cell, line by line. The details share the line of the text when all of it fits. */
function cellLines(cell: Cell, column: Column): Line[] {
  // A little to spare for rounding
  const width = (column.width - CELL.x * 2 - CELL.border) * 0.98;
  const { text, details } = typeof cell === "string" ? { text: cell, details: [] } : cell;
  if (column.code) return [{ html: place(text, width, 1, SMALL, "small"), height: SMALL.line }];
  const lines = breakLines(text, width, TEXT).map((line) => ({ html: `<div>${esc(line)}</div>`, height: TEXT.line }));
  if (lines.length === 1 && details.length === 1 && widthOf(text, TEXT) + 2 + widthOf(details[0]!, SMALL) <= width) {
    return [{ html: `<div>${esc(text)}<div class="small same">${esc(details[0])}</div></div>`, height: TEXT.line }];
  }
  const small = details.flatMap((detail) => breakLines(detail, width, SMALL));
  return [...lines, ...small.map((line) => ({ html: `<div class="small">${esc(line)}</div>`, height: SMALL.line }))];
}

const heightOf = (lines: Line[]) => lines.reduce((sum, line) => sum + line.height, 0);

/** The rows of the list, page by page, as HTML. A row stays whole unless it is longer than a page. */
export function splitIntoPages(rows: Cell[][], columns: Column[], room: number): string[][] {
  const pages: string[][] = [[]];
  let used = 0;
  const put = (cells: Line[][], height: number) => {
    if (used + height > room && pages.at(-1)!.length > 0) {
      pages.push([]);
      used = 0;
    }
    const tds = cells.map((lines, i) => {
      const { align } = columns[i]!;
      return `<td${align ? ` class="${align}"` : ""}>${lines.map((l) => l.html).join("")}</td>`;
    });
    pages.at(-1)!.push(`<tr>${tds.join("")}</tr>`);
    used += height;
  };
  const around = CELL.y * 2 + CELL.border;

  for (const row of rows) {
    let cells = row.map((cell, i) => cellLines(cell, columns[i]!));
    while (Math.max(...cells.map(heightOf)) + around > room) {
      // As much as a page takes; the rest goes on below, on the next page
      const cut = cells.map((lines) => {
        let count = 0;
        while (count < lines.length && heightOf(lines.slice(0, count + 1)) + around <= room) count += 1;
        return count;
      });
      put(cells.map((lines, i) => lines.slice(0, cut[i])), room);
      cells = cells.map((lines, i) => lines.slice(cut[i]));
    }
    put(cells, Math.max(...cells.map(heightOf)) + around);
  }
  return pages;
}

// ─── The rest ─────────────────────────────────────────────────────────────────

/** Text in a place of a fixed size: long text gets smaller letters */
function place(text: string, width: number, lines: number, font: Font & { line: number }, className = ""): string {
  const { lines: broken, scale } = fitLines(text, width, lines, font);
  const style = scale < 1 ? ` style="font-size:${mm(font.size * scale)};line-height:${mm(font.line * scale)}"` : "";
  return `<div${className ? ` class="${className}"` : ""}${style}>${broken.map(esc).join("<br>")}</div>`;
}

function paperHtml(shop: Shop, parts: PaperParts, copy: string, rows: string[], page: number, pages: number): string {
  const { party, columns, signatures, stamp } = parts;
  const isLast = page === pages;
  const left = WIDTH - HEAD.right - HEAD.gap;
  const partyLeft = WIDTH - PARTY.right - PARTY.gap - PARTY.pad * 2;
  const nameWidth = partyLeft - widthOf(party.role, TEXT) - 1.5;
  const notes = isLast ? parts.notes : ["ยังมีหน้าต่อไป"];
  const notesWidth = WIDTH - FOOT.labels - FOOT.amounts - FOOT.pad * 2;
  // The last one always stands in the last line
  const sums = [...Array<null>(3 - parts.sums.length).fill(null), ...parts.sums];
  const lines = columns.slice(1).map((_, i) => columns.slice(0, i + 1).reduce((x, c) => x + c.width, 0));
  const align = (c: Column) => (c.align ? ` class="${c.align}"` : "");

  return `
  <section class="paper">
    <div class="head">
      <div>
        ${place(`${shop.name} (${shop.branch})`, left, 1, SHOP, "shop")}
        ${place(shop.address, left, 2, SMALL, "small")}
        ${place(`โทร. ${shop.phone} · เลขประจำตัวผู้เสียภาษี ${shop.tax_id}`, left, 1, SMALL, "small")}
      </div>
      <div class="right">
        ${place(parts.title, HEAD.right, 1, TITLE, "title")}
        <div class="copy">${parts.subtitle ? `<span class="small">${esc(parts.subtitle)}</span>` : ""}<b>${copy}</b>${pages > 1 ? `<span>หน้า ${page}/${pages}</span>` : ""}</div>
        ${parts.facts.map((fact) => place(fact, HEAD.right, 1, TEXT)).join("")}
      </div>
    </div>
    <div class="party">
      <div>
        <div class="name"><span>${esc(party.role)}</span>${place(party.name, nameWidth, 1, { ...TEXT, bold: true }, "bold")}</div>
        ${party.address ? place(`ที่อยู่ ${party.address}`, partyLeft, 2, SMALL, "small") : ""}
      </div>
      <div class="right">${party.facts.map((fact) => place(fact, PARTY.right, 1, SMALL, "small")).join("")}</div>
    </div>
    <div class="list"><table>
      <colgroup>${columns.map((c, i) => `<col style="width:${mm(c.width - (i === columns.length - 1 ? FRAME * 2 : 0))}">`).join("")}</colgroup>
      <thead><tr>${columns.map((c) => `<th${align(c)}>${esc(c.label)}</th>`).join("")}</tr></thead>
      <tbody>${rows.join("")}</tbody>
    </table>${lines.map((x) => `<i style="left:${mm(x)}"></i>`).join("")}</div>
    <div class="foot">
      <div class="notes">${notes.map((note) => place(note, notesWidth, 1, TEXT)).join("")}</div>
      <div class="labels">${sums.map((sum) => `<div>${isLast && sum ? esc(sum[0]) : ""}</div>`).join("")}</div>
      <div class="amounts">${sums.map((sum) => `<div>${isLast && sum ? baht(sum[1]) : ""}</div>`).join("")}</div>
    </div>
    <div class="sign">${signatures
      .map(
        ([role, who]) =>
          `<div>ลงชื่อ ................................................ ${esc(role)}${who ? place(`(${who})`, WIDTH / 2 - 4, 1, TEXT) : ""}</div>`
      )
      .join("")}</div>
    ${
      stamp
        ? `<div class="void"><div>${stamp.text.map((text) => `<span${text.length > 10 ? ' class="long"' : ""}>${esc(text)}</span>`).join("")}${
            stamp.detail ? place(stamp.detail, 110, 2, TEXT) : ""
          }</div></div>`
        : ""
    }
  </section>`;
}

/** The sheets of one paper: its pages, each as original and copy */
export function paperSheets(shop: Shop, parts: PaperParts): string {
  const separate = parts.copies === "separate";
  const pages = splitIntoPages(parts.rows, parts.columns, listHeight(separate ? HEIGHT.full : HEIGHT.half));
  const [originals, copies] = ["ต้นฉบับ", "สำเนา"].map((copy) =>
    pages.map((rows, i) => paperHtml(shop, parts, copy, rows, i + 1, pages.length))
  ) as [string[], string[]];
  const sheets = separate
    ? [...originals, ...copies].map((paper) => `<div class="sheet full">${paper}</div>`)
    : originals.map((paper, i) => `<div class="sheet">${paper}<div class="cut"></div>${copies[i]}</div>`);
  return sheets.join("\n");
}

export function printPage(shop: Shop, parts: PaperParts): string {
  const choice = (key: PaperParts["copies"], label: string) =>
    `<a href="?copies=${key}"${key === parts.copies ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=800">
  <title>${esc(`${parts.title} ${parts.facts[0]}`)}</title>
  <style>${PAPER_STYLE}</style>
</head>
<body>
  <div class="bar">
    <div>
      ${parts.copies ? choice("together", "ต้นฉบับกับสำเนาแผ่นเดียวกัน") + choice("separate", "แยกคนละแผ่น") : ""}
      <button type="button" data-print>พิมพ์</button>
    </div>
    ${sampleFields(shop).length > 0 ? "<p>ข้อมูลร้านบนใบนี้ยังเป็นข้อมูลตัวอย่าง ให้ผู้ดูแลระบบแก้ที่หน้าตั้งค่าระบบก่อนใช้จริง</p>" : ""}
  </div>
  ${paperSheets(shop, parts)}
  <script src="/api/v1/static/print.js"></script>
</body>
</html>`;
}
