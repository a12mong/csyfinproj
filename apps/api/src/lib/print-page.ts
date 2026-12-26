import { esc } from "./html.js";
import { sampleFields, type Shop } from "./shop.js";

// Receipts, tax invoices and wholesale bills. The original and the copy share one
// A4 sheet that is cut in the middle: one above the other, or side by side for a
// long list. PAPER_SCRIPT measures them in the browser, which alone knows its
// fonts, and makes them smaller until they fit.

export const baht = (n: number) =>
  new Intl.NumberFormat("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

const STYLE = `
  @page { size: A4 portrait; margin: 8mm 10mm 5mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Sarabun', 'Noto Sans Thai', 'Leelawadee UI', Thonburi, 'Loma', Tahoma, sans-serif; color: #111; margin: 0; font-size: 13px; line-height: 1.4; -webkit-text-size-adjust: 100%; }

  /* What is on the paper keeps clear of the cut and of the edges by 8 mm */
  .sheet { width: 190mm; margin: 0 auto; }
  .half { height: 128mm; break-inside: avoid; }
  .cut { height: 12.5mm; border-bottom: 1px dashed #999; margin-bottom: 8mm; }
  .side { display: flex; width: 277mm; }
  .side .half { width: 130.5mm; height: 190mm; }
  .side .cut { width: 8mm; height: 190mm; border: 0; border-right: 1px dashed #999; margin: 0 8mm 0 0; }
  .separate .half { height: 280mm; }
  .separate .cut { display: none; }
  .separate .half + .cut + .half { break-before: page; }
  /* More than a page of it: the browser goes on to the next one */
  .long .half { height: auto; break-inside: auto; }
  .long .paper { display: block; }
  /* iPhone and iPad leave more of the page empty, for an address and a date of their own */
  @supports (-webkit-touch-callout: none) {
    .half { height: 116mm; }
    .cut { height: 6mm; margin-bottom: 6mm; }
    .side .half, .side .cut { height: 165mm; }
    .separate:not(.long) .half { height: 250mm; }
  }

  /* Sizes on the paper are in em: PAPER_SCRIPT makes all of it smaller by its font size alone */
  .paper { position: relative; display: flex; flex-direction: column; min-height: 100%; font-size: 13px; }
  .head { display: flex; justify-content: space-between; gap: 1.8em; }
  .shop { font-size: 1.23em; font-weight: bold; }
  .small { font-size: .885em; color: #444; }
  .title { font-size: 1.46em; font-weight: bold; line-height: 1.3; }
  .right { text-align: right; white-space: nowrap; }
  .copy { display: inline-block; border: 1px solid #444; border-radius: 3px; padding: 0 .6em; font-weight: bold; }
  .notice { border: 2px solid #dc2626; color: #dc2626; padding: .25em .8em; margin-top: .5em; text-align: center; font-weight: bold; }
  .party { display: flex; justify-content: space-between; gap: 1.8em; border: 1px solid #444; border-radius: 4px; padding: .4em .8em; margin-top: .55em; }
  .list { width: 100%; border-collapse: collapse; border: 1px solid #444; margin-top: .55em; }
  .list th { background: #f1f1f1; text-align: left; }
  .list th, .list td { padding: .3em .7em; vertical-align: top; overflow-wrap: anywhere; }
  .list tbody td { border-top: 1px solid #ccc; }
  .list tbody td + td { border-left: 1px solid #ccc; }
  tr { break-inside: avoid; }
  .list .n { width: 3.2em; text-align: center; }
  .list .amount { width: 9.5em; text-align: right; white-space: nowrap; }
  .list .total td { border-top: 1px solid #444; background: #f6f6f6; font-weight: bold; }
  .foot { display: flex; justify-content: space-between; gap: 1.8em; margin-top: .45em; }
  .sums { display: flex; justify-content: space-between; align-items: flex-end; gap: 1.8em; margin-top: .45em; break-inside: avoid; }
  .sums table { border-collapse: collapse; }
  .sums td { padding: .1em 0 .1em 2em; text-align: right; white-space: nowrap; }
  .sums tr:last-child td { font-weight: bold; }
  .sign { display: flex; justify-content: space-around; gap: 1.8em; margin-top: auto; padding-top: 2.6em; text-align: center; break-inside: avoid; }
  .void { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; pointer-events: none; }
  .void span { border: .09em solid #dc2626; color: #dc2626; font-size: 3.4em; font-weight: bold; padding: .05em .6em; transform: rotate(-14deg); opacity: .75; }

  /* A long list first moves closer together */
  .dense { line-height: 1.3; }
  .dense .list th, .dense .list td { padding: .15em .5em; }
  .dense .list td .small { display: inline-block; margin-right: .5em; }
  .dense .sign { padding-top: 2em; }

  .bar { background: #fff; border-bottom: 1px solid #d1d5db; padding: 10px 14px; }
  .bar > div { display: flex; flex-wrap: wrap; justify-content: center; align-items: center; gap: 10px; }
  .bar button { padding: 9px 16px; background: #fff; color: #111; border: 1px solid #9ca3af; border-radius: 8px; font: inherit; cursor: pointer; }
  .bar button[aria-pressed="true"] { background: #dbeafe; border-color: #2563eb; color: #1e40af; font-weight: bold; }
  .bar button[data-print] { background: #2563eb; border-color: #2563eb; color: #fff; font-weight: bold; padding: 9px 26px; }
  .bar p { max-width: 190mm; margin: 10px auto 0; border: 1px solid #d97706; background: #fffbeb; color: #92400e; padding: 6px 12px; }
  .bar p[hidden] { display: none; }
  @media (pointer: coarse) { .bar { font-size: 20px; } }
  @media print { .bar { display: none; } }
  @media screen {
    body { background: #e5e7eb; }
    .sheet { box-sizing: content-box; margin: 6mm auto; padding: 8mm 10mm; background: #fff; box-shadow: 0 1px 4px rgba(0, 0, 0, .3); }
    .separate .half + .cut + .half { margin-top: 12mm; }
  }
`;

/**
 * Served at /api/v1/static/paper.js. Picks how the two papers lie on the sheet and
 * their size. The buttons `data-layout` pick it by hand.
 */
export const PAPER_SCRIPT = `(() => {
  const sheet = document.querySelector(".sheet");
  const halves = [...sheet.querySelectorAll(".half")];
  const papers = [...sheet.querySelectorAll(".paper")];
  const buttons = [...document.querySelectorAll("[data-layout]")];
  const pageStyle = document.head.appendChild(document.createElement("style"));
  // An iPhone turns the page in its own print window, not when the page asks
  const phone = CSS.supports("-webkit-touch-callout", "none");
  const READABLE = 0.8;
  const SMALL = 0.65;

  function fits(scale) {
    for (const paper of papers) paper.style.fontSize = 13 * scale + "px";
    return papers.every((paper, i) => paper.offsetHeight <= halves[i].clientHeight);
  }

  /** Returns how big the letters came out: 1 is the usual size */
  function lay(layout) {
    sheet.className = "sheet " + layout;
    for (const paper of papers) paper.style.minHeight = "0";
    let scale = 1;
    while (!fits(scale) && scale > 0.9) scale -= 0.02;
    if (scale <= 0.9) {
      sheet.classList.add("dense");
      scale = 1;
      while (!fits(scale) && scale > 0.2) scale -= 0.02;
    }
    for (const paper of papers) paper.style.minHeight = "";
    if (layout === "separate" && scale < READABLE) {
      sheet.classList.add("long");
      fits((scale = 1));
    }
    return scale;
  }

  function choose() {
    const stacked = lay("stacked");
    if (stacked >= READABLE) return "stacked";
    const side = phone ? 0 : lay("side");
    if (side >= READABLE) return "side";
    if (buttons.some((b) => b.dataset.layout === "separate")) return "separate";
    return side > stacked ? "side" : "stacked";
  }

  function show(layout) {
    const scale = lay(layout);
    pageStyle.textContent = "@page { size: A4 " + (layout === "side" ? "landscape" : "portrait") + "; }";
    for (const b of buttons) b.setAttribute("aria-pressed", String(b.dataset.layout === layout));
    document.querySelector("[data-note=small]").hidden = scale >= SMALL;
    document.querySelector("[data-note=turn]").hidden = !(phone && layout === "side");
  }

  for (const b of buttons) b.addEventListener("click", () => show(b.dataset.layout));
  show(choose());
})();
`;

export interface PaperParts {
  title: string;
  /** The title in English */
  subtitle?: string;
  /** Under the title, e.g. the number and the date; plain text */
  facts: string[];
  /** In a red box above everything else; plain text */
  notices?: string[];
  /** Everything between the heading and the signatures; HTML */
  body: string;
  /** Who signs, and a line below, e.g. the name; plain text */
  signatures: Array<[role: string, name?: string]>;
  /** Stamped across, e.g. ยกเลิก */
  stamp?: string;
  /** Lets the original and the copy also go on sheets of their own, which a long list does by itself */
  separable?: boolean;
}

export function printPage(shop: Shop, parts: PaperParts): string {
  const { notices = [], signatures, separable } = parts;
  const copy = (name: string) => `
  <section class="half"><div class="paper">
    <div class="head">
      <div>
        <div class="shop">${esc(shop.name)} (${esc(shop.branch)})</div>
        <div class="small">${esc(shop.address)}<br>โทร. ${esc(shop.phone)}<br>เลขประจำตัวผู้เสียภาษี ${esc(shop.tax_id)}</div>
      </div>
      <div class="right">
        <div class="title">${esc(parts.title)}</div>
        <div>${parts.subtitle ? `<span class="small">${esc(parts.subtitle)}</span> ` : ""}<span class="copy">${name}</span></div>
        ${parts.facts.map((f) => `<div>${esc(f)}</div>`).join("")}
      </div>
    </div>
    ${notices.map((text) => `<div class="notice">${esc(text)}</div>`).join("")}
    ${parts.body}
    <div class="sign">${signatures
      .map(([role, who]) => `<div>ลงชื่อ ........................................ ${esc(role)}${who ? `<br>(${esc(who)})` : ""}</div>`)
      .join("")}</div>
    ${parts.stamp ? `<div class="void"><span>${esc(parts.stamp)}</span></div>` : ""}
  </div></section>`;
  const layout = (key: string, label: string) => `<button type="button" data-layout="${key}">${label}</button>`;
  return `<!DOCTYPE html>
<html lang="th">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=800">
  <title>${esc([parts.title, parts.facts[0]].join(" "))}</title>
  <style>${STYLE}</style>
</head>
<body>
  <div class="bar">
    <div>
      ${layout("stacked", "A4 แนวตั้ง")}${layout("side", "A4 แนวนอน")}${separable ? layout("separate", "แยกคนละแผ่น") : ""}
      <button type="button" data-print>พิมพ์</button>
    </div>
    ${sampleFields(shop).length > 0 ? "<p>ข้อมูลร้านบนใบนี้ยังเป็นข้อมูลตัวอย่าง ให้ผู้ดูแลระบบแก้ที่หน้าตั้งค่าระบบก่อนใช้จริง</p>" : ""}
    <p data-note="small" hidden>รายการยาว ตัวหนังสือบนกระดาษจึงเล็กกว่าปกติ${separable ? " ถ้าอ่านยากให้เลือก แยกคนละแผ่น" : ""}</p>
    <p data-note="turn" hidden>ถ้าหน้าต่างพิมพ์ของเครื่องยังเป็นแนวตั้ง ให้เปลี่ยนเป็นแนวนอน</p>
  </div>
  <main class="sheet stacked">${copy("ต้นฉบับ")}
  <div class="cut"></div>${copy("สำเนา")}
  </main>
  <script src="/api/v1/static/print.js"></script>
  <script src="/api/v1/static/paper.js"></script>
</body>
</html>`;
}
