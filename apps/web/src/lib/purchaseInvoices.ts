import type { Tone } from "@/components/ui";
import type { FileApi } from "@/lib/bikeReceiving";

// ─── API shapes (snake_case from backend) ─────────────────────────────────────

export type InvoiceStatus = "draft" | "confirmed" | "cancelled";
type Person = { id: string; name: string } | null;

/** A received motorcycle, as the invoice screens show it */
export interface StockBikeApi {
  id: string;
  chassis_number: string;
  engine_number: string | null;
  /** null = nobody knew it yet */
  model: string | null;
  /** SKU: the "Version" column of the invoice */
  model_version: string | null;
  model_code: string | null;
  color: string | null;
  status: "in_stock" | "reserved" | "sold";
  note: { id: string; note_number: string; supplier_doc_number: string | null } | null;
  /** False: nobody compared its numbers with the bike, they were taken over from the delivery note */
  compared: boolean;
}

export interface PurchaseInvoiceHeaderApi {
  id: string;
  invoice_number: string;
  supplier_name: string;
  supplier_tax_id: string | null;
  supplier_branch: string | null;
  invoice_date: string | null;
  due_date: string | null;
  order_number: string | null;
  notes: string | null;
  vat_rate: number;
  prices_include_vat: boolean;
  document_subtotal: number | null;
  document_vat: number | null;
  document_total: number | null;
  subtotal: number;
  vat_amount: number;
  grand_total: number;
  difference_reason: string | null;
  status: InvoiceStatus;
  confirmed_at: string | null;
  updated_at: string;
}

export interface PurchaseInvoiceRowApi extends PurchaseInvoiceHeaderApi {
  bike_count: number;
  note_numbers: string[];
}

export interface PurchaseInvoiceApi extends PurchaseInvoiceHeaderApi {
  created_by: Person;
  confirmed_by: Person;
  files: FileApi[];
  items: Array<{ price: number | null; before_vat: number | null; vat_share: number | null; bike: StockBikeApi }>;
}

export interface AvailableNoteApi {
  id: string;
  note_number: string;
  supplier_name: string;
  supplier_doc_number: string | null;
  received_date: string;
  /** Every bike of the note in stock, also those already on another invoice */
  total_bikes: number;
  bikes: StockBikeApi[];
}

export interface LastPriceApi {
  model_version: string;
  price: number;
  includes_vat: boolean;
}

/** One line of an invoice that was read from a photo or PDF */
export interface ReadInvoiceLineApi {
  chassis_number: string;
  engine_number: string | null;
  model: string | null;
  model_version: string | null;
  model_code: string | null;
  color: string | null;
  price: number | null;
  check: string[];
  state: "matched" | "on_invoice" | "other_stock" | "not_received";
  /** The number was read slightly wrong; the bike is the only one it can be */
  misread?: true;
  bike: StockBikeApi | null;
  invoice?: { id: string; invoiceNumber: string };
  waiting_note?: string | null;
}

export interface ReadInvoiceApi {
  invoice_number: string | null;
  supplier_name: string | null;
  supplier_tax_id: string | null;
  supplier_branch: string | null;
  invoice_date: string | null;
  due_date: string | null;
  order_number: string | null;
  vat_rate: number | null;
  document_subtotal: number | null;
  document_vat: number | null;
  document_total: number | null;
  check: string[];
  bikes: ReadInvoiceLineApi[];
  existing_invoice: { id: string; invoice_number: string } | null;
}

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  draft: "ร่าง",
  confirmed: "บันทึกต้นทุนแล้ว",
  cancelled: "ยกเลิก",
};

export const INVOICE_STATUS_TONES: Record<InvoiceStatus, Tone> = {
  draft: "amber",
  confirmed: "green",
  cancelled: "red",
};
