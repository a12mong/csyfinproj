/**
 * Late fee maths (ค่าปรับชำระล่าช้า). Pure functions only: nothing about a fee is
 * stored per day, it is always worked out from the due date, the payments and
 * the terms on the contract, as of a given day.
 *
 * The fee can be a percentage of what is overdue, or a fixed number of baht:
 *
 *   percent / day, month, year   overdue balance × rate, for each day it was overdue
 *   percent / once               one charge, on the balance left when the grace days end
 *   fixed   / day                the same amount for every late day
 *   fixed   / once               one charge per late installment
 *
 * An installment paid within the grace days costs nothing. After that, days are
 * counted from the due date, as on the shop's paper cards.
 *
 * `capRate` is a ceiling in % per year of the overdue balance. The Contract
 * Committee's 2022 notice on car and motorcycle hire purchase allows at most 5%.
 */

export const LATE_FEE_TYPES = ["percent", "fixed"] as const;
export type LateFeeType = (typeof LATE_FEE_TYPES)[number];

export const LATE_FEE_PERIODS = ["day", "month", "year", "once"] as const;
export type LateFeePeriod = (typeof LATE_FEE_PERIODS)[number];

/** Which periods make sense for each type. */
export const PERIODS_OF: Record<LateFeeType, readonly LateFeePeriod[]> = {
  percent: ["day", "month", "year", "once"],
  fixed: ["day", "once"],
};

/** Ceiling in the Contract Committee's notice, % per year of the overdue amount. */
export const LEGAL_CAP_RATE = 5;

export interface LateFeeTerms {
  type: LateFeeType;
  value: number;
  period: LateFeePeriod;
  graceDays: number;
  /** % per year of the overdue amount; null = no ceiling */
  capRate: number | null;
  /** Drop the satang from each installment's fee */
  roundDown: boolean;
}

export interface FeeInstallment {
  dueDate: Date;
  amountDue: number;
  amountPaid: number;
  /** Payments on the installment itself: no late fees, no rejected ones */
  payments: Array<{ amount: number; paymentDate: Date }>;
}

export interface LateFeeResult {
  daysLate: number;
  fee: number;
  /** True when the ceiling lowered the fee */
  capped: boolean;
}

const DAY = 86_400_000;
const NONE: LateFeeResult = { daysLate: 0, fee: 0, capped: false };

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

const dayNumber = (d: Date) => Math.floor(d.getTime() / DAY);

export function computeLateFee(inst: FeeInstallment, terms: LateFeeTerms, asOf: Date): LateFeeResult {
  const due = dayNumber(inst.dueDate);
  const today = dayNumber(asOf);
  if (today <= due) return NONE;

  const payments = inst.payments
    .map((p) => ({ amount: p.amount, day: dayNumber(p.paymentDate) }))
    .sort((a, b) => a.day - b.day);

  // Money on the installment that no payment row explains has no date, so it is
  // taken as paid in time rather than charged for
  const undated = Math.max(0, round2(inst.amountPaid - payments.reduce((sum, p) => sum + p.amount, 0)));

  const balanceOn = (day: number) =>
    round2(
      inst.amountDue - undated - payments.reduce((sum, p) => (p.day <= day ? sum + p.amount : sum), 0)
    );

  let balance = balanceOn(due);
  let from = due;
  let balanceDays = 0;
  for (const p of payments) {
    if (balance <= 0 || p.day >= today) break;
    if (p.day <= due) continue;
    balanceDays += balance * (p.day - from);
    from = p.day;
    balance = balanceOn(p.day);
  }
  const end = balance > 0 ? today : from;
  if (balance > 0) balanceDays += balance * (today - from);

  const daysLate = end - due;
  if (daysLate <= 0) return NONE;
  if (daysLate <= terms.graceDays) return { daysLate, fee: 0, capped: false };

  const rate = terms.value / 100;
  let fee: number;
  if (terms.type === "fixed") {
    fee = terms.period === "once" ? terms.value : terms.value * daysLate;
  } else if (terms.period === "once") {
    fee = balanceOn(due + terms.graceDays) * rate;
  } else {
    const perDay = { day: 1, month: 12 / 365, year: 1 / 365 }[terms.period];
    fee = balanceDays * rate * perDay;
  }

  let capped = false;
  if (terms.capRate !== null) {
    const ceiling = (balanceDays * terms.capRate) / 100 / 365;
    if (fee > ceiling + 1e-6) {
      fee = ceiling;
      capped = true;
    }
  }

  // The tiny addition keeps 27.999999 from becoming 27
  return { daysLate, fee: terms.roundDown ? Math.floor(fee + 1e-6) : round2(fee), capped };
}

interface FeeBalance {
  fee: number;
  /** Fee money received */
  paid: number;
  waived: number;
  outstanding: number;
}

/**
 * Set fee money taken in excess on one installment against what the others still
 * owe, oldest first. Excess happens when the fee shrinks after it was paid, e.g.
 * the installment is recorded later with an earlier payment date.
 * `latest` = the same lines as of today, when `lines` are as of an earlier day:
 * money is only in excess if it is more than the fee has grown to by now.
 * `overpaid` is what no installment can use. A waiver is not money, so it never
 * counts as something to give back.
 */
export function applyFeeCredit<T extends FeeBalance>(lines: T[], latest: FeeBalance[] = lines) {
  let credit = round2(
    latest.reduce((sum, l) => sum + Math.max(0, Math.min(l.paid, round2(l.paid + l.waived - l.fee))), 0)
  );
  const credited = lines.map((line) => {
    const credit_applied = Math.min(credit, line.outstanding);
    credit = round2(credit - credit_applied);
    return { ...line, credit_applied, outstanding: round2(line.outstanding - credit_applied) };
  });
  return { lines: credited, overpaid: credit };
}

const baht = (n: number) => new Intl.NumberFormat("th-TH", { maximumFractionDigits: 2 }).format(n);

/** The terms in words, for screens and the printed contract. */
export function describeLateFee(terms: LateFeeTerms): string {
  const PER: Record<LateFeePeriod, string> = {
    day: "ต่อวัน",
    month: "ต่อเดือน",
    year: "ต่อปี",
    once: "ครั้งเดียวต่องวด",
  };
  const amount =
    terms.type === "percent"
      ? `ร้อยละ ${baht(terms.value)} ${PER[terms.period]}ของค่างวดที่ค้างชำระ`
      : `${baht(terms.value)} บาท${terms.period === "day" ? "ต่อวันต่องวด" : "ครั้งเดียวต่องวด"}`;
  const grace = terms.graceDays > 0 ? ` เมื่อชำระช้าเกิน ${terms.graceDays} วัน โดยนับจากวันครบกำหนด` : "";
  const cap = terms.capRate !== null ? ` แต่ไม่เกินร้อยละ ${baht(terms.capRate)} ต่อปีของค่างวดที่ค้างชำระ` : "";
  return amount + grace + cap;
}
