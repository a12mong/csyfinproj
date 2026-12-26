export interface ImportIssue {
  level: "error" | "warning";
  sheet: string;
  row: number;
  column?: string;
  message: string;
}

export type MissingInfo = "id_card" | "phone" | "sale" | "cash_price";

export interface PreviewContract {
  row: number;
  account_no: string;
  customer_name: string;
  status: "ready" | "error" | "already_imported";
  issues: ImportIssue[];
  missing: MissingInfo[];
  summary: null | {
    contract_date: string;
    motorcycle: { brand: string; model: string; color: string; chassis_number: string; engine_number: string } | null;
    hp_price: number;
    down_payment: number;
    num_installments: number;
    installment_amount: number;
    first_due_date: string;
    last_due_date: string;
    paid_installments: number;
    paid_amount: number;
    remaining: number;
    overdue_installments: number;
    existing_customer: boolean;
  };
}

export interface ImportPreview {
  file_hash: string;
  ready_count: number;
  error_count: number;
  already_imported_count: number;
  ready_remaining: number;
  ready_paid: number;
  file_issues: ImportIssue[];
  contracts: PreviewContract[];
}

export interface ImportResult {
  imported_count: number;
  failed_count: number;
  error_count: number;
  already_imported_count: number;
  results: Array<{
    row: number;
    account_no: string;
    customer_name: string;
    status: "imported" | "failed" | "error" | "already_imported";
    contract_id?: string;
    message?: string;
  }>;
}

export interface IncompleteContract {
  id: string;
  contract_number: string;
  contract_date: string;
  customer_name: string;
  notes: string | null;
  schedule_total: number;
  remaining: number;
  down_payment: number | null;
  missing: MissingInfo[];
}

export const MISSING_LABELS: Record<MissingInfo, string> = {
  id_card: "เลขบัตรประชาชน",
  phone: "เบอร์โทร",
  sale: "ข้อมูลรถและใบขาย",
  cash_price: "ราคาเงินสด",
};
