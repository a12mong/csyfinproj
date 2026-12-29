import type { WaitingCommission } from "@/lib/commission";
import { MONTHS } from "@/lib/format";
import type { BillPayment } from "@/lib/sales";
import type { Figures } from "@/lib/taxInvoices";

// Answers of /promotion-fees: commissions that finance companies pay in one sum for a
// month, which their papers call ค่าส่งเสริมการขาย

export interface FeeCompany {
  id: string;
  name: string;
  /** What a tax invoice needs and nobody has filled in yet, by name */
  missing: string[];
}

/** A sale whose commission is in the sum. The company doesn't say how much of it is for which one */
export type FeeSale = Pick<WaitingCommission, "id" | "saleDate" | "customer" | "motorcycle">;

/** `amount`, `vat` and `total`: what its tax invoice is for today, or what was typed while it has none */
export interface PromotionFee extends Figures {
  id: string;
  fee_number: string;
  company: FeeCompany;
  /** YYYY-MM */
  month: string;
  description: string;
  notes: string | null;
  created_by: { id: string; name: string };
  created_at: string;
  status: "open" | "paid" | "cancelled";
  cancel_reason: string | null;
  approved: number;
  /** Recorded, waiting for approval */
  pending: number;
  /** Not recorded yet */
  outstanding: number;
  invoice: { id: string; invoice_number: string; date: string; adjusted: boolean } | null;
  /** Also those that were cancelled since */
  sales: Array<FeeSale & { cancelled: boolean }>;
  payments: BillPayment[];
}

interface Sum {
  count: number;
  amount: number;
}

export interface FeesResponse {
  data: PromotionFee[];
  total: number;
  summary: { open: Sum & { pending: number }; uninvoiced: Sum };
}

export interface FeeOptions {
  companies: Array<FeeCompany & { /** Sales that wait for a commission, the oldest first */ waiting: WaitingCommission[] }>;
  /** What printed papers add to the year, as the system is set: 543 for the Buddhist era, or 0 */
  years_added: number;
}

/** What the tax invoice says until someone writes something else: papers follow the system's setting for years */
export function feeText(month: string, yearsAdded: number): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return `ค่าส่งเสริมการขาย ประจำเดือน ${MONTHS[number - 1]} ${year + yearsAdded}`;
}

/** The month a new one is most likely for: early in a month, the one before it. YYYY-MM */
export function likelyMonth(today: string): string {
  const [year, month, day] = today.split("-").map(Number) as [number, number, number];
  if (day > 15) return today.slice(0, 7);
  return month === 1 ? `${year - 1}-12` : `${year}-${String(month - 1).padStart(2, "0")}`;
}
