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

/** Each pixel of a one-channel picture as bright as its surroundings. */
async function surroundings(data: Buffer, width: number, height: number): Promise<Buffer> {
  const small = await sharp(data, { raw: { width, height, channels: 1 } }).resize({ width: 40 }).png().toBuffer();
  return sharp(small).grayscale().resize({ width, height, fit: "fill" }).raw().toBuffer();
}

/**
 * The photo in greys, `width` pixels wide, with crisp letters and without the
 * lines of tables or shadows. Forms are often printed a little off, so that a row stands on
 * a line: letters keep the strokes that cross it.
 */
export async function printOnly(photo: Buffer, width: number): Promise<Buffer> {
  // Blue ink is darkest in the red of a photo, and black is dark in every colour
  const colours = sharp(photo).toColourspace("srgb").removeAlpha().resize({ width });
  const { data: rgb, info: size } = await colours.clone().raw().toBuffer({ resolveWithObject: true });
  const { height } = size;
  const info = { width, height, channels: 1 } as const;
  const data = await sharp(await colours.clone().extractChannel("red").png({ compressionLevel: 1 }).toBuffer())
    .grayscale()
    .sharpen({ sigma: 3, m1: 2, m2: 4 })
    .raw()
    .toBuffer();
  const blue = Buffer.alloc(width * height);
  for (let i = 0, p = 0; i < blue.length; i++, p += 3) {
    blue[i] = Math.max(0, Math.min(255, 128 + rgb[p + 2]! - rgb[p]!));
  }
  // The paper's own brightness and colour around each pixel: photos have shadows
  const [paper, usualBlue] = await Promise.all([surroundings(data, width, height), surroundings(blue, width, height)]);

  /** Of every dark pixel, the length of the dark stretch it is in, along rows (step 1) or columns. */
  const stretches = (count: number, first: (i: number) => number, length: number, step: number) => {
    const found = new Uint16Array(data.length);
    for (let i = 0; i < count; i++) {
      let start = -1;
      for (let n = 0, at = first(i); n <= length; n++, at += step) {
        if (n < length && data[at]! < paper[at]! * 0.75) {
          if (start < 0) start = n;
        } else if (start >= 0) {
          for (let k = start; k < n; k++) found[first(i) + k * step] = n - start;
          start = -1;
        }
      }
    }
    return found;
  };
  const row = (y: number) => y * width;
  const column = (x: number) => x;
  const across = stretches(height, row, width, 1);
  const down = stretches(width, column, height, width);

  const longest = Math.round(width * 0.04); // no letter is this long
  const erase = (along: Uint16Array, thick: Uint16Array, count: number, first: (i: number) => number, length: number, step: number, side: number) => {
    for (let i = 0; i < count; i++) {
      for (let n = 0; n < length; n++) {
        const start = first(i) + n * step;
        const long = along[start]!;
        if (long < longest) continue;
        const usual = [...Array(long).keys()].map((k) => thick[start + k * step]!).sort((a, b) => a - b)[Math.floor(long / 4)]!;
        for (let k = 0; k < long; k++) {
          const at = start + k * step;
          if (thick[at]! > usual * 1.5 + 2) continue; // a stroke of a letter crosses the line here
          // Lines have soft edges, so what lies next to one goes too
          for (let near = at - 2 * side; near <= at + 2 * side; near += side) {
            if (near < 0 || near >= data.length) continue;
            // Where the line hid blue print, its colour still shows
            const ink = Math.max(0, Math.min(1, (blue[near]! - usualBlue[near]! - 12) / 60));
            data[near] = Math.round(paper[near]! * (1 - 0.7 * ink));
          }
        }
        n += long - 1;
      }
    }
  };
  erase(across, down, height, row, width, 1, width);
  erase(down, across, width, column, height, width, 1);
  // On paper that is white everywhere, small words are not taken for dirt
  for (let at = 0; at < data.length; at++) data[at] = Math.min(255, Math.round((data[at]! / Math.max(1, paper[at]!)) * 262));
  return sharp(data, { raw: info }).png({ compressionLevel: 1 }).toBuffer();
}
