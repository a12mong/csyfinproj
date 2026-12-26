import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

// Pictures that stand in for photos: each says on its face that it is a sample.
// The server has no fonts, so the figures on a slip come from a strip of digits.

const FOLDER = fileURLToPath(new URL("../../prisma/demo/", import.meta.url));
const file = (name: string) => path.join(FOLDER, name);

const CHARACTERS = "0123456789,./:";
const CELL = { width: 18, height: 36 };
const LEFT = 28;

let digits: Map<string, Buffer> | null = null;

async function loadDigits(): Promise<Map<string, Buffer>> {
  const strip = file("digits.png");
  const cells = await Promise.all(
    [...CHARACTERS].map(async (character, i): Promise<[string, Buffer]> => [
      character,
      await sharp(strip).extract({ left: i * CELL.width, top: 0, ...CELL }).png().toBuffer(),
    ])
  );
  return new Map(cells);
}

/** A transfer slip with this amount, dated now. */
export async function slip(amount: number): Promise<Buffer> {
  digits ??= await loadDigits();
  const cells = digits;
  const now = new Date(Date.now() + 7 * 3_600_000).toISOString();
  const [year, month, day] = now.slice(0, 10).split("-") as [string, string, string];
  const lines = [
    { top: 316, text: amount.toLocaleString("en-US", { minimumFractionDigits: 2 }) },
    { top: 402, text: `${day}/${month}/${Number(year) + 543} ${now.slice(11, 16)}` },
    { top: 488, text: now.replace(/\D/g, "").slice(0, 17) },
  ];
  const overlays = lines.flatMap(({ top, text }) =>
    [...text].flatMap((character, i) => {
      const input = cells.get(character);
      return input ? [{ input, top, left: LEFT + i * CELL.width }] : [];
    })
  );
  return sharp(file("slip.png")).composite(overlays).png({ palette: true }).toBuffer();
}

/** Stands in for a photo of a supplier's document */
export const paper = (): Promise<Buffer> => sharp(file("paper.png")).png({ palette: true }).toBuffer();

/** Stands in for a photo of a customer's ID card */
export const idCard = (): Promise<Buffer> => sharp(file("id-card.png")).png({ palette: true }).toBuffer();
