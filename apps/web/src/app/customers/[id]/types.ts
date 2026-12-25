import type { CustomerWithDebtSummary } from "@csyfinproj/shared";

/** GET /customers/:id */
export interface CustomerDetail extends CustomerWithDebtSummary {
  consentAcceptedAt?: string | null;
  anonymizedAt?: string | null;
  /** Of a company: "สำนักงานใหญ่" or the branch number */
  taxBranch?: string | null;
  /** Late fees owed; not part of totalDebt */
  late_fee_debt: number;
  contracts: Array<{
    id: string;
    contract_number: string;
    status: string;
    balance: number;
    late_fee_outstanding: number;
  }>;
}
