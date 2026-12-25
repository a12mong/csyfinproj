import { esc } from "./html.js";
import { sampleFields, type Shop } from "./shop.js";

// Receipts and wholesale bills: an A4 page with the original on the upper half and
// the shop's copy below, or one page each when the list is long.

export const baht = (n: number) =>
  new Intl.NumberFormat("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

const STYLE = `
  @page { size: A4 portrait; margin: 9mm 11mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Sarabun', 'Noto Sans Thai', 'Leelawadee UI', Thonburi, Tahoma, sans-serif; color: #111; margin: 0; font-size: 13px; line-height: 1.4; }
  .bar { display: flex; justify-content: flex-end; gap: 12px; align-items: center; padding: 12px 0; max-width: 188mm; margin: auto; }
  .bar button { padding: 10px 20px; background: #2563eb; color: #fff; border: 0; border-radius: 8px; font: inherit; font-weight: bold; cursor: pointer; }
  .warn { max-width: 188mm; margin: 0 auto 12px; border: 1px solid #d97706; background: #fffbeb; color: #92400e; padding: 8px 12px; }
  .paper { position: relative; max-width: 188mm; margin: 0 auto; padding: 0 0 6mm; break-inside: avoid; }
  .paper + .paper { border-top: 1px dashed #999; padding-top: 6mm; }
  .long .paper + .paper { border-top: 0; padding-top: 0; break-before: page; }
  .head { display: flex; justify-content: space-between; gap: 8mm; }
  .shop { font-size: 16px; font-weight: bold; }
  .small { font-size: 11.5px; color: #444; }
  .title { font-size: 20px; font-weight: bold; text-align: right; }
  .right { text-align: right; white-space: nowrap; }
  .payer { display: flex; justify-content: space-between; gap: 6mm; border: 1px solid #444; border-radius: 4px; padding: 5px 10px; margin: 8px 0; }
  table { width: 100%; border-collapse: collapse; border: 1px solid #444; }
  th { background: #f1f1f1; text-align: left; font-size: 12px; }
  th, td { padding: 4px 9px; vertical-align: top; }
  tbody td { border-top: 1px solid #ccc; }
  tbody td + td { border-left: 1px solid #ccc; }
  tr { break-inside: avoid; }
  .n { width: 11mm; text-align: center; }
  .amount { width: 32mm; text-align: right; white-space: nowrap; }
  .total td { border-top: 1px solid #444; background: #f6f6f6; font-weight: bold; }
  .foot { display: flex; justify-content: space-between; gap: 6mm; margin-top: 6px; }
  .sign { display: flex; justify-content: space-around; margin-top: 11mm; text-align: center; }
  .void { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; }
  .void span { border: 4px solid #dc2626; color: #dc2626; font-size: 44px; font-weight: bold; padding: 2px 26px; transform: rotate(-14deg); opacity: .75; }
  @media print { .bar, .warn { display: none; } }
  @media screen { body { padding: 0 14px 30px; } }
`;

export interface PaperParts {
  title: string;
  /** Under the title, e.g. the number and the date; plain text */
  facts: string[];
  /** Everything between the heading and the signatures; HTML */
  body: string;
  signatures: [string, string];
  /** Stamped across, e.g. ยกเลิก */
  stamp?: string;
}

/** `lines`: how many rows the list has, to know whether two copies fit on a page */
export function printPage(shop: Shop, parts: PaperParts, lines: number): string {
  const copy = (name: string) => `
  <section class="paper">
    <div class="head">
      <div>
        <div class="shop">${esc(shop.name)} (${esc(shop.branch)})</div>
        <div class="small">${esc(shop.address)}<br>โทร. ${esc(shop.phone)} · เลขประจำตัวผู้เสียภาษี ${esc(shop.tax_id)}</div>
      </div>
      <div class="right">
        <div class="title">${esc(parts.title)}</div>
        <div class="small">${name}</div>
        ${parts.facts.map((f) => `<div>${esc(f)}</div>`).join("")}
      </div>
    </div>
    ${parts.body}
    <div class="sign">${parts.signatures.map((s) => `<div>ลงชื่อ ........................................<br>${esc(s)}</div>`).join("")}</div>
    ${parts.stamp ? `<div class="void"><span>${esc(parts.stamp)}</span></div>` : ""}
  </section>`;
  return `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc([parts.title, parts.facts[0]].join(" "))}</title>
  <style>${STYLE}</style>
</head>
<body${lines > 6 ? ' class="long"' : ""}>
  <div class="bar"><button type="button" data-print>พิมพ์</button></div>
  ${sampleFields(shop).length > 0 ? '<div class="warn">ข้อมูลร้านบนใบนี้ยังเป็นข้อมูลตัวอย่าง ให้ผู้ดูแลระบบแก้ที่หน้าตั้งค่าระบบก่อนใช้จริง</div>' : ""}
  ${copy("ต้นฉบับ")}${copy("สำเนา")}
  <script src="/api/v1/static/print.js"></script>
</body>
</html>`;
}
