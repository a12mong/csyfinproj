import { discountedUnitCost, normalizeCode, toSatang, vatOn } from "../../lib/document-math.js";
import type { Place, TableRow } from "./document-table.js";

/**
 * Turns the text of a Yamaha tax invoice (read from a photo, or copied from a
 * PDF or spreadsheet) into the fields of the receiving form.
 *
 * Text read from a photo has mistakes: a lost decimal point, 3 for 8, S for 5.
 * Money is therefore only trusted when it adds up (quantity x discounted price
 * = amount), and repaired when exactly one reading adds up. Everything that has
 * no such check, or fails it, is listed in `check` for staff to compare with
 * the paper.
 */

export interface ParsedPart {
  part_number: string;
  description: string;
  quantity: number | null;
  list_price: number | null;
  discount_percent: number;
  amount: number;
  check: string[];
}

export interface ParsedBike {
  description: string;
  model_version: string | null;
  model_code: string | null;
  color: string | null;
  chassis_number: string;
  engine_number: string;
  unit_cost: number | null;
  check: string[];
  /** Only in the readings of a photo: see SeenBike */
  frame_text?: string;
}

/** What one reading of a photo saw of a bike; empty where it saw nothing */
export type SeenBike = Pick<ParsedBike, "chassis_number" | "engine_number" | "model_version" | "model_code" | "color"> & {
  /** What stood where the frame number is, when it had too many or too few characters */
  frame_text?: string;
};

/** A bike on a photo that was read several times */
export interface ReadBike extends ParsedBike {
  /** What each reading saw. Without a photo there is nothing to doubt */
  seen?: SeenBike[];
  /** Where it is on the picture of the table, and of which page that is, counted from 0 */
  place?: Place;
  sheet?: number;
}

export interface ParsedDocument {
  document_type: "motorcycle" | "parts" | null;
  supplier_name: string | null;
  supplier_tax_id: string | null;
  supplier_branch: string | null;
  supplier_account_code: string | null;
  supplier_doc_number: string | null;
  document_date: string | null;
  due_date: string | null;
  payment_terms: string | null;
  order_number: string | null;
  order_date: string | null;
  picking_slip_number: string | null;
  carrier: string | null;
  vat_rate: number | null;
  /** The three totals are filled in together, when they agree with each other */
  document_subtotal: number | null;
  document_vat: number | null;
  document_total: number | null;
  parts: ParsedPart[];
  bikes: ParsedBike[];
  /** The supplier's delivery note, which has product codes but no names of models or prices */
  delivery_note: true | null;
}

const THAI = "\\u0E00-\\u0E7F";
const THAI_MONTHS = [
  "มกราคม", "กุมภาพันธ์", "มีนาคม", "เมษายน", "พฤษภาคม", "มิถุนายน",
  "กรกฎาคม", "สิงหาคม", "กันยายน", "ตุลาคม", "พฤศจิกายน", "ธันวาคม",
];

// ─── Text clean-up ────────────────────────────────────────────────────────────

/** Photo reading puts a space between Thai letters; close those gaps. */
function cleanText(raw: string): string[] {
  let text = raw.normalize("NFC").replace(/\r/g, "");
  const thaiLetters = text.match(new RegExp(`[${THAI}]`, "g"))?.length ?? 0;
  const gap = new RegExp(`(?<=[${THAI}])[ ](?=[${THAI}])`, "g");
  const gaps = text.match(gap)?.length ?? 0;
  if (thaiLetters > 0 && gaps / thaiLetters > 0.3) text = text.replace(gap, "");
  return text
    .replace(/\u0E4D([\u0E48-\u0E4B]?)\u0E32/g, "$1\u0E33") // ํ + า → ำ
    .split("\n")
    .map((l) => l.replace(/[ \t\u00A0]+/g, " ").trim())
    .filter((l) => l !== "" && l.length <= 400); // no line of an invoice is longer
}

// ─── Dates ────────────────────────────────────────────────────────────────────

function isoFrom(day: number, month: number, year: number): string | null {
  let y = year;
  if (y < 100) y += y >= 60 ? 1957 : 2000; // 69 = B.E. 2569, 26 = 2026
  if (y >= 2400) y -= 543;
  const iso = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  const d = new Date(iso);
  return !isNaN(d.getTime()) && d.toISOString().startsWith(iso) ? iso : null;
}

function datesIn(line: string): string[] {
  const found: Array<{ at: number; iso: string }> = [];
  for (const m of line.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})\b/g)) {
    const iso = isoFrom(Number(m[1]), Number(m[2]), Number(m[3]));
    if (iso) found.push({ at: m.index, iso });
  }
  for (const m of line.matchAll(new RegExp(`(\\d{1,2}) ?(${THAI_MONTHS.join("|")}) ?(\\d{4})`, "g"))) {
    const iso = isoFrom(Number(m[1]), THAI_MONTHS.indexOf(m[2]!) + 1, Number(m[3]));
    if (iso) found.push({ at: m.index, iso });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.iso);
}

// ─── Part lines ───────────────────────────────────────────────────────────────

/** "1,114.51" → 1114.51; also takes a separator misread as a dot ("1.114.51"). */
const money = (s: string) => Number(s.replace(/[.,](?=\d{3}(?!\d))/g, "").replace(/,/g, ""));
const MONEY = "\\d{1,3}(?:[.,]\\d{3})*\\.\\d{2}|\\d+\\.\\d{2}";

/** Yamaha part numbers: 12345-12345, ABC-12345-00, 12345-123J0 */
const PART_NUMBER = /^[A-Z0-9]{5}-[A-Z0-9]{5}(-[A-Z0-9]{2}){0,2}$|^[A-Z0-9]{3}-[A-Z0-9]{5}(-[A-Z0-9]{2}){1,2}$/;

/** An empty name, or one with leftovers of misread letters in it */
const looksGarbled = (name: string) => !name || /[!|]|\([^)]*$/.test(name);

interface RawPart {
  partNumber: string;
  description: string;
  quantity: number | null;
  price: string;
  discount: number | null;
  amount: number;
}

function matchPartLine(line: string): RawPart | null {
  // "J" is sometimes read as the Thai letter "ง"
  const text = line
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/^([A-Z0-9]{3,5}-[A-Z0-9]{1,4}) ?ง ?(?=\d)/, "$1J");
  const head = /^([A-Za-z0-9]{3,5}-[A-Za-z0-9]{3,6}(?:-[A-Za-z0-9]{2}){0,2})\s+(.+)$/.exec(text);
  if (!head) return null;

  // Read from the right: amount, discount (a number, or marks for none), price, quantity
  const tail =
    /^(.*?)\s+\|?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*\|?\s*(?:(?<=[\s|])(\d{1,2}(?:\.\d{1,2})?)%?|[^\dA-Za-z\s]+)?\s+(\d[\d,]*\.\d{2})\s*\|?$/.exec(
      head[2]!
    );
  if (!tail) return null;
  const beforePrice = tail[1]!.replace(/[|\s]+$/, "");
  const quantity = /^(.*?)[\s|(]+(\d{1,5})$/.exec(beforePrice);

  return {
    partNumber: normalizeCode(head[1]!),
    description: (quantity?.[1] ?? beforePrice).replace(/[|\s]+$/, "").trim(),
    quantity: Number(quantity?.[2]) || null,
    price: tail[2]!,
    discount: tail[3] === undefined ? null : Number(tail[3]),
    amount: money(tail[4]!),
  };
}

/** Find the reading of a line whose numbers add up. */
function solvePart(raw: RawPart, usualDiscount: number | null) {
  const prices = [money(raw.price)];
  if (!raw.price.includes(".")) prices.unshift(money(raw.price) / 100); // lost decimal point
  const amount = toSatang(raw.amount);
  const fits = (q: number, p: number, d: number) =>
    toSatang(discountedUnitCost(p, d)) * q === amount;

  const discounts = [raw.discount ?? 0, 0, ...(usualDiscount === null ? [] : [usualDiscount])];

  if (raw.quantity) {
    for (const d of discounts)
      for (const p of prices)
        if (fits(raw.quantity, p, d)) return { quantity: raw.quantity, price: p, discount: d };
    // The discount was misread: accept a whole percentage if only one fits
    for (const p of prices) {
      const possible = Array.from({ length: 91 }, (_, d) => d).filter((d) => fits(raw.quantity!, p, d));
      if (possible.length === 1) return { quantity: raw.quantity, price: p, discount: possible[0]! };
    }
  }
  // The quantity was misread
  for (const d of discounts) {
    for (const p of prices) {
      const unit = toSatang(discountedUnitCost(p, d));
      if (unit > 0 && amount % unit === 0) return { quantity: amount / unit, price: p, discount: d };
    }
  }
  return null;
}

function parseParts(lines: string[]): ParsedPart[] {
  const raws = lines.map(matchPartLine).filter((r): r is RawPart => r !== null);

  const counts = new Map<number, number>();
  for (const r of raws) if (r.discount !== null) counts.set(r.discount, (counts.get(r.discount) ?? 0) + 1);
  const usual = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  return raws.map((r) => {
    const solved = solvePart(r, usual);
    const check: string[] = [];
    if (!solved) check.push("amount");
    else if (solved.quantity !== r.quantity) check.push("quantity");
    if (!PART_NUMBER.test(r.partNumber)) check.push("part_number");
    if (looksGarbled(r.description)) check.push("description");
    return {
      part_number: r.partNumber,
      description: r.description,
      quantity: solved?.quantity ?? r.quantity,
      list_price: solved?.price ?? money(r.price),
      discount_percent: solved?.discount ?? r.discount ?? 0,
      amount: r.amount,
      check,
    };
  });
}

// ─── Motorcycle lines ─────────────────────────────────────────────────────────

/** Frame numbers never contain I, O or Q. */
const fixFrame = (s: string) => s.toUpperCase().replace(/[OQ]/g, "0").replace(/I/g, "1");
/** Codes are printed in capitals, so a small i or l is really a 1. */
const fixCode = (s: string) => s.replace(/[il|]/g, "1").replace(/o/g, "0").toUpperCase();

/** Digits that were read as the letter they look like. A U is a 0 that lost its top to a line. */
const LOOKS_LIKE: Record<string, string> = { O: "0", Q: "0", D: "0", U: "0", I: "1", L: "1", Z: "2", S: "5", G: "6", B: "8" };
export const likelyDigits = (s: string) => s.replace(/[A-Z]/g, (c) => LOOKS_LIKE[c] ?? c);

/** A product code is the SKU, on invoices called Version, and the code of the colour: ABC100 + 010A */
export function splitProductCode(text: string): { version: string; code: string } | null {
  const m = /^\W*([A-Z][A-Z0-9]{5})([A-Z0-9]{3})([A-Z0-9])\W*$/.exec(text.toUpperCase());
  if (!m || (m[2]!.match(/\d/g)?.length ?? 0) < 2) return null;
  const number = likelyDigits(m[2]!);
  const letter = m[3]!.replace("8", "B").replace("0", "D");
  if (!/^\d{3}$/.test(number) || !/[A-Z]/.test(letter)) return null;
  return { version: m[1]!.slice(0, 4) + likelyDigits(m[1]!.slice(4)), code: number + letter };
}

// Colours as Yamaha prints them; names of two colours have both of these words
const COLORS = [
  "ดำ", "แดง", "ขาว", "เทา", "เงิน", "ทอง", "ฟ้า", "ส้ม", "ม่วง", "ครีม", "เขียว", "ชมพู", "เหลือง", "น้ำเงิน", "น้ำตาล", "บรอนซ์", "ด้าน",
];
/** Leaves only what is still sure when small Thai letters are read badly: marks get lost, and ด looks like ค or ต. */
const outline = (s: string) =>
  s.replace(/\u0E33/g, "\u0E32").replace(/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, "").replace(/[คตศ]/g, "ด").replace(/[ชซ]/g, "ข").replace(/เเ/g, "แ");
const OUTLINES = COLORS.map((name) => ({ name, outline: outline(name) })).sort((a, b) => b.outline.length - a.outline.length);

/**
 * The colour a misread name must be, such as น้ำตาล for "นําตาล", or null when it
 * could be anything. Up to `stray` characters may be dirt or parts of table lines.
 */
export function knownColor(read: string, stray = 0): string | null {
  const names: string[] = [];
  let left = outline(read.replace(/[\s/-]+/g, ""));
  while (left) {
    const next = OUTLINES.find((c) => left.startsWith(c.outline));
    if (next) names.push(next.name);
    else if (--stray < 0) return null;
    left = left.slice(next?.outline.length ?? 1);
  }
  return names.join("-") || null;
}

/** Split a pasted "frame/engine" cell into its two numbers. */
export function splitFrameEngine(cell: string): { chassis: string; engine: string } | null {
  const m = /([A-Za-z0-9]{17})\s*[/|]\s*([A-Za-z0-9]{3,6}\s?-\s?\d{5,8})/.exec(cell);
  return m ? { chassis: fixFrame(m[1]!), engine: normalizeCode(m[2]!) } : null;
}

/** A frame number on a line without an engine number behind it: maker, model, serial number. */
const LONE_FRAME = /^(.*?)(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]{10}\d{6})(?![A-Za-z0-9])(.*)$/;

function parseBikes(lines: string[]): ParsedBike[] {
  const bikes: ParsedBike[] = [];
  for (const line of lines) {
    const paired = /^(.*?)([A-Za-z0-9]{17})\s*[/|]\s*([A-Za-z0-9]{3,6}\s?-\s?\d{5,8})(.*)$/.exec(line);
    // A delivery note may list the frame number alone, or the engine number in a column of its own
    const lone = paired ? null : LONE_FRAME.exec(line);
    if (!paired && !lone) continue;
    const ownColumn = lone && /(?<![A-Za-z0-9])([A-Za-z0-9]{3,6}\s?-\s?\d{5,8})(?!\d)/.exec(`${lone[1]} ${lone[3]}`)?.[1];
    const numbers = paired
      ? splitFrameEngine(`${paired[2]}/${paired[3]}`)!
      : { chassis: fixFrame(lone![2]!), engine: ownColumn ? normalizeCode(ownColumn) : "" };
    const m = paired ?? ["", lone![1]!.replace(ownColumn ?? "\0", ""), "", "", lone![3]!];

    const left = m[1]!
      .replace(/[—–|~]+|\s-+\s*$/g, " ")
      .replace(/^\W*\d{1,3}\s+/, "") // sequence number
      .replace(/\s+/g, " ")
      .trim();
    const readColor = new RegExp(`([${THAI}][${THAI}\\s/-]*)$`).exec(left)?.[1]?.trim() ?? null;
    const rest = (readColor ? left.slice(0, left.length - readColor.length) : left).trim().split(" ");
    // The tone mark is often missed or read twice, and ำ read as า
    const color =
      (readColor && knownColor(readColor)) ??
      readColor?.replace(/น้*[ำา](?=เงิน|ตาล)/g, "น้ำ").replace(new RegExp(`ดา(?![${THAI}])`, "g"), "ดำ") ?? null;

    const product = rest.map(splitProductCode).find(Boolean);
    let code = product?.code ?? null;
    let version = product?.version ?? null;
    if (!product && rest.length >= 3 && /^[A-Za-z0-9|]{3,5}$/.test(rest.at(-1)!)) {
      code = fixCode(rest.pop()!);
      if (/^[A-Za-z0-9|]{5,7}$/.test(rest.at(-1)!)) {
        // Three characters and three digits, e.g. ABC100
        version = fixCode(rest.pop()!).replace(/(?<=^.{3}.*)O/g, "0");
      }
    }

    const amount = /(\d[\d,]*\.\d{2})\W*$/.exec(m[4]!)?.[1];
    // Nothing on the paper confirms these numbers, and they end up on the
    // registration, so they always need a look
    const check = ["chassis_number", "engine_number", "model_version", "model_code"];
    if (!color) check.push("color");
    if (!amount) check.push("unit_cost");

    bikes.push({
      // drop a version that was read as "81 ง 900"
      description: product ? "" : rest.join(" ").replace(new RegExp(` [A-Za-z0-9]{1,2} [${THAI}]{1,2} \\d{3}$`), ""),
      model_version: version,
      model_code: code,
      color,
      chassis_number: numbers.chassis,
      engine_number: numbers.engine,
      unit_cost: amount ? money(amount) : null,
      check,
    });
  }
  return bikes;
}

// ─── Whole document ───────────────────────────────────────────────────────────

const YAMAHA = "บริษัท ไทยยามาฮ่ามอเตอร์ จำกัด";

export function parseDocumentText(raw: string): ParsedDocument {
  const lines = cleanText(raw);
  const all = lines.join("\n");
  const parts = parseParts(lines);
  const bikes = parseBikes(lines);

  const document_type =
    bikes.length > 0 || /รถจักรยานยนต์|Frame No/i.test(all)
      ? "motorcycle"
      : parts.length > 0 || /DELIVERY ORDER|PART N/i.test(all)
        ? "parts"
        : null;

  // The supplier's details come before the buyer's
  const buyerAt = lines.findIndex((l) => /BUYER|^ผู.{0,2}ซ.{0,2}อ/i.test(l));
  const top = buyerAt >= 0 ? lines.slice(0, buyerAt) : lines;
  const tableAt = lines.findIndex((l) => /Frame ?No|PART ?N[oa]/i.test(l));
  // The due date sits between the buyer and the table, or next to its label
  const middle = [
    ...lines.filter((l) => /ครบก.{0,2}หนด/.test(l)),
    ...(buyerAt >= 0 ? lines.slice(buyerAt, tableAt > buyerAt ? tableAt : buyerAt + 12) : []),
  ].filter((l) => !/\bDATE\b(?! Of)|วันที่/i.test(l));
  const topText = top.join("\n");
  const isOrderLine = (l: string) => /No ?: ?\d+ .*DATE/i.test(l) || /วันที่สั่ง|Order/i.test(l);

  const first = (re: RegExp, text = all) => re.exec(text)?.[1]?.trim() || null;
  const firstDate = (ls: string[]) =>
    ls.filter((l) => !isOrderLine(l)).flatMap(datesIn)[0] ?? null;

  const supplier_name = /YAMAHA ?MOTOR|ยามาฮ่?า ?มอเตอร/i.test(all)
    ? YAMAHA
    : first(/(บริษัท .+? จำกัด)/, topText);

  // Order lines above the parts: "-----No : 123 DATE : 01/01/2026"
  const partOrders = lines.flatMap((l) => {
    const m = /\bNo ?: ?(\d{4,}) +DATE ?: ?(\S+)/i.exec(l);
    return m ? [{ number: m[1]!, date: datesIn(m[2]!)[0] ?? null }] : [];
  });

  // Totals are kept only when they agree with each other
  const total = (re: RegExp) => {
    const v = first(re);
    return v ? money(v) : null;
  };
  const vatLine = new RegExp(`VAT\\W*(\\d{1,2}(?:\\.\\d+)?) ?%\\s*(${MONEY})?`, "i").exec(all);
  const vat_rate = vatLine ? Number(vatLine[1]) : null;
  const vat = vatLine?.[2] ? money(vatLine[2]) : null;
  const subtotal = total(new RegExp(`Amount\\s+(${MONEY})\\W*$`, "im"));
  const grand = total(new RegExp(`(?:^|\\s)Total\\s+(${MONEY})\\W*$`, "m"));
  let document_subtotal: number | null = null;
  let document_vat: number | null = null;
  let document_total: number | null = null;
  if (subtotal !== null && vat_rate !== null) {
    // The supplier may round VAT a satang or two differently
    const isVat = (value: number) => Math.abs(toSatang(value) - toSatang(vatOn(subtotal, vat_rate))) <= 5;
    const read = vat ?? (grand === null ? null : (toSatang(grand) - toSatang(subtotal)) / 100);
    const readAdds = vat === null || grand === null || toSatang(subtotal) + toSatang(vat) === toSatang(grand);
    // A misread grand total is replaced by the sum of the other two
    if (read !== null && isVat(read) && (readAdds || isVat(vat!))) {
      document_subtotal = subtotal;
      document_vat = read;
      document_total = (toSatang(subtotal) + toSatang(read)) / 100;
    }
  }

  const delivery_note = /Delivery ?Note|Product ?Code|แจ้งรายการขนส่ง/i.test(all) || null;
  if (delivery_note) {
    for (const bike of bikes) {
      bike.description = "";
      bike.color = bike.color && knownColor(bike.color);
    }
  }
  // A delivery note has the number of the transport job instead
  const trip = delivery_note && /(?<![A-Z0-9])T[L1I|](\d{8})(?!\d)/.exec(all)?.[1];

  return {
    document_type,
    delivery_note,
    // Such a job number is printed on Yamaha's own form only
    supplier_name: supplier_name ?? (trip ? YAMAHA : null),
    supplier_tax_id: first(/\b(\d{13})\b/, topText),
    supplier_branch:
      first(/สาขาที่?\s*(\d{3,5})/, topText) ??
      (/สำนักงานใหญ่/.test(topText) ? "สำนักงานใหญ่" : null),
    supplier_account_code: first(/(?:\bCODE\s+|ผู.?สั.?ง ?: ?)(\d{5,10})\b/i),
    supplier_doc_number: delivery_note
      ? trip ? `TL${trip}` : null
      : first(
          /(?<!SLIP |Order |Frame |Engine |Part )\bNO[.,]?\s*:?\s*(\d{6,12})\b/i,
          top.filter((l) => !isOrderLine(l)).join("\n")
        ),
    document_date: firstDate(top),
    due_date: firstDate(middle),
    payment_terms: first(/\b(NET ?\d{1,3})\b/i)?.replace(" ", "").toUpperCase() ?? null,
    order_number:
      [...new Set(partOrders.map((o) => o.number))].join(", ") ||
      first(/ใบสั.?งซื้?อ\s+([A-Z]?\d{3,})/),
    order_date:
      partOrders[0]?.date ??
      lines.filter((l) => /วันที่?สั่?ง/.test(l)).flatMap(datesIn)[0] ??
      null,
    picking_slip_number: first(/SLIP NO\.?\s*(\d+)/i),
    carrier: first(/ผู.?ส.?งของ\s+([A-Za-z].+?)\W*$/m)?.replace(/(\([^)]*)$/, "$1)") ?? null,
    vat_rate,
    document_subtotal,
    document_vat,
    document_total,
    parts,
    bikes,
  };
}

/**
 * A reading made without the Thai alphabet is better at codes and numbers, but
 * its Thai words are gibberish and must not take part.
 */
export function withoutThaiFields(doc: ParsedDocument): ParsedDocument {
  return {
    ...doc,
    supplier_branch: null,
    parts: doc.parts.map((p) => ({ ...p, description: "" })),
    bikes: doc.bikes.map((b) => ({ ...b, color: null, check: b.check.filter((c) => c !== "color") })),
  };
}

/** How much of a reading adds up; used to choose between two readings. */
function score(doc: ParsedDocument): number {
  return doc.parts.filter((p) => p.check.length === 0).length * 2 + doc.parts.length + doc.bikes.length * 3;
}

/**
 * Bikes whose frame numbers start the same are one model, so what most of their
 * lines say about the model corrects the lines that were read badly. One model
 * has several SKUs that look alike, so an SKU that is `sure` stays as it is.
 * Without `sure` nothing was misread, and only what is missing is filled in.
 */
export function settleModels<B extends ParsedBike>(bikes: B[], sure?: (index: number) => boolean): B[] {
  const words = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const family = (b: ParsedBike) => b.chassis_number.slice(0, 8);
  const settled = bikes.map((bike, i) => {
    const same = bikes.filter((b) => family(b) === family(bike));
    // The code ends in a letter, which is easily read as a digit
    const code = bike.model_code?.replace(/^(\d{3})8$/, "$1B") ?? null;
    const goodCode = code && /^\d{3}[A-Z]$/.test(code) ? code : null;
    const version = bike.model_version;
    const alike = version && sure ? vote(same.map((b) => b.model_version).filter((v) => v && lookOf(v) === lookOf(version))).value : version;
    const usual = same.length >= 3 && !(version && (!sure || sure(i)));
    return {
      ...bike,
      model_code: same.length < 3 ? (goodCode ?? code) : goodCode,
      model_version: usual ? vote(same.map((b) => b.model_version)).value : alike,
      engine_number: sure ? likeFamily(bike.engine_number, same.map((b) => b.engine_number)) : bike.engine_number,
    };
  });
  return settled.map((bike) => {
    const same = settled.filter((b) => family(b) === family(bike) && b.model_version === bike.model_version);
    // On a delivery note the code of the colour says which colour it is
    const twins = same.filter((b) => b.model_code && b.model_code === bike.model_code);
    const color = bike.color ?? (bike.model_version ? vote(twins.map((b) => b.color)).value : null);
    const alike = color ? same.filter((b) => b.color === color) : [];
    const model_code = alike.length >= 3 ? vote(alike.map((b) => b.model_code)).value : bike.model_code;
    if (same.length < 3) return { ...bike, color };
    const names = same.map((b) => {
      const cut = b.model_version ? b.description.toUpperCase().indexOf(b.model_version) : -1;
      return (cut > 0 ? b.description.slice(0, cut) : b.description).replace(/^\s*(?:\S{1,2}\s+)*(?=[A-Z][A-Z0-9 .-]{2,}\s*:)/, "").trim();
    });
    const usual = vote(names.map(words)).value;
    return { ...bike, color, model_code, description: names.find((n) => words(n) === usual) ?? bike.description };
  });
}

/** The part of a frame number that all bikes of one model and year share */
const START = 11;

/** Characters that are easily taken for each other, above all when a line hides their tops, look the same here. */
const faint = (s: string) =>
  s.replace(/[OQDUC]/g, "0").replace(/[ILT]/g, "1").replace(/Z/g, "2").replace(/S/g, "5").replace(/G/g, "6").replace(/B/g, "8");

/**
 * One bike's frame number can start wrongly in most of its readings, when a line
 * of the table runs through it. It gets the start of the other bikes, if that
 * looks nearly the same or some of its own readings saw it.
 */
function settleStarts(bikes: ParsedBike[], readings: ParsedBike[][]) {
  const start = (b: ParsedBike) => b.chassis_number.slice(0, START);
  const seen = new Map<string, number>();
  for (const b of readings.flat()) seen.set(start(b), (seen.get(start(b)) ?? 0) + 1);
  const known = [...new Set(bikes.map(start))].sort((a, b) => (seen.get(b) ?? 0) - (seen.get(a) ?? 0));
  bikes.forEach((bike, i) => {
    const own = start(bike);
    const better = known.slice(0, known.indexOf(own)).find((other) => {
      if (faint(other) === faint(own)) return true;
      const wrong = [...other].flatMap((c, at) => (c === own[at] ? [] : [at]));
      return (
        wrong.length <= 2 &&
        seen.get(other)! >= 2 * (seen.get(own) ?? 0) &&
        wrong.every((at) => readings[i]!.filter((b) => b.chassis_number[at] === other[at]).length >= readings[i]!.length / 4)
      );
    });
    if (better) bike.chassis_number = better + bike.chassis_number.slice(START);
  });
}

/** What a code looks like when 6 and G, 8 and B and the like can't be told apart. */
export const lookOf = (code: string) => code.replace(/[A-Z]/g, (c) => LOOKS_LIKE[c] ?? c);

/** Engine numbers of one model start the same and are equally long: E3S5E-012345. */
function likeFamily(engine: string, family: string[]): string {
  const split = family.filter((e) => e.includes("-")).map((e) => e.split("-") as [string, string]);
  const [start, serial] = engine.split("-") as [string, string | undefined];
  if (!serial) return engine;
  const long = vote(split.map(([s]) => s.length)).value!;
  const usual = voteByCharacter(split.map(([s]) => s).filter((s) => s.length === long)).replace(/^([EG])[SJB8]/, "$13");
  const digits = vote(split.map(([, n]) => n.length)).value!;
  if (split.length < 3) return `${start.replace(/^([EG])[SJB8]/, "$13")}-${serial}`;
  return `${usual}-${serial.slice(0, digits)}`;
}

/** The value most readings agree on (the earliest on a tie), and whether all do. */
function vote<T>(values: Array<T | null | undefined>): { value: T | null; unanimous: boolean } {
  const counts = new Map<T, number>();
  for (const v of values) if (v != null && v !== "") counts.set(v, (counts.get(v) ?? 0) + 1);
  const winner = [...counts].sort((a, b) => b[1] - a[1])[0];
  return { value: winner?.[0] ?? null, unanimous: counts.size <= 1 };
}

/** How many characters have to be changed, added or left out to turn one text into the other. */
function edits(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    }
    row = next;
  }
  return row[b.length]!;
}

/**
 * One frame number from several readings of it: what most of them see at each
 * position. A reading that lost a character is out of step, and doesn't count.
 */
function voteByCharacter(numbers: string[]): string {
  const differs = (a: string, b: string) => [...a].filter((c, i) => c !== b[i]).length;
  const total = (n: string) => numbers.reduce((sum, other) => sum + differs(n, other), 0);
  const usual = numbers.reduce((best, n) => (total(n) < total(best) ? n : best));
  const inStep = numbers.filter((n) => differs(n, usual) <= LEFT_OUT);
  return [...usual].map((_, i) => vote(inStep.map((n) => n[i])).value).join("");
}

/** As far apart as two lines are when only one of the readings has them */
const LEFT_OUT = 3;

/**
 * Which lines of several readings are the same bike, in the order of the paper.
 * A reading can leave lines out and get characters wrong, and bikes made on one
 * day have numbers that look alike, so whole lists are laid side by side in the
 * way that differs least. Two numbers that one reading has on two lines are
 * never the same bike. `rows` are the lines that are told apart already.
 */
function sameBikes(readings: ParsedBike[][], rows: ParsedBike[][]): ParsedBike[][] {
  const neighbours = new Map<string, Set<string>>();
  const apartFrom = (n: string, others: string[]) =>
    neighbours.set(n, new Set([...(neighbours.get(n) ?? []), ...others.filter((o) => o !== n)]));
  for (const bikes of readings) {
    const numbers = bikes.map((b) => b.chassis_number);
    for (const n of numbers) apartFrom(n, numbers);
  }
  for (const row of rows) {
    const others = rows.filter((r) => r !== row).flatMap((r) => r.map((b) => b.chassis_number));
    for (const b of row) apartFrom(b.chassis_number, others);
  }
  for (const bikes of readings) {
    const apart = (row: ParsedBike[], { chassis_number: number }: ParsedBike) =>
      row.some((b) => neighbours.get(number)!.has(b.chassis_number))
        ? Infinity
        : Math.min(...row.map((b) => edits(b.chassis_number, number)));
    // cost[i][j]: the least difference between the rows from i on and the bikes from j on
    const cost = Array.from({ length: rows.length + 1 }, () => Array<number>(bikes.length + 1).fill(0));
    for (let i = rows.length; i >= 0; i--) {
      for (let j = bikes.length; j >= 0; j--) {
        if (i === rows.length || j === bikes.length) cost[i]![j] = (rows.length - i + bikes.length - j) * LEFT_OUT;
        else {
          cost[i]![j] = Math.min(
            apart(rows[i]!, bikes[j]!) + cost[i + 1]![j + 1]!,
            LEFT_OUT + cost[i + 1]![j]!,
            LEFT_OUT + cost[i]![j + 1]!
          );
        }
      }
    }
    const next: ParsedBike[][] = [];
    for (let i = 0, j = 0; i < rows.length || j < bikes.length; ) {
      const here = cost[i]![j]!;
      if (i < rows.length && j < bikes.length && here === apart(rows[i]!, bikes[j]!) + cost[i + 1]![j + 1]!) {
        next.push([...rows[i++]!, bikes[j++]!]);
      } else if (i < rows.length && here === LEFT_OUT + cost[i + 1]![j]!) next.push(rows[i++]!);
      else next.push([bikes[j++]!]);
    }
    rows = next;
  }
  return rows;
}

/**
 * Combine several readings of the same photo: the readings vote on each field,
 * and a field they disagree on is marked for checking. `table` has more readings
 * of each line with a motorcycle; `lost` are the lines of it in which no reading
 * saw a frame number.
 */
export function mergeReadings(
  readings: ParsedDocument[],
  table: TableRow[] = []
): Omit<ParsedDocument, "bikes"> & { bikes: ReadBike[]; lost: Place[]; check: string[] } {
  const ordered = [...readings].sort((a, b) => score(b) - score(a));
  const best = ordered[0]!;
  const others = ordered.slice(1);
  const merged = { ...best };
  const check: string[] = [];

  for (const key of Object.keys(best) as Array<keyof ParsedDocument>) {
    if (key === "parts" || key === "bikes") continue;
    const { value, unanimous } = vote(ordered.map((r) => r[key] as string | number | null));
    (merged as Record<string, unknown>)[key] = value;
    if (!unanimous) check.push(key);
  }

  merged.parts = best.parts.map((line, i) => {
    const twins = others.flatMap(
      (r) =>
        r.parts.find((o) => o.part_number === line.part_number) ??
        (r.parts.length === best.parts.length && r.parts[i]!.amount === line.amount
          ? r.parts[i]!
          : [])
    );
    const all = [line, ...twins];
    const number = vote(all.map((l) => l.part_number));
    const cleanest = all.reduce((a, b) => (b.check.length < a.check.length ? b : a));
    const description = vote(all.map((l) => l.description)).value ?? "";
    const marks = cleanest.check.filter((c) => c !== "part_number" && c !== "description");
    if (looksGarbled(description)) marks.push("description");
    if (!number.unanimous || !PART_NUMBER.test(number.value!)) marks.push("part_number");
    return {
      ...cleanest,
      part_number: number.value!,
      description,
      check: marks,
    };
  });
  // A line only some readings saw may be missing here
  if (others.some((r) => r.parts.length > best.parts.length)) check.push("items");

  const agreed: boolean[] = [];
  const numbered = table.map((row) => row.bikes.filter((b) => b.chassis_number));
  const rows = sameBikes(ordered.map((r) => r.bikes), numbered.filter((bikes) => bikes.length > 0));
  // The line of the table each bike is on. One that only the readings of the
  // whole page saw is on the line without a number between its neighbours
  const lineOf = rows.map((row) => numbered.findIndex((bikes) => bikes.length > 0 && row.includes(bikes[0]!)));
  const lost = new Set(table.flatMap((_, line) => (numbered[line]!.length === 0 ? [line] : [])));
  lineOf.forEach((line, i) => {
    if (line >= 0) return;
    const before = Math.max(-1, ...lineOf.slice(0, i));
    const after = lineOf.slice(i + 1).find((l) => l > before) ?? table.length;
    const free = [...lost].find((l) => l > before && l < after);
    if (free === undefined) return;
    lineOf[i] = free;
    lost.delete(free);
  });
  const bikes = rows.map((numbers, i): ReadBike => {
    const line = table[lineOf[i]!];
    const all = [...numbers, ...(line?.bikes.filter((b) => !b.chassis_number) ?? [])];
    const bike = all[0]!;
    const out = { ...bike, check: [...new Set(all.flatMap((b) => b.check))] };
    for (const key of Object.keys(bike) as Array<keyof ParsedBike>) {
      if (key === "check" || key === "frame_text") continue;
      const { value, unanimous } = vote(all.map((b) => b[key] as string | number | null));
      (out as Record<string, unknown>)[key] = value ?? bike[key];
      // Marked by a reading that didn't see it, but another did
      if (value !== null && (key === "color" || key === "unit_cost")) out.check = out.check.filter((c) => c !== key);
      if (!unanimous && !out.check.includes(key)) out.check.push(key);
    }
    out.chassis_number = voteByCharacter(numbers.map((b) => b.chassis_number));
    const engines = all.map((b) => b.engine_number).filter(Boolean);
    if (engines.length > 0) {
      const long = vote(engines.map((e) => e.length)).value;
      out.engine_number = voteByCharacter(engines.filter((e) => e.length === long));
    }
    const versions = all.map((b) => b.model_version).filter(Boolean);
    agreed.push(versions.length >= 3 && versions.filter((v) => v === out.model_version).length >= versions.length * 0.6);
    const seen = all.map(({ chassis_number, engine_number, model_version, model_code, color, frame_text }) => ({
      chassis_number, engine_number, model_version, model_code, color, ...(frame_text && { frame_text }),
    }));
    delete out.frame_text;
    return { ...out, seen, ...(line && { place: line.place }) };
  });

  settleStarts(bikes, rows);
  return {
    ...merged,
    bikes: settleModels(bikes, (i) => agreed[i]!),
    lost: [...lost].map((line) => table[line]!.place),
    check,
  };
}
