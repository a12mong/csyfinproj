import { spawnSync } from "node:child_process";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { printOnly, straighten } from "../../src/modules/grn/document-image";
import { readDocumentPhoto } from "../../src/modules/grn/document-reader";

const page = (content: string, size = 1) =>
  sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${1200 * size}" height="${900 * size}" viewBox="0 0 1200 900"><rect width="1200" height="900" fill="#ddd"/>${content}</svg>`))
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

  it("keeps letters that stand on a line", async () => {
    const letter = '<path d="M600 180V240" stroke="#36c" stroke-width="6"/>';
    const lines = '<path d="M80 200H1100" stroke="#223" stroke-width="3"/>';
    const { at } = await pixels(await printOnly(await page(letter + lines), 2400));
    for (const y of [370, 400, 470]) expect(at(1200, y)).toBeLessThan(110);
    for (const x of [400, 1100, 1300, 2000]) expect(at(x, 400)).toBeGreaterThan(200);
  });

  // Made-up numbers, set out like a delivery note: the first row is printed over a line
  const bikes = [1, 2, 3, 4].map((n) => ({ frame: `MLETS12311123456${n}`, engine: `T35NE-01234${n}`, code: `TS1200010${n < 3 ? "A" : "B"}` }));
  const note = page(
    `<g font-family="DejaVu Sans, Arial, sans-serif" font-size="17" fill="#36b">
      <g fill="#222"><text x="420" y="60" font-size="24">(Delivery Noted)</text><text x="800" y="60">Trip No TL99120001</text>
        <text x="330" y="190">(Product Code)</text><text x="640" y="190">(Frame No)</text><text x="900" y="190">(Engine No)</text></g>
      ${bikes.map((b, i) => `<text x="100" y="${222 + i * 40}">${i + 1}</text><text x="340" y="${222 + i * 40}">${b.code}</text><text x="600" y="${222 + i * 40}">${b.frame}</text><text x="890" y="${222 + i * 40}">${b.engine}</text>`).join("")}
    </g><path d="M80 170H1120M80 210H1120M80 170V800M300 170V800M560 170V800M850 170V800M1120 170V800" stroke="#223" stroke-width="2" fill="none"/>`,
    2
  );

  it.skipIf(spawnSync("tesseract", ["--version"]).status !== 0)(
    "reads a delivery note that was photographed sideways",
    async () => {
      for (const turn of [90, 180]) {
        const read = await readDocumentPhoto(await sharp(await note).rotate(turn).jpeg().toBuffer());
        expect(read).toMatchObject({ delivery_note: true, supplier_doc_number: "TL99120001" });
        expect(read.bikes.map((b) => b.chassis_number)).toEqual(bikes.map((b) => b.frame));
        expect(read.bikes.map((b) => b.model_version)).toEqual(["TS1200", "TS1200", "TS1200", "TS1200"]);
        // On the line, a number is left out rather than read wrongly
        expect(["", bikes[0]!.engine]).toContain(read.bikes[0]!.engine_number);
        expect(read.bikes.slice(1).map((b) => b.engine_number)).toEqual(bikes.slice(1).map((b) => b.engine));
      }
    },
    60_000
  );
});
