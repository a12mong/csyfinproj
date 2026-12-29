import type { Installment, Payment, TaxInvoice } from "@csyfinproj/shared";
import type { PaymentState } from "@/lib/paymentStatus";
import type { DepositKind, ReceiptRef, WholesaleBill } from "@/lib/sales";

export type PaymentPurpose =
  | "installment"
  | "late_fee"
  | "down_payment"
  | "motorcycle"
  | "finance_payout"
  | "commission"
  | "promotion_fee"
  | "addon"
  | "wholesale"
  | "booking_deposit"
  | "transfer_fee";

export interface Bike {
  brand: string;
  model: string;
  modelVersion?: string | null;
  color?: string | null;
  chassisNumber: string;
  engineNumber: string | null;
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
  wholesaleBill?: { id: string; billNumber: string } | null;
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
  | { kind: "sale"; sale: SaleDetail; item: Receivable }
  | { kind: "wholesale"; bill: WholesaleBill };

/** One payment inside a bill of GET /payments/bills */
export interface BillPayment
  extends Pick<
    Payment,
    "id" | "amount" | "paymentDate" | "paymentChannel" | "slipImageUrl" | "verified" | "rejectedAt" | "notes"
  > {
  purpose: PaymentPurpose;
  /** Tax a finance company kept back from a commission; not in `amount` */
  withheldTax: number | string | null;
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
  /** Money of this deposit: put in, or used to pay. `waiting`: some that was put in is not approved yet */
  deposit: { id: string; depositNumber: string; waiting: boolean } | null;
  receipt: ReceiptRef | null;
}

export interface BillSale extends SaleRow {
  financeCompanyName?: string | null;
  createdAt: string;
}

export interface BillContract extends Omit<ContractRow, "contractSales"> {
  contractSales: Array<{ sale: { id: string; motorcycle?: Bike | null } | null }>;
}

export interface WholesaleSummary {
  id: string;
  billNumber: string;
  billDate: string;
  dueDate: string;
  status: "open" | "paid" | "cancelled";
  customer: Person;
  total: number;
  approved: number;
  pending: number;
  outstanding: number;
  sales: Array<{ id: string; motorcycle: Bike | null }>;
}

export interface DepositSummary {
  id: string;
  depositNumber: string;
  kind: DepositKind;
  wanted: string | null;
  customer: Person;
  motorcycle: Bike | null;
}

/** What a finance company pays for promoting sales, in one sum for a month */
export interface PromotionSummary {
  id: string;
  feeNumber: string;
  description: string;
  customer: Person;
  cancelledAt: string | null;
  total: number;
  outstanding: number;
  invoiceNumber: string | null;
}

/** What one sale, contract, wholesale bill, deposit or promotion fee brought in: the payments the list asked for, and a count of the rest. */
export interface PaymentBill {
  /** "other" = a payment that belongs to none of them */
  kind: "sale" | "contract" | "wholesale" | "deposit" | "promotion" | "other";
  id: string;
  sale: BillSale | null;
  contract: BillContract | null;
  wholesale: WholesaleSummary | null;
  deposit: DepositSummary | null;
  promotion: PromotionSummary | null;
  payments: BillPayment[];
  others: Record<PaymentState, { count: number; amount: number }> | null;
}

export interface BillsResponse {
  data: PaymentBill[];
  /** Bills, not payments */
  total: number;
  counts: Record<"all" | Exclude<PaymentBill["kind"], "other">, number>;
}
