import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { printOnly, straighten } from "../../src/modules/grn/document-image";

const page = (content: string) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#ddd"/>${content}</svg>`))
    .png()
    .toBuffer();
/** Something like lines of print: rows of short strokes */
const print = Array.from({ length: 20 }, (_, row) =>
  Array.from({ length: 40 }, (_, i) => `<rect x="${100 + i * 24}" y="${100 + row * 35}" width="14" height="14" fill="#222"/>`).join("")
).join("");

async function pixels(image: Buffer) {
  const { data, info } = await sharp(image).grayscale().raw().toBuffer({ resolveWithObject: true });
  return { at: (x: number, y: number) => data[y * info.width + x]!, ...info };
}
/** Rows across the middle of the page without any print: there are many only when it is straight */
async function emptyRows(image: Buffer) {
  const { at, width, height } = await pixels(image);
  let count = 0;
  for (let y = Math.round(height * 0.3); y < height * 0.6; y++) {
    let empty = true;
    for (let x = Math.round(width * 0.25); x < width * 0.75; x++) if (at(x, y) < 100) empty = false;
    if (empty) count++;
  }
  return count;
}

describe("Photos of documents", () => {
  it("lays a slanted page straight, and leaves a straight one alone", async () => {
    const straight = await page(print);
    expect(await straighten(straight)).toBe(straight);
    for (const degrees of [-3, 4]) {
      const slanted = await sharp(straight).rotate(degrees, { background: "#777" }).png().toBuffer();
      expect(await emptyRows(slanted)).toBe(0);
      expect(await emptyRows(await straighten(slanted))).toBeGreaterThan(80);
    }
  });

  it("takes away the lines of a table and keeps the print", async () => {
    const lines = '<path d="M80 90H1100M80 125H1100M80 90V800M1100 90V800" stroke="#222" stroke-width="2"/>';
    const { at, width } = await pixels(await printOnly(await page(print + lines), 2400));
    expect(width).toBe(2400);
    // On the lines, twice as large
    for (const [x, y] of [[500, 180], [1400, 250], [160, 900], [2200, 1000]]) expect(at(x!, y!)).toBeGreaterThan(140);
    // In the strokes
    for (const [x, y] of [[214, 214], [262, 214], [1174, 704]]) expect(at(x!, y!)).toBeLessThan(60);
  });
});
