export interface User {
  id: string;
  username?: string | null;
  email: string;
  name: string;
  role: "admin" | "staff" | "viewer";
  active: boolean;
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email?: string;
  lineId?: string;
  isLineLinked?: boolean;
  linePictureUrl?: string | null;
  address?: string;
  idCardNumber: string;
  type?: "personal" | "individual" | "finance";
}

export interface CustomerWithDebtSummary extends Customer {
  totalDebt: number;
  paidAmount: number;
  overdueCount: number;
}

export interface Motorcycle {
  id: string;
  brand: string;
  model: string;
  year: number;
  chassisNumber: string;
  /** null = not known yet: the label scanned on arrival lacks it, the supplier's invoice has it */
  engineNumber: string | null;
  color: string;
  /** Before VAT; null = no purchase invoice yet. Left out for users who may not see costs. */
  costPrice?: number | null;
  /** null = not recorded */
  costVat?: number | null;
  /** null = the owner has not set it yet. Left out for users who may not see it. */
  sellingPrice?: number | null;
  status: "in_stock" | "reserved" | "sold";
  deliveryNoteItemId?: string;
  /** "Version" and "Code" printed on the supplier's invoice */
  modelVersion?: string | null;
  modelCode?: string | null;
}

export interface FinancialInstitution {
  id: string;
  name: string;
  code: string;
  contactInfo?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Sale {
  id: string;
  customerId: string;
  invoiceCustomerId?: string;
  buyerCustomerId?: string | null;
  motorcycleId: string;
  saleDate: string;
  totalPrice: number;
  downPayment: number;
  financeAmount: number;
  numInstallments?: number;
  interestRate?: number;
  paymentMethod: "cash" | "installment" | "finance_company" | "wholesale";
  financeCompanyName?: string;
  financeReferenceNumber?: string;
  financialInstitutionId?: string | null;
  commissionAmount?: number | null;
  /** The finance company will pay a commission, and nobody knows yet how much */
  commissionAwaited?: boolean;
  /** Wholesale: the bill that several motorcycles can share */
  wholesaleBill?: { id: string; billNumber: string; dueDate: string; status: "open" | "paid" | "cancelled" } | null;
  status: "active" | "completed" | "defaulted" | "cancelled";
  notes?: string;
}

export interface SaleWithInstallments extends Sale {
  customer: Customer;
  invoiceCustomer?: Customer;
  buyerCustomer?: Customer | null;
  motorcycle: Motorcycle;
  installments: (Installment & { payments?: (Payment & { taxInvoices?: any[] })[] })[];
  addons: (Addon & { priceAtSale?: number; billingOption?: string })[];
  taxInvoices?: any[];
  /** Answer of creating a cash sale: false = the money waits for someone else to approve it */
  cashApproved?: boolean | null;
  linkedContract?:
    | (Pick<
        Contract,
        "id" | "contractNumber" | "status" | "interestMethod" | "interestRate" | "numInstallments" | "totalAmount"
      >)
    | null;
}

export interface Installment {
  id: string;
  saleId: string | null;
  contractId?: string | null;
  installmentNumber: number;
  dueDate: string;
  amountDue: number;
  amountPaid: number;
  status: "pending" | "paid" | "overdue" | "partially_paid";
}

export interface InstallmentWithPayments extends Installment {
  payments: Payment[];
}

export interface Payment {
  id: string;
  installmentId: string | null;
  contractId?: string | null;
  saleId?: string | null;
  amount: number;
  paymentDate: string;
  /** "deposit" = taken from money the customer had left with the shop */
  paymentChannel: "cash" | "bank_transfer" | "line" | "deposit";
  slipImageUrl?: string;
  verified: boolean;
  verifiedByUserId?: string | null;
  /** Set when staff rejected the slip */
  rejectedAt?: string | null;
  lineMessageId?: string;
  notes?: string | null;
  /** Pays a late fee, not the installment */
  isLateFee?: boolean;
  contract?: { id: string; contractNumber: string; customer?: { id: string; name: string } } | null;
}

export interface DeliveryNote {
  id: string;
  noteNumber: string;
  supplierName: string;
  receivedDate: string;
  receivedByUserId: string;
  notes?: string;
  status: "pending" | "verified" | "cancelled";
}

export interface DeliveryNoteWithItems extends DeliveryNote {
  items: DeliveryNoteItem[];
  receivedBy: User;
}

export interface DeliveryNoteItem {
  id: string;
  deliveryNoteId: string;
  itemType: "motorcycle" | "part" | "accessory";
  description: string;
  quantity: number;
  unitCost: number;
}

export interface Addon {
  id: string;
  name: string;
  description?: string;
  price: number;
  /** Before VAT */
  costPrice: number;
  /** null = not recorded */
  costVat?: number | null;
  stockQty: number;
  type: "part" | "accessory" | "service";
  sku?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TaxInvoice {
  id: string;
  invoiceNumber: string;
  saleId?: string | null;
  paymentId?: string | null;
  customerId: string;
  type: "motorcycle" | "commission" | "installment" | "addon" | "down_payment";
  amount: number;
  vatAmount: number;
  totalAmount: number;
  issuedAt: string;
}

export interface NotificationLog {
  id: string;
  customerId: string;
  installmentId?: string;
  channel: "line" | "sms" | "email";
  message: string;
  status: "sent" | "failed" | "pending";
  sentAt?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
}

// ─── Contract types ───────────────────────────────────────────────────────────

export type InterestMethod = "flat_monthly" | "declining_balance";

export interface ScheduleRow {
  installmentNumber: number;
  dueDate: string;
  amountDue: number;
  principalPortion: number;
  interestPortion: number;
  remainingBalance: number;
}

export interface Schedule {
  monthlyAmount: number;
  totalInterest: number;
  totalAmount: number;
  rows: ScheduleRow[];
}

/** Response of GET /contracts/:id/schedule/preview */
export interface ScheduleEditPreview {
  lockReason: string | null;
  problems: string[];
  limits: {
    minMonthlyAmount: number;
    standardMonthlyAmount: number;
    maxMonthlyAmount: number;
    maxInstallments: number;
    minFirstDueDate: string;
    maxFirstDueDate: string;
  };
  schedule: Schedule | null;
}

export interface Contract {
  id: string;
  contractNumber: string;
  customerId: string;
  totalPrincipal: number;
  totalInterest: number;
  totalAmount: number;
  numInstallments: number;
  interestMethod: InterestMethod;
  /** % per month for flat_monthly, % per year for declining_balance */
  interestRate: number;
  /** Monthly amount rounded up to a multiple of this many baht; 0 = satang */
  installmentRounding: number;
  startDate: string;
  financialInstitutionId?: string | null;
  status: "active" | "completed" | "defaulted" | "cancelled";
  notes?: string | null;
  createdByUserId: string;
  createdAt: string;
  updatedAt: string;
}

export interface ContractInstallment {
  id: string;
  contractId: string;
  installmentNumber: number;
  dueDate: string;
  amountDue: number;
  principalPortion?: number | null;
  interestPortion?: number | null;
  remainingBalance?: number | null;
  amountPaid: number;
  status: "pending" | "paid" | "overdue" | "partially_paid";
}

export interface ContractPayment {
  id: string;
  contractId: string;
  installmentId?: string | null;
  amount: number;
  paymentDate: string;
  /** "deposit" = taken from money the customer had left with the shop */
  paymentChannel: "cash" | "bank_transfer" | "line" | "deposit";
  slipImageUrl?: string | null;
  notes?: string | null;
  /** Pays a late fee, not the installment */
  isLateFee?: boolean;
  verified: boolean;
  verifiedBy?: { id: string; name: string } | null;
}

export interface ContractParty {
  id: string;
  contractId: string;
  role: "owner" | "buyer" | "seller";
  partyName: string;
  partyRefId?: string | null;
  partyRefType?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ContractSaleLink {
  id: string;
  contractId: string;
  saleId: string;
  sale: Sale & { motorcycle: Motorcycle };
}

export interface ContractListItem extends Contract {
  customer: Customer;
  _count: { installments: number; payments: number };
}

export interface ContractDetail extends Contract {
  customer: Customer;
  createdBy: { id: string; name: string };
  contractSales: ContractSaleLink[];
  installments: ContractInstallment[];
  payments: ContractPayment[];
  contractParties: ContractParty[];
  /** Why the schedule can no longer be edited; null while it still can */
  scheduleLockReason?: string | null;
}

// ─── Late fees ────────────────────────────────────────────────────────────────

export interface LateFeeTerms {
  /** percent of the overdue amount, or a fixed number of baht */
  type: "percent" | "fixed";
  value: number;
  /** once = one time per late installment */
  period: "day" | "month" | "year" | "once";
  grace_days: number;
  /** Ceiling in % per year of the overdue amount; null = none */
  cap_rate: number | null;
  round_down: boolean;
}

/** The terms as the API returns them, with their wording */
export type SavedLateFeeTerms = LateFeeTerms & { text: string };

export interface LateFeeLine {
  installment_id: string;
  installment_number: number;
  due_date: string;
  days_late: number;
  fee: number;
  paid: number;
  waived: number;
  outstanding: number;
  /** The ceiling lowered this fee */
  capped: boolean;
}

/** Response of GET /late-fees/contracts/:id */
export interface ContractLateFees {
  as_of: string;
  terms: SavedLateFeeTerms | null;
  /** First due date that is charged; null = all */
  from: string | null;
  lines: LateFeeLine[];
  outstanding: number;
}
