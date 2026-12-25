import sharp from "sharp";

/**
 * Gets a photo of a document ready for reading: lays it straight, makes blurred
 * letters sharp and takes the lines of tables away. Tesseract reads slanted or
 * blurred print badly, and can lose whole rows between table lines.
 */

/** Slants beyond this are not looked for; people hold a phone straighter than that. */
const MAX_SLANT = 6;

/** How many degrees the print slants. Its lines are where light and dark change most from row to row. */
async function slantOf(photo: Buffer): Promise<number> {
  const { data, info } = await sharp(photo).grayscale().resize({ width: 1000 }).raw().toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  let best = { slant: 0, sharpness: -1 };
  for (let slant = -MAX_SLANT; slant <= MAX_SLANT; slant += 0.25) {
    const rise = Math.tan((slant * Math.PI) / 180);
    const edges = new Float64Array(height + 2 * width);
    for (let y = 1; y < height; y++) {
      // Every third pixel, starting elsewhere on each row, is enough
      for (let x = (y * 7) % 3; x < width; x += 3) {
        const at = y * width + x;
        edges[Math.round(y - x * rise) + width]! += Math.abs(data[at]! - data[at - width]!);
      }
    }
    let sharpness = 0;
    for (let i = 1; i < edges.length; i++) sharpness += (edges[i]! - edges[i - 1]!) ** 2;
    if (sharpness > best.sharpness) best = { slant, sharpness };
  }
  return best.slant;
}

/** The photo laid straight, or as it is when it is straight enough. */
export async function straighten(photo: Buffer): Promise<Buffer> {
  const slant = await slantOf(photo);
  if (Math.abs(slant) < 0.5) return photo;
  return sharp(photo).rotate(-slant, { background: "#999" }).png({ compressionLevel: 1 }).toBuffer();
}

/** The photo in greys, `width` pixels wide, with crisp letters and without the lines of tables. */
export async function printOnly(photo: Buffer, width: number): Promise<Buffer> {
  const { data, info } = await sharp(photo)
    .grayscale()
    .resize({ width })
    .sharpen({ sigma: 3, m1: 2, m2: 4 })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { height } = info;
  // The paper's own brightness around each pixel: photos have shadows
  const paper = await sharp(await sharp(data, { raw: info }).resize({ width: 40 }).png().toBuffer())
    .grayscale()
    .resize({ width, height, fit: "fill" })
    .raw()
    .toBuffer();

  const dark = (at: number) => data[at]! < paper[at]! * 0.75;
  const longest = Math.round(width * 0.04); // no letter is this long
  const line = new Uint8Array(data.length);
  const mark = (start: number, end: number, step: number) => {
    if ((end - start) / step >= longest) for (let at = start; at < end; at += step) line[at] = 1;
  };
  const sweep = (count: number, first: (i: number) => number, length: number, step: number) => {
    for (let i = 0; i < count; i++) {
      const from = first(i);
      let start = -1;
      for (let n = 0; n <= length; n++) {
        const at = from + n * step;
        if (n < length && dark(at)) {
          if (start < 0) start = at;
        } else if (start >= 0) {
          mark(start, at, step);
          start = -1;
        }
      }
    }
  };
  sweep(height, (y) => y * width, width, 1);
  sweep(width, (x) => x, height, width);

  // Lines have soft edges, so what lies next to one goes too
  for (let at = 0; at < line.length; at++) {
    if (!line[at]) continue;
    for (const near of [at, at - 1, at + 1, at - 2, at + 2, at - width, at + width, at - 2 * width, at + 2 * width]) {
      if (near >= 0 && near < data.length) data[near] = paper[near]!;
    }
  }
  return sharp(data, { raw: info }).png({ compressionLevel: 1 }).toBuffer();
}
