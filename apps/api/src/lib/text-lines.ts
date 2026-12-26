// Breaks text into lines and measures it as the browser will print it, so that the
// server can lay out a page to the millimetre. The widths are those of the Sarabun
// font, which the print pages load from this server (see fonts.ts).

/** Thousandths of the font size, from the space to "~" and from ก to ๛ */
const WIDTHS = {
  regular: {
    latin: [
      243, 237, 354, 686, 529, 903, 668, 192, 318, 318, 448, 607, 252, 340, 252, 415, 550, 550, 550, 550, 550,
      550, 550, 550, 550, 550, 252, 252, 607, 607, 607, 454, 795, 596, 589, 585, 623, 552, 550, 636, 678, 292,
      440, 605, 548, 798, 682, 661, 573, 661, 581, 529, 558, 657, 602, 831, 605, 573, 567, 308, 382, 308, 585,
      323, 400, 514, 542, 473, 542, 518, 331, 541, 558, 245, 247, 487, 291, 839, 549, 557, 545, 545, 350, 416,
      377, 552, 479, 668, 460, 462, 451, 320, 242, 320, 607,
    ],
    thai: [
      576, 594, 606, 603, 607, 638, 454, 556, 570, 606, 616, 807, 830, 612, 612, 539, 708, 831, 831, 592, 607,
      581, 657, 542, 637, 645, 655, 622, 622, 720, 720, 616, 614, 572, 484, 581, 580, 612, 512, 602, 677, 580,
      636, 720, 587, 565, 546, 534, 0, 485, 485, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 589, 310, 579, 379, 378, 390,
      293, 621, 0, 0, 0, 0, 0, 0, 0, 0, 621, 660, 676, 685, 694, 678, 678, 675, 744, 674, 692, 767, 1020,
    ],
  },
  bold: {
    latin: [
      233, 256, 405, 707, 541, 968, 697, 205, 354, 354, 448, 617, 291, 340, 291, 468, 565, 565, 565, 565, 565,
      565, 565, 565, 565, 565, 291, 291, 617, 617, 617, 471, 805, 641, 606, 620, 642, 571, 574, 653, 692, 323,
      492, 656, 565, 816, 699, 690, 590, 690, 596, 551, 590, 662, 647, 874, 655, 628, 592, 332, 385, 332, 599,
      358, 400, 529, 558, 492, 558, 542, 377, 555, 567, 273, 279, 533, 301, 846, 563, 579, 565, 565, 397, 441,
      420, 561, 528, 707, 520, 505, 476, 350, 257, 350, 617,
    ],
    thai: [
      597, 632, 656, 624, 628, 679, 482, 571, 594, 650, 667, 832, 849, 622, 622, 573, 761, 876, 884, 614, 628,
      598, 678, 584, 650, 651, 669, 649, 649, 739, 739, 630, 630, 587, 498, 598, 600, 622, 535, 624, 718, 600,
      645, 739, 601, 584, 574, 548, 0, 510, 510, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 603, 326, 616, 409, 425, 449,
      304, 666, 0, 0, 0, 0, 0, 0, 0, 0, 626, 666, 691, 716, 709, 688, 688, 673, 793, 684, 700, 831, 1055,
    ],
  },
};
const LATIN = 0x20;
const THAI = 0x0e01;
/** Any other sign, e.g. a dash. Rather too wide than too narrow */
const OTHER = 850;

export interface Font {
  /** In millimetres */
  size: number;
  bold?: boolean;
}

/** Width in millimetres. */
export function widthOf(text: string, { size, bold = false }: Font): number {
  const { latin, thai } = bold ? WIDTHS.bold : WIDTHS.regular;
  let width = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    width += (char === "·" ? 291 : (latin[code - LATIN] ?? thai[code - THAI])) ?? OTHER;
  }
  return (width / 1000) * size;
}

const words = new Intl.Segmenter("th", { granularity: "word" });
const letters = new Intl.Segmenter("th", { granularity: "grapheme" });

/** The pieces a line may be broken between. Thai has no spaces: its words come from a dictionary. */
function pieces(text: string): string[] {
  const parts: string[] = [];
  for (const run of text.match(/\s+|[\u0e00-\u0e7f]+|[^\s\u0e00-\u0e7f]+/g) ?? []) {
    const isThai = /^[\u0e00-\u0e7f]/.test(run);
    parts.push(...(isThai ? [...words.segment(run)].map((s) => s.segment) : [run]));
  }
  // Signs stay with the word that they belong to
  const joined: string[] = [];
  for (const part of parts) {
    const before = joined.at(-1);
    if (before && !/\s$/.test(before) && (/^[)\]}.,:;!?%ๆฯ"”]/.test(part) || /[([{"“]$/.test(before))) joined[joined.length - 1] += part;
    else joined.push(part);
  }
  return joined;
}

/** Width of the longest piece that a line can't be broken in, e.g. a figure or a document number. */
export const longestPiece = (text: string, font: Font): number =>
  Math.max(0, ...pieces(text).map((piece) => widthOf(piece.trim(), font)));

/** The text in lines no wider than `width` millimetres. Never empty. */
export function breakLines(text: string, width: number, font: Font): string[] {
  const lines: string[] = [];
  let line = "";
  const add = (piece: string) => {
    if (widthOf((line + piece).trimEnd(), font) <= width) {
      line += piece;
      return true;
    }
    return false;
  };
  for (const piece of pieces(text.replace(/\s+/g, " ").trim())) {
    if (add(piece)) continue;
    if (line.trim()) lines.push(line.trimEnd());
    line = "";
    if (add(piece.trimStart())) continue;
    // Longer than a line by itself
    for (const { segment } of letters.segment(piece)) {
      if (add(segment)) continue;
      if (line) lines.push(line);
      line = segment;
    }
  }
  if (line.trim() || lines.length === 0) lines.push(line.trimEnd());
  return lines;
}

/**
 * The text for a place that never grows, as high as `lines` lines. Text that is too
 * long gets smaller letters, and with them more lines. Only at half the size, with
 * twice the lines, is the end left out.
 */
export function fitLines(text: string, width: number, lines: number, font: Font): { lines: string[]; scale: number } {
  for (let percent = 100; ; percent -= 5) {
    const scale = percent / 100;
    const room = Math.floor((lines * 100) / percent);
    const broken = breakLines(text, width, { ...font, size: font.size * scale });
    if (broken.length <= room) return { lines: broken, scale };
    if (percent <= 50) return { lines: [...broken.slice(0, room - 1), broken[room - 1]!.replace(/.{2}$/u, "…")], scale };
  }
}
