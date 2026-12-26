import { describe, expect, it } from "vitest";
import { PAPER_SCRIPT, printPage } from "../../src/lib/print-page";
import { DEFAULT_SHOP } from "../../src/lib/shop";

const HEIGHTS = { stacked: 484, side: 718, separate: 1058 };

/** Runs the script on a page whose papers grow with their lines, as in a browser. */
function open(lines: number, { separable = false, phone = false } = {}) {
  const sheet = {
    className: "sheet stacked",
    classList: { add: (name: string) => void (sheet.className += ` ${name}`) },
    querySelectorAll: (selector: string) => (selector === ".half" ? halves : papers),
  };
  const has = (name: string) => sheet.className.split(" ").includes(name);
  const layout = () => (Object.keys(HEIGHTS) as Array<keyof typeof HEIGHTS>).find(has)!;
  const halves = [0, 1].map(() => ({
    get clientHeight() {
      return HEIGHTS[layout()];
    },
  }));
  const papers = [0, 1].map(() => {
    const style: Record<string, string> = {};
    return {
      style,
      get offsetHeight() {
        return Math.round((parseFloat(style.fontSize!) / 13) * (250 + lines * (has("dense") ? 22 : 40)));
      },
    };
  });
  const buttons = ["stacked", "side", ...(separable ? ["separate"] : [])].map((key) => {
    const button = {
      dataset: { layout: key },
      pressed: "",
      click: () => {},
      addEventListener: (_: string, listener: () => void) => void (button.click = listener),
      setAttribute: (_: string, value: string) => void (button.pressed = value),
    };
    return button;
  });
  const notes = { small: { hidden: true }, turn: { hidden: true } };
  const pageStyle = { textContent: "" };
  const document = {
    querySelector: (selector: string) =>
      selector === ".sheet" ? sheet : notes[selector.includes("small") ? "small" : "turn"],
    querySelectorAll: () => buttons,
    createElement: () => pageStyle,
    head: { appendChild: <T>(element: T) => element },
  };
  new Function("document", "CSS", PAPER_SCRIPT)(document, { supports: () => phone });
  return {
    look: () => ({
      classes: sheet.className.replace("sheet ", ""),
      size: Math.round((parseFloat(papers[0]!.style.fontSize!) / 13) * 100),
      page: pageStyle.textContent.includes("landscape") ? "landscape" : "portrait",
      pressed: buttons.filter((b) => b.pressed === "true").map((b) => b.dataset.layout),
      notes: Object.entries(notes).flatMap(([name, note]) => (note.hidden ? [] : [name])),
    }),
    pick: (key: string) => buttons.find((b) => b.dataset.layout === key)!.click(),
    fits: () => papers.every((paper, i) => paper.offsetHeight <= halves[i]!.clientHeight),
  };
}

describe("The original and the copy on one sheet", () => {
  it("lie one above the other, a longer list closer together", () => {
    expect(open(4).look()).toEqual({ classes: "stacked", size: 100, page: "portrait", pressed: ["stacked"], notes: [] });
    expect(open(12).look()).toMatchObject({ classes: "stacked dense", size: 94, page: "portrait" });
  });

  it("lie side by side when the letters would get small, and always fit", () => {
    expect(open(20).look()).toMatchObject({ classes: "side dense", size: 100, page: "landscape", pressed: ["side"] });
    for (const lines of [1, 6, 7, 15, 30, 45, 60]) {
      const page = open(lines);
      expect(page.fits(), `${lines} lines`).toBe(true);
      page.pick("stacked");
      expect(page.fits(), `${lines} lines, stacked`).toBe(true);
      expect(page.look().page).toBe("portrait");
    }
    expect(open(60).look()).toMatchObject({ classes: "side dense", notes: ["small"] });
  });

  it("get a sheet each only where that may be picked, by itself for a long list", () => {
    const short = open(4, { separable: true });
    expect(short.look().pressed).toEqual(["stacked"]);
    short.pick("separate");
    expect(short.look()).toMatchObject({ classes: "separate", size: 100, page: "portrait", pressed: ["separate"] });
    expect(open(40, { separable: true }).look()).toMatchObject({ classes: "separate dense", size: 92 });
    // More than a page of them goes on to the next in the usual size
    expect(open(60, { separable: true }).look()).toMatchObject({ classes: "separate dense long", size: 100, notes: [] });
  });

  it("stay upright on a phone, which turns the page only by hand", () => {
    const page = open(20, { phone: true });
    expect(page.look()).toMatchObject({ classes: "stacked dense", page: "portrait", notes: [] });
    page.pick("side");
    expect(page.look()).toMatchObject({ page: "landscape", notes: ["turn"] });
  });

  it("carry the same text, with the choice of separate sheets only when asked for", () => {
    const parts = { title: "ใบทดสอบ", facts: ["เลขที่ <1>"], notices: ["ยกเลิก & คืน"], body: "<p>รายการ</p>", signatures: [["ผู้รับ", "ก <b>"]] as [string, string][] };
    const html = printPage(DEFAULT_SHOP, parts);
    for (const text of ["<div>เลขที่ &lt;1&gt;</div>", "ยกเลิก &amp; คืน", "<p>รายการ</p>", "(ก &lt;b&gt;)", DEFAULT_SHOP.tax_id]) {
      expect(html.split(text), text).toHaveLength(3);
    }
    for (const name of ["ต้นฉบับ", "สำเนา"]) expect(html.split(`>${name}<`)).toHaveLength(2);
    expect(html).not.toContain('data-layout="separate"');
    expect(printPage(DEFAULT_SHOP, { ...parts, separable: true })).toContain('data-layout="separate"');
  });
});
