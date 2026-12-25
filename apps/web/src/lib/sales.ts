import { API_BASE_URL } from "@/lib/api";
import { formatDate } from "@/lib/format";
import type { PaymentState } from "@/lib/paymentStatus";

// Answers of /wholesale-bills, /deposits and /receipts

interface Person {
  id: string;
  name: string;
}

export interface ReceiptRef {
  id: string;
  receipt_number: string;
}

interface BikeRef {
  id: string;
  /** Brand and model */
  name: string;
  color: string;
  chassis_number: string;
}

// ─── Wholesale ────────────────────────────────────────────────────────────────

export interface BillPayment {
  id: string;
  amount: number;
  payment_date: string;
  channel: string;
  state: PaymentState;
  notes: string | null;
  deposit: { id: string; deposit_number: string } | null;
  recorded_by: Person | null;
  decided_by: Person | null;
  receipt: ReceiptRef | null;
}

export interface WholesaleBill {
  id: string;
  bill_number: string;
  customer: Person & { phone: string };
  bill_date: string;
  credit_days: number;
  due_date: string;
  status: "open" | "paid" | "cancelled";
  days_overdue: number;
  days_left: number | null;
  notes: string | null;
  sold_by: Person;
  total: number;
  approved: number;
  /** Recorded, waiting for approval */
  pending: number;
  /** Not recorded yet */
  outstanding: number;
  bikes: Array<{ sale_id: string; status: string; price: number; motorcycle: BikeRef & { engine_number: string | null } }>;
  payments: BillPayment[];
  tax_invoices: Array<{ id: string; invoice_number: string }>;
}

interface Sum {
  count: number;
  amount: number;
}

export interface BillsResponse {
  data: WholesaleBill[];
  total: number;
  /** `amount` is still to be collected; `pending` was received and waits for approval */
  summary: Record<"open" | "overdue" | "due_soon", Sum & { pending: number }>;
  default_credit_days: number;
}

export const CREDIT_DAYS = [30, 45, 60];

// ─── Deposits ─────────────────────────────────────────────────────────────────

export type DepositKind = "booking" | "transfer_fee";
export type PayoutKind = "refund" | "fee_paid" | "kept";

export interface DepositMovement {
  id: string;
  type: "received" | "used" | PayoutKind;
  amount: number;
  date: string;
  /** Null when the shop keeps the money */
  channel: string | null;
  state: PaymentState;
  notes: string | null;
  /** Wholesale bill it paid, or its document in the cash drawer */
  reference: string | null;
  sale_id: string | null;
  bike: BikeRef | null;
  recorded_by: Person | null;
  reject_reason: string | null;
  receipt: ReceiptRef | null;
}

export interface Deposit {
  id: string;
  deposit_number: string;
  kind: DepositKind;
  status: "open" | "closed";
  customer: Person & { phone: string };
  motorcycle: (BikeRef & { status: string }) | null;
  /** What the customer wants, while it is not in stock yet */
  wanted: string | null;
  sale_id: string | null;
  notes: string | null;
  created_at: string;
  received: number;
  pending: number;
  used: number;
  paid_out: number;
  /** What the shop still holds */
  balance: number;
  movements: DepositMovement[];
}

export interface DepositsResponse {
  data: Deposit[];
  total: number;
  summary: Record<DepositKind, Sum> & { /** Deposits with money out to approve */ waiting: number };
}

export const DEPOSIT_KINDS: Record<DepositKind, string> = {
  booking: "มัดจำจองรถ",
  transfer_fee: "ฝากค่าโอนเล่ม",
};

// ─── Receipts ─────────────────────────────────────────────────────────────────

export interface Receipt {
  id: string;
  receipt_number: string;
  received_on: string;
  issued_by: Person;
  customer: Person & { phone: string };
  total_amount: number;
  lines: Array<{ text: string; details: string[]; amount: number }>;
  voided_at: string | null;
  void_reason: string | null;
  approved: boolean;
}

/** Addresses of the papers, for links that open in a new tab */
export const printUrl = {
  receipt: (id: string) => `${API_BASE_URL}/receipts/${id}/print`,
  bill: (id: string) => `${API_BASE_URL}/wholesale-bills/${id}/print`,
  taxInvoice: (id: string) => `${API_BASE_URL}/payments/invoices/${id}/print`,
};

/** …012345: enough to tell the shop's motorcycles apart */
export const shortFrame = (chassisNumber: string) => `…${chassisNumber.slice(-6)}`;

/** The day a credit of `days` runs out, counted from a day YYYY-MM-DD */
export const dueText = (from: string, days: number) =>
  formatDate(new Date(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000).toISOString());
