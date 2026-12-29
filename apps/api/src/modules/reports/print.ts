import type { DateWriter } from "../../lib/dates.js";
import { SARABUN_CSS } from "../../lib/fonts.js";
import { esc, scopeCss } from "../../lib/html.js";
import { PAPER_STYLE } from "../../lib/print-page.js";
import type { Shop } from "../../lib/shop.js";
import { breakLines, longestPiece } from "../../lib/text-lines.js";
import type { Column, Report, Row, Sheet } from "./report.js";

// Reports on A4. Every page of a sheet has the same places for the heading, the
// column labels, the list, the summary and the foot, whatever is on it: only the
// rows move. The lines and pages are therefore broken here and not by the browser.
// Sizes are in millimetres.

const PAPER = {
  portrait: { width: 190, height: 277 },
  landscape: { width: 277, height: 190 },
} as const;
const MARGIN = 10;
const PT = 0.3528;
const FONT = { size: 8.5 * PT };
const LINE = 4.05;
const CELL_PADDING = { x: 1.2, y: 0.8 };
const RULE = 0.3;
const TITLE_LINE = 6;
const NOTE_LINE = 4.5;
/** "ยังมีหน้าต่อไป" and the printing time */
const FOOT = 6;

const mm = (n: number) => `${Number(n.toFixed(2))}mm`;

// ─── Measuring ────────────────────────────────────────────────────────────────

const total = (numbers: number[]) => numbers.reduce((sum, n) => sum + n, 0);

/** Width of each column. It never depends on what is in it, so a report always looks the same. */
function columnWidths({ columns, orientation }: Sheet): number[] {
  const shares = total(columns.map((c) => c.width));
  return columns.map((c) => (c.width / shares) * PAPER[orientation].width);
}

interface Text {
  lines: string[];
  /** Below 1 where a figure or number would not fit in the usual size */
  scale: number;
}

/** The text of a cell. Names go on to a next line; a figure or a document number is never broken. */
function fit(text: string, width: number, bold = false): Text {
  // A little to spare for rounding
  const room = (width - CELL_PADDING.x * 2) * 0.98;
  const scale = Math.min(1, Math.max(0.5, Math.floor((room / longestPiece(text, { ...FONT, bold })) * 20) / 20));
  const font = { size: FONT.size * scale, bold };
  return { lines: text.split("\n").flatMap((line) => breakLines(line, room, font)), scale };
}

const heightOf = (texts: Text[]) => Math.max(...texts.map((t) => t.lines.length)) * LINE + CELL_PADDING.y * 2;

/** What stands in each cell of a row, and how many columns the first one takes */
function rowTexts(row: Row, widths: number[]): { texts: Text[]; span: number } {
  if (row.kind === "line") return { texts: row.cells.map((text, i) => fit(text, widths[i]!)), span: 1 };
  if (row.kind === "group") return { texts: [fit(row.text, total(widths), true)], span: widths.length };
  const span = widths.length - row.cells.length;
  return {
    texts: [fit(row.label, total(widths.slice(0, span)), true), ...row.cells.map((text, i) => fit(text, widths[span + i]!, true))],
    span,
  };
}

const rowHeight = (row: Row, widths: number[]) =>
  heightOf(rowTexts(row, widths).texts) + (row.kind === "total" ? RULE : 0);

/** The notes below the list, each in lines no wider than the paper */
const noteLines = ({ footnotes = [], orientation }: Sheet): string[][] =>
  footnotes.map((note) => breakLines(note, PAPER[orientation].width * 0.98, FONT));

const hasGroups = (columns: Column[]) => columns.some((c) => c.group);

/** Where everything stands on the pages of a sheet, from the top. The same on each of them. */
function placesOf(sheet: Sheet, widths: number[]) {
  const labels = heightOf(sheet.columns.map((c, i) => fit(c.label, widths[i]!))) + (hasGroups(sheet.columns) ? heightOf([{ lines: [""], scale: 1 }]) : 0);
  const closing = ((sheet.summary?.length ?? 0) + noteLines(sheet).flat().length) * NOTE_LINE;
  const list = (3 + (sheet.heading?.length ?? 0)) * TITLE_LINE + 1;
  const foot = PAPER[sheet.orientation].height - FOOT;
  const summary = foot - closing - (closing > 0 ? 2 : 0);
  return { list, labels, summary, foot, room: summary - list - labels - RULE * 3 };
}

// ─── Pages ────────────────────────────────────────────────────────────────────

const continued = (text: string): Row => ({ kind: "group", text: `${text.replace(/ \(ต่อ\)$/, "")} (ต่อ)` });

/** Takes the last line and the totals below it off a page: totals and summaries never stand alone on the next. */
function takeLastLine(page: Row[]): Row[] {
  let from = page.map((row) => row.kind).lastIndexOf("line");
  if (page[from - 1]?.kind === "group") from -= 1;
  if (from <= 0) return [];
  const taken = page.splice(from);
  const above = page.filter((row) => row.kind !== "line").at(-1);
  return taken[0]!.kind === "line" && above?.kind === "group" ? [continued(above.text), ...taken] : taken;
}

/** The sheet's rows, page by page. */
export function splitIntoPages(sheet: Sheet): Row[][] {
  const widths = columnWidths(sheet);
  const { room } = placesOf(sheet, widths);
  const pages: Row[][] = [[]];
  let used = 0;
  let group: Row | null = null;

  const newPage = (next?: Row) => {
    // The lines of a group that goes on need its heading again
    const heading = group?.kind === "group" ? [continued(group.text)] : [];
    const rows = next?.kind === "line" || next?.kind === "group" ? heading : takeLastLine(pages.at(-1)!);
    pages.push(rows);
    used = total(rows.map((row) => rowHeight(row, widths)));
  };

  sheet.rows.forEach((row, i) => {
    const height = rowHeight(row, widths);
    const next = sheet.rows[i + 1];
    // A group's heading never stands alone at the foot of a page
    const needed = row.kind === "group" && next ? height + rowHeight(next, widths) : height;
    if (row.kind === "group") group = null;
    if (used + needed > room && pages.at(-1)!.length > 0) newPage(row);
    if (row.kind === "group") group = row;
    pages.at(-1)!.push(row);
    used += height;
    if (row.kind === "total") group = null;
  });
  return pages;
}

// ─── HTML ─────────────────────────────────────────────────────────────────────

const alignment = ({ align = "left" }: Column) => (align === "left" ? "" : ` class="${align}"`);

const textHtml = ({ lines, scale }: Text) => {
  const html = lines.map(esc).join("<br>");
  // Smaller text sits off the middle of its line and would make the row higher than counted: it takes no height
  return scale < 1 ? `<span style="font-size:${mm(FONT.size * scale)};line-height:0">${html}</span>` : html;
};

function headRows(columns: Column[], widths: number[]): string {
  const label = (c: Column) => textHtml(fit(c.label, widths[columns.indexOf(c)]!));
  if (!hasGroups(columns)) {
    return `<tr>${columns.map((c) => `<th${alignment(c)}>${label(c)}</th>`).join("")}</tr>`;
  }
  const top = columns.map((column, i) => {
    if (!column.group) return `<th rowspan="2"${alignment(column)}>${label(column)}</th>`;
    if (columns[i - 1]?.group === column.group) return "";
    const end = columns.findIndex((c, j) => j > i && c.group !== column.group);
    return `<th colspan="${(end < 0 ? columns.length : end) - i}" class="center">${esc(column.group)}</th>`;
  });
  const below = columns.filter((c) => c.group).map((c) => `<th${alignment(c)}>${label(c)}</th>`);
  return `<tr>${top.join("")}</tr><tr>${below.join("")}</tr>`;
}

function bodyRow(row: Row, columns: Column[], widths: number[]): string {
  const { texts, span } = rowTexts(row, widths);
  const cells = texts.map((text, i) => {
    if (i === 0 && row.kind !== "line") return `<td colspan="${span}">${textHtml(text)}</td>`;
    return `<td${alignment(columns[row.kind === "line" ? i : span + i - 1]!)}>${textHtml(text)}</td>`;
  });
  return `<tr${row.kind === "line" ? "" : ` class="${row.kind}"`}>${cells.join("")}</tr>`;
}

function sheetHtml(sheet: Sheet, shop: Shop, printedAt: string): string {
  const pages = splitIntoPages(sheet);
  const { columns, summary = [] } = sheet;
  const widths = columnWidths(sheet);
  const places = placesOf(sheet, widths);
  const colgroup = widths.map((w) => `<col style="width:${mm(w)}">`).join("");

  return pages
    .map((rows, i) => {
      const isLast = i === pages.length - 1;
      const body =
        sheet.rows.length === 0
          ? `<tr><td colspan="${columns.length}" class="center">${esc(sheet.empty)}</td></tr>`
          : rows.map((row) => bodyRow(row, columns, widths)).join("");
      return `
<section class="sheet ${sheet.orientation}"><div class="places">
  <header>
    <div class="page">หน้า ${i + 1}/${pages.length}</div>
    <h1>${esc(shop.name)}</h1>
    <h2>${esc(sheet.title)}</h2>
    <p>${esc(sheet.period)}</p>
    ${(sheet.heading ?? []).map((line) => `<p class="heading">${esc(line)}</p>`).join("")}
  </header>
  <div class="list" style="top:${mm(places.list)};height:${mm(places.summary - places.list)}">
    <table><colgroup>${colgroup}</colgroup><thead style="height:${mm(places.labels)}">${headRows(columns, widths)}</thead><tbody>${body}</tbody></table>
  </div>
  <div class="closing" style="top:${mm(places.summary + 1)}">
    ${
      isLast && summary.length > 0
        ? `<dl>${summary.map((s) => `<div><dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd></div>`).join("")}</dl>`
        : ""
    }
    ${isLast ? noteLines(sheet).map((lines) => `<p class="note">${lines.map(esc).join("<br>")}</p>`).join("") : ""}
  </div>
  <footer style="top:${mm(places.foot)}"><span class="more">${isLast ? "" : "*** ยังมีหน้าต่อไป ***"}</span><span class="printed">พิมพ์เมื่อ ${esc(printedAt)}</span></footer>
</div></section>`;
    })
    .join("");
}

const STYLE = `
${SARABUN_CSS}
/* No margins: a browser would print its own date and address there */
@page { size: A4 portrait; margin: 0; }
@page landscape { size: A4 landscape; margin: 0; }
* { box-sizing: border-box; }
body { margin: 0; font-family: 'Sarabun', 'Noto Sans Thai', 'Leelawadee UI', 'Thonburi', 'Loma', Tahoma, sans-serif; font-size: ${mm(FONT.size)}; line-height: ${mm(LINE)}; color: #000; -webkit-text-size-adjust: 100%; }
.sheet { width: 210mm; height: 296mm; padding: ${MARGIN}mm; overflow: hidden; break-inside: avoid; }
.sheet.landscape { page: landscape; width: 297mm; height: 209mm; }
.sheet + .sheet { break-before: page; }
.places { position: relative; height: ${PAPER.portrait.height}mm; white-space: nowrap; }
.landscape .places { height: ${PAPER.landscape.height}mm; }
.places > * { position: absolute; left: 0; width: 100%; }
header { top: 0; text-align: center; }
h1, h2, header p { margin: 0; line-height: ${TITLE_LINE}mm; }
h1 { font-size: 12pt; }
h2 { font-size: 11pt; font-weight: normal; }
header p { font-size: 9.5pt; }
header p.heading { text-align: left; }
.page { position: absolute; right: 0; top: 0; font-size: 9pt; }
.list { overflow: hidden; border-top: ${RULE}mm solid #000; border-bottom: ${RULE}mm solid #000; }
table { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
th, td { padding: ${CELL_PADDING.y}mm ${CELL_PADDING.x}mm; text-align: left; vertical-align: top; }
th { font-weight: normal; vertical-align: middle; }
thead tr:last-child th, thead th[rowspan] { border-bottom: ${RULE}mm solid #000; }
.right { text-align: right; }
.center { text-align: center; }
.group td { font-weight: bold; }
.total td { font-weight: bold; border-top: ${RULE}mm solid #000; }
.total + .group td, .total + tr:not(.total) td { border-top: 0; }
dl { margin: 0; }
dl div { display: flex; gap: 4mm; line-height: ${NOTE_LINE}mm; }
dt { width: 60mm; }
dd { margin: 0; width: 35mm; text-align: right; }
.note { margin: 0; line-height: ${NOTE_LINE}mm; }
footer { height: ${FOOT}mm; line-height: ${FOOT}mm; text-align: center; }
footer .printed { position: absolute; right: 0; font-size: 7pt; }
@media screen {
  body { background: #e5e7eb; }
  .sheet { background: #fff; margin: 6mm auto; box-shadow: 0 1px 4px rgba(0, 0, 0, .3); }
}
`;

/** What stands above the pages, on screen only */
const BAR_STYLE = `
@media print { .no-print { display: none; } }
.bar { padding: 4mm 6mm; background: #fff; border-bottom: 1px solid #d1d5db; font-size: 10.5pt; line-height: 1.4; }
.bar button { padding: 2.5mm 6mm; background: #0284c7; color: #fff; border: 0; border-radius: 5px; font: inherit; font-weight: bold; cursor: pointer; }
.bar ul { margin: 3mm 0 0; padding-left: 6mm; color: #92400e; }
`;

export interface PrintOptions {
  shop: Shop;
  dates: DateWriter;
  /** Opens the print dialog as soon as the page is there */
  printNow: boolean;
  /** Said above the reports, on screen only */
  notices: string[];
  /** Sheets of documents (lib/print-page.ts) that go behind the reports */
  papers?: string[];
}

/** Sheets worth paper: those with rows, or the first one, which then says that there is nothing. */
function sheetsToPrint({ sheets }: Report): Sheet[] {
  const filled = sheets.filter((s) => s.rows.length > 0);
  return filled.length > 0 ? filled : sheets.slice(0, 1);
}

/** One page to print with every report, in the given order. */
export function reportsHtml(reports: Report[], { shop, dates, printNow, notices, papers = [] }: PrintOptions): string {
  const printedAt = dates.date(new Date());
  const remarks = [...notices, ...reports.flatMap((r) => r.checks.map((check) => `${r.title}: ${check}`))];
  const sheets = reports.flatMap((r) => sheetsToPrint(r).map((sheet) => sheetHtml(sheet, shop, printedAt))).join("");
  // Reports and documents are drawn with rules of their own, which must not reach each other
  const [style, body] =
    papers.length === 0
      ? [STYLE, sheets]
      : [
          `body { margin: 0; font-family: 'Sarabun', sans-serif; }${scopeCss(STYLE, ".reports")}${scopeCss(PAPER_STYLE, ".papers")}.papers > .sheet:first-child { break-before: page; }`,
          `<div class="reports">${sheets}</div><div class="papers">${papers.join("\n")}</div>`,
        ];
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<title>${esc(reports.map((r) => r.title).join(", "))}</title>
<style>${style}${BAR_STYLE}</style>
</head>
<body${printNow ? " data-print-now" : ""}>
<div class="bar no-print">
  <button type="button" data-print>พิมพ์ทั้งหมด</button>
  ${remarks.length > 0 ? `<ul>${remarks.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
</div>
${body}
<script src="/api/v1/static/print.js?v=3"></script>
</body>
</html>`;
}
