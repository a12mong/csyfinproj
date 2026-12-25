export type Direction = "cash_in" | "cash_out";
export type EntryStatus = "pending" | "approved" | "rejected";
export type CountStatus = "submitted" | "approved" | "returned";

export const PARTS_SALES = "parts_sales";
/** Paid out of a customer's deposit: made on the deposits page, and only decided here */
export const FROM_DEPOSITS = ["deposit_refund", "held_fee_paid"];

export interface Person {
  id: string;
  name: string;
}

export interface Category {
  key: string;
  label: string;
  direction: Direction;
  needs_description: boolean;
  transfer_only: boolean;
}

export interface StatementLine {
  key: string;
  label: string;
  amount: number;
  count: number;
  /** Part of the amount nobody has approved yet */
  pending: number;
}

export interface Statement {
  opening: number;
  money_in: StatementLine[];
  money_out: StatementLine[];
  total_in: number;
  total_out: number;
  expected: number;
  /** Parts sales paid by transfer: not in the drawer */
  parts_transfer: number;
}

export interface Entry {
  id: string;
  doc_number: string;
  line_number: number;
  date: string;
  direction: Direction;
  category: string;
  category_label: string;
  description: string | null;
  reference: string | null;
  amount: number;
  transfer_amount: number;
  status: EntryStatus;
  reject_reason: string | null;
  recorded_by: Person;
  decided_by: Person | null;
  updated_at: string;
}

export interface CashPayment {
  id: string;
  amount: number;
  payment_date: string;
  verified: boolean;
  purpose: string;
  item: string | null;
  installment_number: number | null;
  contract_number: string | null;
  /** Number of the contract, wholesale bill or deposit it was paid for */
  document: string | null;
  customer_name: string | null;
  recorded_by: Person | null;
}

/** A customer's cash payment no count has dealt with yet */
export interface RoundPayment extends CashPayment {
  /** Whether it is taken to be in the drawer until staff say otherwise */
  included: boolean;
  /** Entered now for a day that was already counted */
  backdated: boolean;
}

export interface CountSummary {
  id: string;
  date: string;
  is_start: boolean;
  status: CountStatus;
  opening: number;
  total_in: number;
  total_out: number;
  expected: number;
  counted: number;
  /** Above 0 = more cash than expected */
  difference: number;
  denominations: Record<string, number> | null;
  notes: string | null;
  counted_by: Person;
  counted_at: string;
  decided_by: Person | null;
  decided_at: string | null;
  decision_note: string | null;
  pending_entries: number;
  left_out_count: number;
}

export interface CountDetail extends CountSummary {
  /** Null for the start and for a returned count, whose rows went back to the open round */
  statement: Statement | null;
  entries: Entry[];
  payments: Array<CashPayment & { kind: "received" | "returned" | "left_out"; note: string | null; rejected: boolean }>;
}

export interface Round {
  date: string;
  statement: Statement;
  payments: RoundPayment[];
  handed_back: CashPayment[];
  entries: Entry[];
}

export interface Drawer {
  today: string;
  started: boolean;
  /** Before the start: changes when more of the customers' cash is approved */
  approved_before: string | null;
  categories: Category[];
  last: { id: string; date: string; is_start: boolean; status: CountStatus; counted: number; counted_at: string } | null;
  round: Round;
  waiting: CountDetail[];
  returned: CountSummary | null;
}

export interface MonthHistory {
  month: string;
  counts: CountSummary[];
  difference: number;
  entries: Pick<Statement, "money_in" | "money_out" | "total_in" | "total_out" | "parts_transfer">;
}
