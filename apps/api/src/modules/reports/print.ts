import { formatThaiDateTime } from "../../lib/dates.js";
import { esc } from "../../lib/html.js";
import type { Shop } from "../../lib/shop.js";
import type { Column, Report, Row, Sheet } from "./report.js";

// Reports on A4. The pages are split here and not by the browser, so that every
// page carries the heading, its own number and "ยังมีหน้าต่อไป", as on the
// shop's paper reports. Sizes are in millimetres.

const PAPER = {
  portrait: { width: 190, height: 277 },
  landscape: { width: 277, height: 190 },
} as const;
const FONT_PT = 8.5;
const EM = FONT_PT * 0.3528;
const LINE = EM * 1.35;
const CELL_PADDING = { x: 1.2, y: 0.8 };
const TITLE_LINE = 6;
const NOTE_LINE = 4.5;
/** "ยังมีหน้าต่อไป", the printing time and a little to spare */
const FOOT = 14;

// ─── Measuring ────────────────────────────────────────────────────────────────

const NO_WIDTH = /[\u0e31\u0e34-\u0e3a\u0e47-\u0e4e]/;

/** Roughly how wide the text prints; rather too wide than too narrow. */
function textWidth(text: string): number {
  let ems = 0;
  for (const char of text) {
    if (NO_WIDTH.test(char)) continue;
    if (/[ .,:;/|'()\-]/.test(char)) ems += 0.36;
    else if (/\d/.test(char)) ems += 0.56;
    else if (/[A-Z]/.test(char)) ems += 0.68;
    else ems += 0.6;
  }
  return ems * EM;
}

const linesIn = (text: string, width: number) =>
  Math.max(1, Math.ceil(textWidth(text) / Math.max(1, width - CELL_PADDING.x * 2)));

const heightOf = (lines: number) => lines * LINE + CELL_PADDING.y * 2;

/** Width of each column in millimetres. */
function columnWidths({ columns, orientation }: Sheet): number[] {
  const shares = columns.reduce((sum, c) => sum + c.width, 0);
  return columns.map((c) => (c.width / shares) * PAPER[orientation].width);
}

function rowHeight(row: Row, widths: number[]): number {
  if (row.kind === "line") return heightOf(Math.max(...row.cells.map((text, i) => linesIn(text, widths[i]!))));
  if (row.kind === "group") return heightOf(1);
  const labelWidth = widths.slice(0, widths.length - row.cells.length).reduce((a, b) => a + b, 0);
  return heightOf(linesIn(row.label, labelWidth));
}

const hasGroups = (columns: Column[]) => columns.some((c) => c.group);

/** Height left for rows on a page of the sheet. */
function roomForRows(sheet: Sheet, widths: number[]): number {
  const heading = (3 + (sheet.heading?.length ?? 0)) * TITLE_LINE;
  const labels = heightOf(Math.max(...sheet.columns.map((c, i) => linesIn(c.label, widths[i]!))));
  const groups = hasGroups(sheet.columns) ? heightOf(1) : 0;
  return PAPER[sheet.orientation].height - heading - labels - groups - FOOT;
}

const closingHeight = ({ summary = [], footnotes = [] }: Sheet) =>
  (summary.length + footnotes.length) * NOTE_LINE + (summary.length + footnotes.length > 0 ? 3 : 0);

// ─── Pages ────────────────────────────────────────────────────────────────────

/** The sheet's rows, page by page. The last page also has room for the summary and footnotes. */
export function splitIntoPages(sheet: Sheet): Row[][] {
  const widths = columnWidths(sheet);
  const room = roomForRows(sheet, widths);
  const pages: Row[][] = [[]];
  let used = 0;
  let group: Row | null = null;

  const newPage = () => {
    // The lines of a group that goes on need its heading again
    const heading: Row[] = group?.kind === "group" ? [{ kind: "group", text: `${group.text} (ต่อ)` }] : [];
    pages.push(heading);
    used = heading.length * heightOf(1);
  };

  sheet.rows.forEach((row, i) => {
    const height = rowHeight(row, widths);
    const next = sheet.rows[i + 1];
    // A group's heading never stands alone at the foot of a page
    const needed = row.kind === "group" && next ? height + rowHeight(next, widths) : height;
    if (row.kind === "group") group = null;
    if (used + needed > room && pages.at(-1)!.length > 0) newPage();
    if (row.kind === "group") group = row;
    pages.at(-1)!.push(row);
    used += height;
    if (row.kind === "total") group = null;
  });
  if (used + closingHeight(sheet) > room) pages.push([]);
  return pages;
}

// ─── HTML ─────────────────────────────────────────────────────────────────────

const alignment = ({ align = "left" }: Column) => (align === "left" ? "" : ` class="${align}"`);

function headRows(columns: Column[]): string {
  if (!hasGroups(columns)) {
    return `<tr>${columns.map((c) => `<th${alignment(c)}>${esc(c.label)}</th>`).join("")}</tr>`;
  }
  const top = columns.map((column, i) => {
    if (!column.group) return `<th rowspan="2"${alignment(column)}>${esc(column.label)}</th>`;
    if (columns[i - 1]?.group === column.group) return "";
    const end = columns.findIndex((c, j) => j > i && c.group !== column.group);
    return `<th colspan="${(end < 0 ? columns.length : end) - i}" class="center">${esc(column.group)}</th>`;
  });
  const below = columns.filter((c) => c.group).map((c) => `<th${alignment(c)}>${esc(c.label)}</th>`);
  return `<tr>${top.join("")}</tr><tr>${below.join("")}</tr>`;
}

function bodyRow(row: Row, columns: Column[]): string {
  const cell = (text: string, column: Column) => `<td${alignment(column)}>${esc(text)}</td>`;
  if (row.kind === "group") return `<tr class="group"><td colspan="${columns.length}">${esc(row.text)}</td></tr>`;
  if (row.kind === "line") return `<tr>${row.cells.map((text, i) => cell(text, columns[i]!)).join("")}</tr>`;
  const labelled = columns.length - row.cells.length;
  const cells = row.cells.map((text, i) => cell(text, columns[labelled + i]!)).join("");
  return `<tr class="total"><td colspan="${labelled}">${esc(row.label)}</td>${cells}</tr>`;
}

function sheetHtml(sheet: Sheet, shop: Shop, printedAt: string): string {
  const pages = splitIntoPages(sheet);
  const { columns, summary = [], footnotes = [] } = sheet;
  const colgroup = columnWidths(sheet)
    .map((w) => `<col style="width:${((w / PAPER[sheet.orientation].width) * 100).toFixed(2)}%">`)
    .join("");

  return pages
    .map((rows, i) => {
      const isLast = i === pages.length - 1;
      const body =
        sheet.rows.length === 0
          ? `<tr><td colspan="${columns.length}" class="center">${esc(sheet.empty)}</td></tr>`
          : rows.map((row) => bodyRow(row, columns)).join("");
      return `
<section class="sheet ${sheet.orientation}">
  <header>
    <div class="page">หน้า ${i + 1}/${pages.length}</div>
    <h1>${esc(shop.name)}</h1>
    <h2>${esc(sheet.title)}</h2>
    <p>${esc(sheet.period)}</p>
    ${(sheet.heading ?? []).map((line) => `<p class="heading">${esc(line)}</p>`).join("")}
  </header>
  ${body && `<table><colgroup>${colgroup}</colgroup><thead>${headRows(columns)}</thead><tbody>${body}</tbody></table>`}
  ${isLast ? "" : `<p class="more">*** ยังมีหน้าต่อไป ***</p>`}
  ${
    isLast && summary.length > 0
      ? `<dl>${summary.map((s) => `<div><dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd></div>`).join("")}</dl>`
      : ""
  }
  ${isLast ? footnotes.map((note) => `<p class="note">${esc(note)}</p>`).join("") : ""}
  <footer>พิมพ์เมื่อ ${esc(printedAt)}</footer>
</section>`;
    })
    .join("");
}

const STYLE = `
@page { size: A4 portrait; margin: 10mm; }
@page landscape { size: A4 landscape; margin: 10mm; }
* { box-sizing: border-box; }
body { margin: 0; font-family: 'Sarabun', 'TH Sarabun New', 'Leelawadee UI', 'Thonburi', 'Loma', Tahoma, sans-serif; font-size: ${FONT_PT}pt; line-height: 1.35; color: #000; }
.sheet { width: ${PAPER.portrait.width}mm; }
.sheet.landscape { page: landscape; width: ${PAPER.landscape.width}mm; }
.sheet + .sheet { break-before: page; }
header { position: relative; text-align: center; }
h1, h2, header p { margin: 0; line-height: ${TITLE_LINE}mm; }
h1 { font-size: 12pt; }
h2 { font-size: 11pt; font-weight: normal; }
header p { font-size: 9.5pt; }
header p.heading { text-align: left; }
.page { position: absolute; right: 0; top: 0; font-size: 9pt; }
table { width: 100%; border-collapse: collapse; table-layout: fixed; margin-top: 1mm; }
th, td { padding: ${CELL_PADDING.y}mm ${CELL_PADDING.x}mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
th { font-weight: normal; vertical-align: middle; }
thead { border-top: 0.3mm solid #000; border-bottom: 0.3mm solid #000; }
tbody { border-bottom: 0.3mm solid #000; }
tr { break-inside: avoid; }
.right { text-align: right; }
.center { text-align: center; }
.group td { font-weight: bold; }
.total td { font-weight: bold; border-top: 0.2mm solid #000; }
.more { margin: 1.5mm 0 0; text-align: center; }
dl { margin: 3mm 0 0; }
dl div { display: flex; gap: 4mm; line-height: ${NOTE_LINE}mm; }
dt { width: 60mm; }
dd { margin: 0; width: 35mm; text-align: right; }
.note { margin: 0; line-height: ${NOTE_LINE}mm; }
footer { margin-top: 1.5mm; font-size: 7pt; text-align: right; }
@media screen {
  body { background: #e5e7eb; }
  .sheet { background: #fff; margin: 6mm auto; padding: 10mm; box-sizing: content-box; box-shadow: 0 1px 4px rgba(0, 0, 0, .3); }
}
@media print { .no-print { display: none; } }
.bar { padding: 4mm 6mm; background: #fff; border-bottom: 1px solid #d1d5db; font-size: 10.5pt; }
.bar button { padding: 2.5mm 6mm; background: #0284c7; color: #fff; border: 0; border-radius: 5px; font: inherit; font-weight: bold; cursor: pointer; }
.bar ul { margin: 3mm 0 0; padding-left: 6mm; color: #92400e; }
`;

export interface PrintOptions {
  shop: Shop;
  /** Opens the print dialog as soon as the page is there */
  printNow: boolean;
  /** Said above the reports, on screen only */
  notices: string[];
}

/** Sheets worth paper: those with rows, or the first one, which then says that there is nothing. */
function sheetsToPrint({ sheets }: Report): Sheet[] {
  const filled = sheets.filter((s) => s.rows.length > 0);
  return filled.length > 0 ? filled : sheets.slice(0, 1);
}

/** One page to print with every report, in the given order. */
export function reportsHtml(reports: Report[], { shop, printNow, notices }: PrintOptions): string {
  const printedAt = formatThaiDateTime(new Date());
  const remarks = [...notices, ...reports.flatMap((r) => r.checks.map((check) => `${r.title}: ${check}`))];
  return `<!DOCTYPE html>
<html lang="th">
<head>
<meta charset="utf-8">
<title>${esc(reports.map((r) => r.title).join(", "))}</title>
<style>${STYLE}</style>
</head>
<body${printNow ? " data-print-now" : ""}>
<div class="bar no-print">
  <button type="button" data-print>พิมพ์ทั้งหมด</button>
  ${remarks.length > 0 ? `<ul>${remarks.map((r) => `<li>${esc(r)}</li>`).join("")}</ul>` : ""}
</div>
${reports.flatMap((r) => sheetsToPrint(r).map((sheet) => sheetHtml(sheet, shop, printedAt))).join("")}
<script src="/api/v1/static/print.js?v=2"></script>
</body>
</html>`;
}
