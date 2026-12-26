import type { Random } from "./random.js";

export interface Model {
  name: string;
  /** Three characters that stand for the model in frame and engine numbers */
  letters: string;
  /** SKU: the "Version" column on the supplier's invoice */
  version: string;
  /** Price in the showroom, VAT included */
  price: number;
  colors: readonly string[];
  /** How often it sells, compared with the others */
  popularity: number;
}

/** Yamaha's names, with prices near the public ones. Versions, frame and engine numbers are invented. */
export const MODELS: readonly Model[] = [
  { name: "Finn 115i", letters: "FN1", version: "DM-FN115", price: 46500, colors: ["แดง-ดำ", "น้ำเงิน", "ขาว-เทา"], popularity: 10 },
  { name: "Fino 125", letters: "FA2", version: "DM-FA125", price: 52500, colors: ["ครีม-น้ำตาล", "แดง", "เขียว"], popularity: 8 },
  { name: "Fazzio Hybrid", letters: "FZ2", version: "DM-FZ125", price: 55900, colors: ["ขาว", "ฟ้า", "ดำ"], popularity: 9 },
  { name: "Grand Filano Hybrid", letters: "GF2", version: "DM-GF125", price: 66900, colors: ["เทา", "ขาว-ทอง", "น้ำเงินเข้ม"], popularity: 14 },
  { name: "Grand Filano Hybrid ABS", letters: "GF3", version: "DM-GF125A", price: 71400, colors: ["ดำด้าน", "แดงเข้ม"], popularity: 6 },
  { name: "PG-1", letters: "PG1", version: "DM-PG115", price: 64900, colors: ["เขียวทหาร", "ครีม", "ดำ"], popularity: 9 },
  { name: "Aerox 155", letters: "AX5", version: "DM-AX155", price: 73900, colors: ["ดำ-แดง", "น้ำเงิน", "เทา"], popularity: 11 },
  { name: "NMAX 155", letters: "NM5", version: "DM-NM155", price: 93400, colors: ["ดำ", "เทา", "แดง"], popularity: 10 },
  { name: "Exciter 155", letters: "EX5", version: "DM-EX155", price: 69900, colors: ["น้ำเงิน", "ดำ-แดง"], popularity: 6 },
  { name: "XSR155", letters: "XS5", version: "DM-XS155", price: 97500, colors: ["ดำ", "เงิน"], popularity: 4 },
  { name: "MT-15", letters: "MT5", version: "DM-MT155", price: 98500, colors: ["เทา-ฟ้า", "ดำ"], popularity: 3 },
  { name: "WR155R", letters: "WR5", version: "DM-WR155", price: 110500, colors: ["น้ำเงิน"], popularity: 3 },
];

/** Colour code on the supplier's papers: 010A, 010B, … */
export const colorCodeOf = (model: Model, color: string): string =>
  `010${String.fromCharCode(65 + model.colors.indexOf(color))}`;

/** What the shop pays for one, before VAT: the dealer's margin is about 6 % */
export const costOf = (model: Model): number => Math.round((model.price / 1.07) * 0.94 * 100) / 100;

export interface Bike {
  model: Model;
  color: string;
  year: number;
  chassis: string;
  engine: string;
}

/** Bikes with running numbers, as they come from a factory. */
export class Factory {
  private serial = 210_000;

  constructor(private readonly random: Random) {}

  make(model: Model, year: number): Bike {
    this.serial += this.random.int(3, 57);
    return {
      model,
      color: this.random.pick(model.colors),
      year,
      chassis: `MLEDM${model.letters}0T0${this.serial}`,
      engine: `DM${model.letters}E${this.serial + 1_400}`,
    };
  }
}

export interface PartLine {
  number: string;
  name: string;
  type: "part" | "accessory";
  /** Supplier's list price and the shop's price, for one piece */
  list: number;
  price: number;
  /** Pieces in one delivery */
  usual: number;
}

export const PARTS: readonly PartLine[] = [
  { number: "DM-OIL-08", name: "น้ำมันเครื่อง 4T ออโตเมติก 0.8 ลิตร", type: "part", list: 145, price: 165, usual: 48 },
  { number: "DM-OIL-10", name: "น้ำมันเครื่อง 4T กึ่งสังเคราะห์ 1 ลิตร", type: "part", list: 215, price: 240, usual: 36 },
  { number: "DM-GEAR-10", name: "น้ำมันเฟืองท้าย 100 มล.", type: "part", list: 48, price: 60, usual: 40 },
  { number: "DM-BRK-F1", name: "ผ้าดิสก์เบรกหน้า", type: "part", list: 230, price: 280, usual: 12 },
  { number: "DM-BRK-R1", name: "ผ้าเบรกหลัง", type: "part", list: 190, price: 240, usual: 12 },
  { number: "DM-BELT-125", name: "สายพานรถออโตเมติก 125", type: "part", list: 520, price: 620, usual: 8 },
  { number: "DM-BELT-155", name: "สายพานรถออโตเมติก 155", type: "part", list: 690, price: 820, usual: 6 },
  { number: "DM-AIR-125", name: "ไส้กรองอากาศ 125", type: "part", list: 165, price: 210, usual: 10 },
  { number: "DM-PLUG-01", name: "หัวเทียน", type: "part", list: 85, price: 120, usual: 24 },
  { number: "DM-BATT-5A", name: "แบตเตอรี่ 12V 5A", type: "part", list: 680, price: 850, usual: 6 },
  { number: "DM-TIRE-80", name: "ยางนอก 80/90-14", type: "part", list: 620, price: 760, usual: 8 },
  { number: "DM-TIRE-110", name: "ยางนอก 110/70-13", type: "part", list: 1180, price: 1450, usual: 4 },
  { number: "DM-BULB-LED", name: "หลอดไฟหน้า LED", type: "part", list: 260, price: 350, usual: 8 },
  { number: "DM-MIRR-01", name: "กระจกมองข้าง (คู่)", type: "part", list: 240, price: 320, usual: 8 },
];

export const ACCESSORIES: readonly PartLine[] = [
  { number: "DM-HELM-01", name: "หมวกกันน็อกครึ่งใบ", type: "accessory", list: 320, price: 450, usual: 24 },
  { number: "DM-HELM-02", name: "หมวกกันน็อกเต็มใบ", type: "accessory", list: 890, price: 1290, usual: 8 },
  { number: "DM-RACK-01", name: "แร็คท้ายพร้อมกล่อง 35 ลิตร", type: "accessory", list: 1450, price: 1990, usual: 6 },
  { number: "DM-MAT-01", name: "ยางปูพื้น", type: "accessory", list: 180, price: 290, usual: 14 },
  { number: "DM-SCRN-01", name: "ฟิล์มกันรอยเรือนไมล์", type: "accessory", list: 95, price: 190, usual: 16 },
  { number: "DM-LOCK-01", name: "กุญแจล็อกดิสก์", type: "accessory", list: 260, price: 390, usual: 8 },
];

/** Not counted in stock */
export const SERVICES = [
  { name: "พ.ร.บ. และภาษีประจำปี", price: 750 },
  { name: "ค่าจดทะเบียนรถใหม่", price: 1200 },
  { name: "ประกันรถหาย 1 ปี", price: 1690 },
] as const;
