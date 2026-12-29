import type { Tone } from "@/components/ui";
import { API_BASE_URL } from "@/lib/api";
import { shiftDay, shiftMonth } from "@/lib/calendar";
import type { BikeLike } from "@/lib/bike";
import type { ReceiptRef } from "@/lib/sales";
import { amountText } from "@/lib/receiving";

// Answers of /tax-invoices: what the shop invoiced, and every time that was adjusted

export interface Figures {
  /** Before VAT */
  amount: number;
  vat: number;
  /** Including VAT */
  total: number;
}

interface Named {
  id: string;
  name: string;
}

interface InvoiceBike {
  sale_id: string;
  /** What it was sold for */
  price: number;
  motorcycle: BikeLike & { id: string };
}

export interface TaxInvoice {
  id: string;
  invoice_number: string;
  /** YYYY-MM-DD */
  date: string;
  type: string;
  customer: Named;
  bikes: InvoiceBike[];
  sale_id: string | null;
  contract: { id: string; contract_number: string } | null;
  installment_number: number | null;
  addon: string | null;
  bill: { id: string; bill_number: string } | null;
  /** What a finance company pays for promoting sales: `description` is the text on the paper */
  promotion: { id: string; fee_number: string; description: string } | null;
  sale_price: number | null;
  received: { amount: number; withheld_tax: number; date: string; channel: string } | null;
  receipt: ReceiptRef | null;
  /** The money that came in, or what a wholesale bill sold for */
  real_amount: number | null;
  sale_cancelled: boolean;
  /** What it was made out for, what it is for today, and what lies between */
  issued: Figures;
  current: Figures;
  difference: Figures;
  adjusted: boolean;
  /** Adjusted to something else than what was really sold or received */
  differs: boolean;
}

export interface Adjustment {
  id: string;
  adjustment_number: string;
  created_at: string;
  created_by: Named;
  category: Named;
  reason: string;
  before: Figures;
  after: Figures;
  difference: Figures;
  /** Wholesale: the motorcycles whose price changed */
  lines: Array<{ sale_id: string; motorcycle: BikeLike & { id: string }; before: number; after: number }>;
  reverses: { id: string; adjustment_number: string } | null;
  reversed_by: { id: string; adjustment_number: string } | null;
}

export interface TaxInvoiceDetail extends Omit<TaxInvoice, "bikes"> {
  /** `invoiced`: on a wholesale invoice, the price of the motorcycle on it today */
  bikes: Array<InvoiceBike & { invoiced: number | null }>;
  history: Adjustment[];
}

interface Totals {
  count: number;
  adjusted: number;
  issued: Figures;
  current: Figures;
  difference: Figures;
}

export interface InvoiceList {
  data: TaxInvoice[];
  total: number;
  summary: Totals & { differing: number };
  days: Array<Totals & { date: string }>;
}

export interface AdjustmentList {
  data: Array<Adjustment & { invoice: { id: string; invoice_number: string; date: string; customer: Named } }>;
  total: number;
  by_category: Array<{ category: Named; count: number; difference: Figures }>;
}

export interface AdjustmentCategory extends Named {
  is_default: boolean;
  active: boolean;
  /** How many adjustments were booked under it */
  used: number;
}

// ─── Words ────────────────────────────────────────────────────────────────────

const KINDS: Record<string, string> = {
  motorcycle: "ค่ารถ",
  down_payment: "เงินดาวน์",
  installment: "ค่างวด",
  commission: "ค่าส่งเสริมการขาย",
  addon: "อุปกรณ์/บริการ",
  wholesale: "ขายส่ง",
};

/** What an invoice is for: "ค่างวดที่ 3 สัญญา CTR-1" */
export function subjectOf({ type, addon, bill, promotion, contract, installment_number }: Omit<TaxInvoice, "bikes">): string {
  const kind = KINDS[type] ?? type;
  if (bill) return `${kind} บิล ${bill.bill_number}`;
  if (promotion) return promotion.description;
  if (addon) return `${kind}: ${addon}`;
  return `${kind}${installment_number ? `ที่ ${installment_number}` : ""}${contract ? ` สัญญา ${contract.contract_number}` : ""}`;
}

/** +1,234.50 or -1,234.50: a change always says its direction */
export const signedText = (n: number): string => `${n > 0 ? "+" : ""}${amountText(n)}`;

/** The colour of a change */
export const changeTone = (n: number): Tone => (n === 0 ? "gray" : "amber");

// ─── Days ─────────────────────────────────────────────────────────────────────

export type PeriodKind = "day" | "month";

/** First and last day of a day (YYYY-MM-DD) or a month (YYYY-MM) */
export const daysOfPick = (pick: string) =>
  pick.length === 7 ? { from: `${pick}-01`, to: shiftDay(`${shiftMonth(pick, 1)}-01`, -1) } : { from: pick, to: pick };

/** The month's set for the accounting office: the report, the list of adjustments and every invoice, on one page */
export const monthSetUrl = (month: string): string =>
  `${API_BASE_URL}/reports/sales-invoices/print?${new URLSearchParams({ ...daysOfPick(month), now: "1" })}`;
