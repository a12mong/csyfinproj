import type { Installment, Payment, TaxInvoice } from "@csyfinproj/shared";
import type { PaymentState } from "@/lib/paymentStatus";

export type PaymentPurpose =
  | "installment"
  | "late_fee"
  | "down_payment"
  | "motorcycle"
  | "finance_payout"
  | "commission"
  | "addon";

export interface Bike {
  brand: string;
  model: string;
  color?: string | null;
  chassisNumber: string;
}

interface Person {
  id: string;
  name: string;
  phone?: string | null;
}

/** A contract as /contracts and /installments return it */
export interface ContractRow {
  id: string;
  contractNumber: string;
  status: string;
  customer?: Person;
  contractSales?: Array<{ sale: { motorcycle?: Bike | null } | null }>;
}

export interface OpenInstallment extends Installment {
  sale?: { customer?: Person } | null;
  contract?: ContractRow | null;
}

/** One item of GET /sales/:id `receivables`: money the sale brings in outside the installments */
export interface Receivable {
  purpose: PaymentPurpose;
  addon_id: string | null;
  label: string;
  expected: number;
  approved: number;
  pending: number;
  rejected: number;
  outstanding: number;
}

export interface SaleRow {
  id: string;
  saleDate: string;
  status: string;
  paymentMethod: string;
  customer?: Person | null;
  buyerCustomer?: Person | null;
  motorcycle?: Bike | null;
}

export interface SaleDetail extends SaleRow {
  receivables?: Receivable[];
  linkedContract?: { id: string; contractNumber: string; status: string } | null;
}

/** What the money typed into the form goes to. Null = nothing chosen: nothing can be saved. */
export type Target =
  | {
      kind: "contract";
      contract: ContractRow;
      /** Every open installment, oldest first */
      installments: OpenInstallment[];
    }
  /** An installment of an old sale that has no contract */
  | { kind: "installment"; installment: OpenInstallment }
  | { kind: "sale"; sale: SaleDetail; item: Receivable };

/** One payment inside a bill of GET /payments/bills */
export interface BillPayment
  extends Pick<
    Payment,
    "id" | "amount" | "paymentDate" | "paymentChannel" | "slipImageUrl" | "verified" | "rejectedAt" | "notes"
  > {
  purpose: PaymentPurpose;
  /** The same on every row made from one slip; null on old rows */
  batchId: string | null;
  /** Total of the rows of that slip, those not in this list included */
  batchTotal: number | null;
  batchCount: number;
  installment?: Pick<Installment, "id" | "installmentNumber" | "dueDate"> | null;
  addon?: { id: string; name: string } | null;
  recordedBy?: Person | null;
  verifiedBy?: Person | null;
  rejectedBy?: Person | null;
  taxInvoices: Array<Pick<TaxInvoice, "id" | "invoiceNumber">>;
}

export interface BillSale extends SaleRow {
  financeCompanyName?: string | null;
  createdAt: string;
}

export interface BillContract extends Omit<ContractRow, "contractSales"> {
  contractSales: Array<{ sale: { id: string; motorcycle?: Bike | null } | null }>;
}

/** What one sale or one contract brought in: the payments the list asked for, and a count of the rest. */
export interface PaymentBill {
  /** "other" = a payment that belongs to neither */
  kind: "sale" | "contract" | "other";
  id: string;
  sale: BillSale | null;
  contract: BillContract | null;
  payments: BillPayment[];
  others: Record<PaymentState, { count: number; amount: number }> | null;
}

export interface BillsResponse {
  data: PaymentBill[];
  /** Bills, not payments */
  total: number;
  counts: { all: number; sale: number; contract: number };
}
