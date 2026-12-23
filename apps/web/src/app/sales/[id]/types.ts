import type { SaleWithInstallments } from "@csyfinproj/shared";

type Person = { id: string; name: string } | null;

/** One thing the sale should bring in, and how far it is */
export interface Receivable {
  purpose: string;
  addon_id: string | null;
  label: string;
  expected: number;
  approved: number;
  pending: number;
  rejected: number;
  outstanding: number;
}

/** A payment taken on the sale itself, not on an installment */
export interface SalePayment {
  id: string;
  amount: number | string;
  paymentDate: string;
  paymentChannel: string;
  purpose: string;
  addonId: string | null;
  verified: boolean;
  rejectedAt: string | null;
  notes: string | null;
  recordedBy: Person;
  verifiedBy: Person;
  rejectedBy: Person;
  taxInvoices: Array<{ id: string; invoiceNumber: string }>;
}

export interface SaleDetail extends SaleWithInstallments {
  discountAmount?: number | string;
  soldBy?: Person;
  /** `approvedAmount` = money received on it, to give back or set against the next contract */
  cancelledContracts: Array<{ id: string; contractNumber: string; approvedAmount: number }>;
  receivables: Receivable[];
  payments: SalePayment[];
  /** Everything approved for the sale, installments included */
  approvedAmount: number;
}
