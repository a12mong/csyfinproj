/**
 * Installment maths for in-house hire-purchase contracts. Pure functions only:
 * the create, preview and edit endpoints (and the seed) all go through here, so
 * a schedule that was previewed is the schedule that gets saved.
 *
 * Two methods, chosen per contract:
 *
 * - flat_monthly (ดอกเบี้ยคงที่) — the shop's paper card. `rate` is % per MONTH.
 *     total interest = principal × rate% × months
 *     every installment is the same amount; "คงเหลือ" is what is still owed on
 *     the hire-purchase price, interest included.
 *
 * - declining_balance (ลดต้นลดดอก) — EMI. `rate` is % per YEAR.
 *     interest of a period = outstanding principal × rate% / 12
 *     the last installment clears the rounding remainder; "คงเหลือ" is the
 *     outstanding principal.
 */

export type InterestMethod = "flat_monthly" | "declining_balance";

/** Round the monthly amount UP to a multiple of this many baht; 0 = keep satang. */
export const ROUNDING_STEPS = [0, 1, 5, 10] as const;
export type RoundingStep = (typeof ROUNDING_STEPS)[number];

/** Highest rate each method accepts, in its own unit. Catches a yearly rate typed as a monthly one. */
export const MAX_RATE: Record<InterestMethod, number> = {
  flat_monthly: 5,
  declining_balance: 100,
};

export const DEFAULT_ROUNDING: Record<InterestMethod, RoundingStep> = {
  flat_monthly: 10,
  declining_balance: 0,
};

export interface ScheduleTerms {
  method: InterestMethod;
  principal: number;
  /** % per month for flat_monthly, % per year for declining_balance */
  rate: number;
  numInstallments: number;
  roundTo: RoundingStep;
}

export interface ScheduleRow {
  installmentNumber: number;
  dueDate: Date;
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

/** An amount or rate the caller can fix; `message` is safe to show to staff. */
export class ScheduleError extends Error {
  statusCode = 422;
}

const toSatang = (baht: number) => Math.round(baht * 100);
const toBaht = (satang: number) => satang / 100;

/**
 * Due date for installment `n` (1-based): the same day of the month as the
 * start date, n months later — clamped to the last day of shorter months, so a
 * contract starting on Jan 31 is due Feb 28/29, Mar 31, Apr 30, ...
 * Dates are date-only (@db.Date), so work in UTC to avoid timezone shifts.
 */
export function dueDateFor(startDate: Date, n: number): Date {
  const y = startDate.getUTCFullYear();
  const m = startDate.getUTCMonth() + n;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(startDate.getUTCDate(), lastDay)));
}

/**
 * The monthly amount the formula gives before any rounding step, in whole
 * satang: the least that pays the principal and the agreed interest in
 * `numInstallments` months.
 */
export function minimumMonthlyAmount(terms: ScheduleTerms): number {
  const { method, principal, rate, numInstallments: n } = terms;
  if (method === "flat_monthly") {
    // Exact integer maths (rate in 1/100 %), so 1,820.00 never becomes 1,820.01
    const p = BigInt(toSatang(principal));
    const r = BigInt(Math.round(rate * 100));
    const numerator = p * 10000n + p * r * BigInt(n);
    const denominator = BigInt(n) * 10000n;
    return toBaht(Number((numerator + denominator - 1n) / denominator));
  }
  // EMI, to the nearest satang; the last installment settles the difference
  if (rate === 0) return toBaht(toSatang(principal / n));
  const r = rate / 12 / 100;
  const factor = Math.pow(1 + r, n);
  return toBaht(toSatang((principal * r * factor) / (factor - 1)));
}

/** The monthly amount the system proposes: the minimum, rounded up to `roundTo`. */
export function standardMonthlyAmount(terms: ScheduleTerms): number {
  const minimum = minimumMonthlyAmount(terms);
  // A flat contract with interest simply collects the rounding. The others must
  // end on exactly what is owed, so on a small loan a big step could finish it
  // early; fall back to a smaller step then.
  for (const step of [...ROUNDING_STEPS].reverse()) {
    if (step > terms.roundTo) continue;
    if (step === 0) break;
    const candidate = toBaht(Math.ceil(toSatang(minimum) / (step * 100)) * step * 100);
    if (amounts(terms, candidate) !== null) return candidate;
  }
  if (amounts(terms, minimum) !== null) return minimum;
  // Many months on a few baht: round to the nearest satang and let the last one settle it
  return toBaht(Math.max(1, Math.floor(toSatang(terms.principal) / terms.numInstallments)));
}

/** Split into rows, in satang. null when the loan would be paid off before the last month. */
function amounts(terms: ScheduleTerms, monthlyAmount: number) {
  const { method, rate, numInstallments: n } = terms;
  const principal = toSatang(terms.principal);
  const monthly = toSatang(monthlyAmount);
  const rows: Array<{ due: number; principal: number; interest: number; balance: number }> = [];

  if (method === "flat_monthly") {
    // Interest-free: the total is the principal, so the last month takes the remainder
    const total = rate === 0 ? principal : monthly * n;
    let owed = total;
    for (let i = 1; i <= n; i++) {
      const last = i === n;
      const due = last ? owed : monthly;
      if (due <= 0) return null;
      // Even split; the odd satang are spread so interest never goes negative
      const principalPart =
        rate === 0 ? due : Math.floor((principal * i) / n) - Math.floor((principal * (i - 1)) / n);
      owed -= due;
      rows.push({ due, principal: principalPart, interest: due - principalPart, balance: owed });
    }
    return rows;
  }

  const r = rate / 12 / 100;
  let remaining = principal;
  for (let i = 1; i <= n; i++) {
    const interest = toSatang(toBaht(remaining) * r);
    const principalPart = i === n ? remaining : monthly - interest;
    if (principalPart <= 0) return null;
    remaining -= principalPart;
    rows.push({ due: principalPart + interest, principal: principalPart, interest, balance: remaining });
  }
  return rows;
}

/**
 * Build the whole schedule.
 * @param firstDueDate defaults to one month after `startDate`
 * @param monthlyAmount defaults to the standard amount
 */
export function buildSchedule(
  terms: ScheduleTerms & { startDate: Date; firstDueDate?: Date; monthlyAmount?: number }
): Schedule {
  const monthlyAmount = terms.monthlyAmount ?? standardMonthlyAmount(terms);
  const split = amounts(terms, monthlyAmount);
  if (!split) {
    throw new ScheduleError(
      `ค่างวด ${formatBaht(monthlyAmount)} บาท ทำให้ยอดหมดก่อนครบ ${terms.numInstallments} งวด กรุณาลดจำนวนงวดหรือลดค่างวด`
    );
  }

  // Count from the start date whenever the first due date is the usual one, so a
  // contract signed on the 31st goes back to the 31st after February
  const usualFirstDue = dueDateFor(terms.startDate, 1);
  const firstDue = terms.firstDueDate ?? usualFirstDue;
  const isUsual = firstDue.getTime() === usualFirstDue.getTime();

  const rows = split.map((row, i) => ({
    installmentNumber: i + 1,
    dueDate: isUsual ? dueDateFor(terms.startDate, i + 1) : dueDateFor(firstDue, i),
    amountDue: toBaht(row.due),
    principalPortion: toBaht(row.principal),
    interestPortion: toBaht(row.interest),
    remainingBalance: toBaht(row.balance),
  }));
  const totalInterest = split.reduce((sum, row) => sum + row.interest, 0);

  return {
    monthlyAmount,
    totalInterest: toBaht(totalInterest),
    totalAmount: toBaht(toSatang(terms.principal) + totalInterest),
    rows,
  };
}

// ─── Rules for editing a schedule ─────────────────────────────────────────────

/** How far above the standard amount an edited installment may go. */
export const MAX_INCREASE = 0.02;
/** Longest schedule an edit may produce (a contract that is already longer may stay so). */
export const MAX_EDIT_INSTALLMENTS = 60;

export interface ScheduleEdit {
  numInstallments: number;
  firstDueDate: Date;
  monthlyAmount: number;
}

export interface EditLimits {
  minMonthlyAmount: number;
  standardMonthlyAmount: number;
  maxMonthlyAmount: number;
  maxInstallments: number;
  /** Exclusive lower bounds are already applied: any date from here on is allowed */
  minFirstDueDate: Date;
  maxFirstDueDate: Date;
}

/** The range an edit must stay inside, for the number of installments asked for. */
export function editLimits(
  contract: ScheduleTerms & { startDate: Date },
  numInstallments: number,
  today: Date
): EditLimits {
  const terms = { ...contract, numInstallments };
  const standard = standardMonthlyAmount(terms);
  const earliest = Math.max(contract.startDate.getTime(), today.getTime()) + 86_400_000;
  return {
    minMonthlyAmount: Math.min(minimumMonthlyAmount(terms), standard),
    standardMonthlyAmount: standard,
    maxMonthlyAmount: toBaht(Math.floor(toSatang(standard) * (1 + MAX_INCREASE))),
    maxInstallments: Math.max(MAX_EDIT_INSTALLMENTS, contract.numInstallments),
    minFirstDueDate: new Date(earliest),
    maxFirstDueDate: dueDateFor(contract.startDate, 2),
  };
}

/**
 * Check an edit against the contract. The rate and the principal are contract
 * terms and cannot be edited, so a lower installment is only ever possible by
 * spreading the same debt over more months.
 * @returns the problems found, in Thai; empty when the edit is fine
 */
export function checkScheduleEdit(
  contract: ScheduleTerms & { startDate: Date },
  edit: ScheduleEdit,
  today: Date
): string[] {
  const { numInstallments: n, monthlyAmount, firstDueDate } = edit;
  const limits = editLimits(contract, n, today);
  const problems: string[] = [];

  if (n > limits.maxInstallments) {
    problems.push(`จำนวนงวดต้องไม่เกิน ${limits.maxInstallments} งวด`);
  }
  if (monthlyAmount < limits.minMonthlyAmount) {
    problems.push(
      `ค่างวด ${formatBaht(monthlyAmount)} บาท ต่ำเกินไป ยอดจัด ${formatBaht(contract.principal)} บาท ` +
        `ดอกเบี้ย ${rateLabel(contract.method, contract.rate)} ผ่อน ${n} งวด ต้องไม่ต่ำกว่างวดละ ${formatBaht(limits.minMonthlyAmount)} บาท`
    );
  }
  if (monthlyAmount > limits.maxMonthlyAmount) {
    problems.push(
      `ค่างวด ${formatBaht(monthlyAmount)} บาท สูงเกินเงื่อนไขสัญญา ผ่อน ${n} งวด ต้องไม่เกินงวดละ ${formatBaht(limits.maxMonthlyAmount)} บาท`
    );
  }
  if (firstDueDate < limits.minFirstDueDate) {
    problems.push("วันครบกำหนดงวดแรกต้องอยู่หลังวันนี้ และหลังวันที่เริ่มสัญญา");
  }
  if (firstDueDate > limits.maxFirstDueDate) {
    problems.push("วันครบกำหนดงวดแรกต้องไม่เกิน 2 เดือนนับจากวันที่เริ่มสัญญา");
  }
  return problems;
}

// ─── Labels ───────────────────────────────────────────────────────────────────

export function formatBaht(n: number): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function rateLabel(method: InterestMethod, rate: number): string {
  return method === "flat_monthly"
    ? `${rate.toFixed(2)}% ต่อเดือน (คงที่)`
    : `${rate.toFixed(2)}% ต่อปี (ลดต้นลดดอก)`;
}

/** Today's date in Thailand as a UTC-midnight, date-only value (the server runs in UTC). */
export function todayInBangkok(now: Date = new Date()): Date {
  const local = new Date(now.getTime() + 7 * 3_600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()));
}
