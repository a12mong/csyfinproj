import sharp from "sharp";

export interface PrintedBike {
  code: string;
  color: string;
  frame: string;
  engine: string;
}

/**
 * A delivery note set out like Yamaha's form, with made-up numbers: headings, a
 * first row that is printed over a line of the table, and the number of bikes at
 * the bottom. Everything a photo reader has to cope with but the photographer.
 */
export function drawDeliveryNote(bikes: PrintedBike[], { trip = "TL99120001", count = bikes.length, size = 2 } = {}): Promise<Buffer> {
  const text = (x: number, y: number, content: string, extra = "") => `<text x="${x}" y="${y}" ${extra}>${content}</text>`;
  const row = (b: PrintedBike, i: number) => {
    const y = 402 + i * 27.6;
    return (
      text(76, y, String(i + 1)) + text(391, y, b.code) + text(556, y, b.color, 'text-anchor="middle"') + text(630, y, b.frame) + text(834, y, b.engine)
    );
  };
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${1125 * size}" height="${1500 * size}" viewBox="0 0 1125 1500">
    <rect width="1125" height="1500" fill="#d9d9d6"/>
    <g font-family="Liberation Sans, Arial, DejaVu Sans, Noto Sans Thai, sans-serif" font-size="16" fill="#223">
      ${text(596, 190, "ใบแจ้งรายการขนส่งสินค้า (Delivery Noted)", 'text-anchor="middle" font-size="18" font-weight="bold"')}
      <g font-weight="bold" text-anchor="middle">
        ${text(77, 379, "(No)")}${text(171, 379, "(SI &amp; Line)")}${text(306, 379, "(Customer Order)")}${text(442, 379, "(Product Code)")}
        ${text(556, 379, "(Color)")}${text(700, 379, "(Frame No)")}${text(884, 379, "(Engine No)")}${text(1043, 379, "(Accessories/Other)", 'font-size="14"')}
      </g>
      ${text(904, 104, "Trip No", 'font-weight="bold"')}${text(834, 1243, "จำนวน.....................................................คัน")}
      <g fill="#3c5fae">${text(960, 98, trip)}${bikes.map(row).join("")}${count ? text(987, 1222, String(count)) : ""}</g>
    </g>
    <path d="M50 335H1110M50 390H1110M50 335V1105H1110V335M108 335V1105M236 335V1105M378 335V1105M509 335V1105M605 335V1105M795 335V1105M975 335V1105M50 1175H1110" stroke="#334" stroke-width="2" fill="none"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 88 }).toBuffer();
}
