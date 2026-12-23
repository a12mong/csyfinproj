import type { Installment, Payment, TaxInvoice } from "@csyfinproj/shared";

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

type SaleSummary = SaleRow & { financeCompanyName?: string | null };

export interface PaymentRow extends Omit<Payment, "contract"> {
  purpose: PaymentPurpose;
  /** Total of the rows made from the same slip; null on old rows */
  batchTotal: number | null;
  batchCount: number;
  installment?: (Installment & { sale?: SaleSummary | null }) | null;
  contract?: ContractRow | null;
  sale?: SaleSummary | null;
  addon?: { id: string; name: string } | null;
  recordedBy?: Person | null;
  verifiedBy?: Person | null;
  rejectedBy?: Person | null;
  taxInvoices?: TaxInvoice[];
}
