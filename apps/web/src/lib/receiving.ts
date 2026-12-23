import { round2, todayLocalISO, toNum } from "./format";

// ─── API shapes (snake_case from backend) ─────────────────────────────────────

export type DocumentType = "motorcycle" | "parts";

export interface DeliveryNoteHeaderApi {
  id: string;
  note_number: string;
  supplier_name: string;
  received_date: string;
  notes: string | null;
  status: "pending" | "verified" | "cancelled";
  document_type: DocumentType | null;
  supplier_doc_number: string | null;
  document_date: string | null;
  due_date: string | null;
  payment_terms: string | null;
  supplier_tax_id: string | null;
  supplier_branch: string | null;
  supplier_account_code: string | null;
  order_number: string | null;
  order_date: string | null;
  picking_slip_number: string | null;
  carrier: string | null;
  vat_rate: number | null;
  subtotal: number | null;
  vat_amount: number | null;
  grand_total: number | null;
  document_total: number | null;
  stock_posted: boolean;
  received_by?: { id: string; name: string; email: string };
}

export interface DeliveryNoteItemApi {
  id: string;
  item_type: "motorcycle" | "part" | "accessory";
  description: string;
  quantity: number;
  unit_cost: number;
  amount: number;
  selling_price: number | null;
  part_number: string | null;
  list_price: number | null;
  discount_percent: number | null;
  addon_id: string | null;
  model_version: string | null;
  model_code: string | null;
  color: string | null;
  year: number | null;
  units: Array<{ chassis_number: string; engine_number: string }>;
  motorcycles: Array<{
    id: string;
    brand: string;
    model: string;
    year: number;
    chassisNumber: string;
    engineNumber: string;
    color: string;
    status: string;
  }>;
}

export interface DeliveryNoteDetailApi extends DeliveryNoteHeaderApi {
  received_by_user_id: string;
  verified_at: string | null;
  verified_by: { id: string; name: string; email: string } | null;
  items: DeliveryNoteItemApi[];
}

export interface SupplierDefaultsApi {
  supplier_name: string;
  document_type: DocumentType | null;
  supplier_tax_id: string | null;
  supplier_branch: string | null;
  supplier_account_code: string | null;
  payment_terms: string | null;
  carrier: string | null;
  vat_rate: number | null;
}

export interface KnownPart {
  part_number: string;
  in_stock: boolean;
  name: string | null;
  item_type: "part" | "accessory" | null;
  stock_qty: number | null;
  selling_price: number | null;
  last_list_price: number | null;
  last_discount_percent: number | null;
}

export interface KnownBike {
  model_version: string;
  model: string;
  last_unit_cost: number;
  selling_price: number;
  colors: Array<{ model_code: string; color: string }>;
}

export interface LookupApi {
  parts: KnownPart[];
  bikes: KnownBike[];
  unnumbered: Array<{ id: string; name: string; stock_qty: number }>;
}

export interface ReadDocumentApi {
  document_type: DocumentType | null;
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
  document_total: number | null;
  /** Fields the readings disagree on */
  check: string[];
  parts: Array<{
    part_number: string;
    description: string;
    quantity: number | null;
    list_price: number | null;
    discount_percent: number;
    amount: number;
    check: string[];
  }>;
  bikes: Array<{
    description: string;
    model_version: string | null;
    model_code: string | null;
    color: string | null;
    chassis_number: string;
    engine_number: string;
    unit_cost: number | null;
    check: string[];
  }>;
  known: LookupApi;
  existing_note: { id: string; note_number: string } | null;
}

// ─── Form state (inputs hold text) ────────────────────────────────────────────

export interface PartRow {
  localId: string;
  item_type: "part" | "accessory";
  part_number: string;
  description: string;
  quantity: string;
  list_price: string;
  discount_percent: string;
  selling_price: string;
  addon_id: string;
  /** Field names to compare with the paper (shown in yellow) */
  check: string[];
  known: KnownPart | null;
}

export interface BikeRow {
  localId: string;
  description: string;
  model_version: string;
  model_code: string;
  color: string;
  year: string;
  chassis_number: string;
  engine_number: string;
  unit_cost: string;
  selling_price: string;
  check: string[];
}

const newId = () => Math.random().toString(36).slice(2);

export const makePart = (patch: Partial<PartRow> = {}): PartRow => ({
  localId: newId(),
  item_type: "part",
  part_number: "",
  description: "",
  quantity: "1",
  list_price: "",
  discount_percent: "",
  selling_price: "",
  addon_id: "",
  check: [],
  known: null,
  ...patch,
});

export const makeBike = (patch: Partial<BikeRow> = {}): BikeRow => ({
  localId: newId(),
  description: "",
  model_version: "",
  model_code: "",
  color: "",
  year: String(new Date().getFullYear()),
  chassis_number: "",
  engine_number: "",
  unit_cost: "",
  selling_price: "",
  check: [],
  ...patch,
});

export const isPartFilled = (p: PartRow) =>
  !!(p.part_number.trim() || p.description.trim() || p.list_price);
export const isBikeFilled = (b: BikeRow) =>
  !!(b.description.trim() || b.model_version.trim() || b.chassis_number.trim() || b.engine_number.trim() || b.unit_cost);

// ─── Money (same rules as apps/api/src/modules/grn/document-math.ts) ──────────

const satang = (baht: number) => Math.round(baht * 100);

/** The supplier rounds the discounted unit price first, then multiplies. */
export function discountedUnitCost(listPrice: number, discountPercent: number): number {
  const basisPoints = Math.round(discountPercent * 100);
  return Math.round((satang(listPrice) * (10_000 - basisPoints)) / 10_000) / 100;
}

export const partUnitCost = (p: PartRow) =>
  discountedUnitCost(toNum(p.list_price), toNum(p.discount_percent));

export const partAmount = (p: PartRow) =>
  (satang(partUnitCost(p)) * Math.trunc(toNum(p.quantity))) / 100;

export function documentTotals(amounts: number[], vatRate: number) {
  const subtotal = amounts.reduce((sum, a) => sum + satang(a), 0);
  const vat = Math.round((subtotal * Math.round(vatRate * 100)) / 10_000);
  return { subtotal: subtotal / 100, vat: vat / 100, total: (subtotal + vat) / 100 };
}

/** Price before discount on the invoice, with VAT: the supplier's retail price. */
export const retailPrice = (p: PartRow, vatRate: number) =>
  round2(toNum(p.list_price) * (1 + vatRate / 100));

export const sameMoney = (a: number, b: number) => satang(a) === satang(b);

// ─── Dates and codes ──────────────────────────────────────────────────────────

/** A date typed with a Buddhist year (2569) becomes the Gregorian one (2026). */
export function fixBuddhistYear(iso: string): string {
  const year = Number(iso.slice(0, 4));
  return year >= 2400 ? `${year - 543}${iso.slice(4)}` : iso;
}

export function addToDate(iso: string, add: { days?: number; months?: number }): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const target = new Date(y, m - 1 + (add.months ?? 0), 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  target.setDate(add.months ? Math.min(d, lastDay) : d + (add.days ?? 0));
  return todayLocalISO(target);
}

/** "frame/engine" pasted or scanned as one text → the two numbers. */
export function splitFrameEngine(text: string): { chassis: string; engine: string } | null {
  const [chassis, engine, ...rest] = text.split(/[/|]/).map((s) => s.trim());
  return chassis && engine && rest.length === 0 && chassis.length >= 10 && engine.length >= 6
    ? { chassis: chassis.toUpperCase(), engine: engine.toUpperCase() }
    : null;
}

/** Yamaha accepts corrections to a document within 7 days of its date. */
export function correctionDeadline(note: {
  supplier_name: string;
  document_date: string | null;
}): string | null {
  if (!note.document_date || !/yamaha|ยามาฮ่า/i.test(note.supplier_name)) return null;
  return addToDate(note.document_date.slice(0, 10), { days: 7 });
}
