import type { BikeLike } from "./bike";
import { splitVat, toBaht, toSatang } from "./document-math";
import { sumMoney, toNum } from "./format";

// What a finance company pays on top of the price. Often nobody knows the amount
// before its statement or the transfer itself is there.

const VAT_RATE = 7;

// ─── One motorcycle ───────────────────────────────────────────────────────────

/** What is known of a commission that has not come in */
export type CommissionState = "awaited" | "known" | "none";

export const COMMISSION_STATES: Record<CommissionState, { label: string; short: string }> = {
  awaited: { label: "รอทราบยอด", short: "รอยอด" },
  known: { label: "ทราบยอดแล้ว", short: "ทราบยอด" },
  none: { label: "ไม่มีค่าคอม", short: "ไม่มี" },
};

/** The figures of one or several commissions: tax invoices are made per motorcycle, so VAT is too. */
export function vatOf(commissions: number[]) {
  const parts = commissions.map((amount) => splitVat(amount, VAT_RATE, true));
  return { beforeVat: sumMoney(parts, (p) => p.beforeVat), vat: sumMoney(parts, (p) => p.vat) };
}

// ─── Waiting, by finance company ──────────────────────────────────────────────

export interface WaitingCommission {
  id: string;
  saleDate: string;
  daysWaiting: number;
  financeReferenceNumber: string | null;
  customer: { id: string; name: string };
  motorcycle: Extract<BikeLike, { chassisNumber: string }>;
  /** Including VAT. Null: not known yet */
  commission: number | null;
  /** The rest of the price, when that is not here either */
  payoutWaiting: number;
}

export interface WaitingCompany {
  company: { id: string; name: string };
  sales: WaitingCommission[];
}

export interface CommissionsWaiting {
  data: WaitingCompany[];
  /** Motorcycles, not companies */
  total: number;
}

// ─── One transfer for several motorcycles ─────────────────────────────────────

/** What is typed from the statement of the finance company */
export interface TransferInput {
  /** What reached the account */
  received: string;
  withheld: string;
  /** By sale. Empty: not part of this transfer */
  amounts: Record<string, string>;
  /** Whether the amounts per motorcycle include VAT */
  includesVat: boolean;
}

/** The sums of a transfer, and what is left between them and the money in the account. */
export function transferFigures({ received, withheld, amounts, includesVat }: TransferInput) {
  const sales = Object.entries(amounts)
    .filter(([, typed]) => toNum(typed) > 0)
    .map(([id, typed]) => ({ id, commission: splitVat(toNum(typed), VAT_RATE, includesVat).includingVat }));
  const gapOf = () =>
    toSatang(toNum(received)) + toSatang(toNum(withheld)) - sales.reduce((sum, s) => sum + toSatang(s.commission), 0);

  // The company adds VAT to the total, we to each motorcycle: that can differ by a satang for each
  const rounding = gapOf();
  const last = sales[sales.length - 1];
  if (!includesVat && last && Math.abs(rounding) <= sales.length) last.commission = toBaht(toSatang(last.commission) + rounding);

  const total = sumMoney(sales, (s) => s.commission);
  return {
    sales,
    ...vatOf(sales.map((s) => s.commission)),
    /** Including VAT, before the tax withheld */
    total,
    /** Above zero: more came in than is divided. Below zero: less */
    gap: toBaht(gapOf()),
  };
}
