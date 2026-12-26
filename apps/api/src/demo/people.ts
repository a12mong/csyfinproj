import type { Random } from "./random.js";

// Everyone here is invented, and nothing leads to a real person or company:
//   - names are drawn from a list of first names and a list of last names
//   - ID and tax numbers have a wrong check digit, so nobody can hold them
//   - phone numbers begin with 01, which has not been in use since 2006

const FIRST_NAMES = [
  "สมชาย", "สมหญิง", "วิชัย", "มาลี", "ประสิทธิ์", "สุนีย์", "อนุชา", "กมลชนก", "ธนากร", "ปิยะดา",
  "ณัฐพล", "ศิริพร", "วีระ", "จันทร์เพ็ญ", "เอกชัย", "รัตนา", "ชัยวัฒน์", "พรทิพย์", "สุรศักดิ์", "อรทัย",
  "กิตติพงษ์", "นภาพร", "ธีรพงศ์", "วันเพ็ญ", "อภิชาติ", "สุภาพร", "พงศกร", "ดวงใจ", "ศักดิ์ดา", "ชลธิชา",
  "ปรีชา", "เบญจมาศ", "ไพโรจน์", "กาญจนา", "ภานุวัฒน์", "ลัดดา", "บุญเลิศ", "อัมพร", "จักรพันธ์", "นิตยา",
  "สุเมธ", "พัชรี", "ทวีศักดิ์", "สายฝน", "คมสันต์", "ปาริชาติ", "อดิศักดิ์", "มณีรัตน์", "ยุทธนา", "วราภรณ์",
] as const;

const LAST_NAMES = [
  "ใจงามดี", "ทองสุกใส", "ศรีวังทอง", "บุญรอดพ้น", "แก้วมณีวงศ์", "สุขเกษมศรี", "พูนทวีผล", "รุ่งเรืองชัย",
  "มั่นคงดี", "ชื่นบานใจ", "วงศ์ทองคำ", "สายน้ำใส", "ดีพร้อมสุข", "เพชรน้ำงาม", "นาคสวัสดิ์", "ขยันยิ่ง",
  "โพธิ์ทองแท้", "สิงห์คำหล้า", "จันทร์แจ่มใส", "ยิ้มละไม", "คำแสงดี", "อินทร์แก้วกล้า", "หอมหวนใจ", "ปานทองดี",
  "ไชยวงษา", "พันธุ์ดีงาม", "แสนสุขใจ", "กล้าหาญชัย", "สมบูรณ์ผล", "ลือชาวงศ์", "ทวีทรัพย์สิน", "เจริญวัยดี",
] as const;

const TAMBONS = ["บ้านใหม่", "หนองบัว", "ท่าช้าง", "โคกสูง", "ดอนแก้ว", "บ้านกลาง", "หนองแวง", "ในเมือง", "ทุ่งนา", "วังทอง"] as const;

const checkDigit = (twelve: string) =>
  (11 - ([...twelve].reduce((sum, digit, i) => sum + Number(digit) * (13 - i), 0) % 11)) % 10;

/** 13 digits that look like a Thai ID or tax number and fail its check */
export function invalidId(twelve: string): string {
  return twelve + ((checkDigit(twelve) + 5) % 10);
}

export interface Person {
  name: string;
  phone: string;
  id_card_number: string;
  address: string;
}

const digits = (random: Random, length: number) => Array.from({ length }, () => random.int(0, 9)).join("");

/** Never the same person twice. */
export class People {
  private readonly used = new Set<string>();
  private firstNames: string[] = [];
  private lastNames: string[] = [];

  constructor(private readonly random: Random) {}

  /** Names and numbers of customers who are there already */
  avoid(values: Iterable<string | null>): void {
    for (const value of values) if (value) this.used.add(value);
  }

  private once(make: () => string): string {
    for (;;) {
      const value = make();
      if (this.used.has(value)) continue;
      this.used.add(value);
      return value;
    }
  }

  /** Each name comes round once before any comes again: no two of the same first name on one page */
  private name(): string {
    if (this.firstNames.length === 0) this.firstNames = this.random.shuffle([...FIRST_NAMES]);
    if (this.lastNames.length === 0) this.lastNames = this.random.shuffle([...LAST_NAMES]);
    return `${this.firstNames.pop()!} ${this.lastNames.pop()!}`;
  }

  phone(): string {
    return this.once(() => `01${digits(this.random, 8)}`);
  }

  taxId(): string {
    return this.once(() => invalidId(`0${this.random.int(1, 9)}${digits(this.random, 10)}`));
  }

  address(): string {
    const { random } = this;
    return `${random.int(1, 299)}${random.chance(0.4) ? `/${random.int(1, 40)}` : ""} หมู่ ${random.int(1, 14)} ต.${random.pick(TAMBONS)} อ.เมือง`;
  }

  next(): Person {
    const { random } = this;
    return {
      name: this.once(() => this.name()),
      phone: this.phone(),
      id_card_number: this.once(() => invalidId(`${random.int(1, 5)}${digits(random, 11)}`)),
      address: this.address(),
    };
  }
}

// ─── Companies ────────────────────────────────────────────────────────────────

export const BIKE_SUPPLIER = "บริษัท สยามสองล้อ ดิสทริบิวชั่น จำกัด";
export const PARTS_SUPPLIER = "บริษัท อะไหล่ยนต์รุ่งโรจน์ จำกัด";
export const ACCESSORY_SUPPLIER = "ห้างหุ้นส่วนจำกัด หมวกดีการค้า";

export const FINANCE_COMPANIES = [
  { name: "บริษัท ทรัพย์ทวีพูน ลีสซิ่ง จำกัด", letters: "SP" },
  { name: "บริษัท รุ่งวัฒนา มอเตอร์ลีส จำกัด", letters: "RW" },
  { name: "บริษัท ใจดีเช่าซื้อ จำกัด", letters: "JD" },
] as const;

/** Small shops in other districts that buy wholesale */
export const DEALERS = [
  "ร้าน ป.เจริญยนต์ ท่าช้าง",
  "ร้าน หนองบัวมอเตอร์ไซค์",
  "หจก. โคกสูงยานยนต์",
] as const;
