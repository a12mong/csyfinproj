import { Prisma, type Contract } from "@prisma/client";
import { todayInBangkok } from "../../lib/dates.js";
import { httpError } from "../../lib/http-error.js";
import { lockContract, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { prisma } from "../../lib/prisma.js";
import {
  LIVE_CONTRACT_STATUSES,
  OPEN_INSTALLMENT_STATUSES,
  downPaymentSettled,
  ofContract,
} from "../../lib/sale-receivables.js";
import {
  LEGAL_CAP_RATE,
  applyFeeCredit,
  computeLateFee,
  describeLateFee,
  round2,
  type LateFeeTerms,
} from "./late-fee.js";
import { lateFeeTermsSchema, toTerms, type LateFeeTermsInput } from "./late-fees.schemas.js";

type Db = typeof prisma | Tx;

// ─── Terms ────────────────────────────────────────────────────────────────────

const DEFAULT_KEY = "late_fee_default";

type TermColumns = Pick<
  Contract,
  | "lateFeeType"
  | "lateFeeValue"
  | "lateFeePeriod"
  | "lateFeeGraceDays"
  | "lateFeeCapRate"
  | "lateFeeRoundDown"
>;

/** A contract's terms, or null when it charges no late fee. */
export function lateFeeTermsOf(c: TermColumns): LateFeeTerms | null {
  if (!c.lateFeeType || !c.lateFeePeriod || c.lateFeeValue === null) return null;
  return {
    type: c.lateFeeType,
    value: Number(c.lateFeeValue),
    period: c.lateFeePeriod,
    graceDays: c.lateFeeGraceDays,
    capRate: c.lateFeeCapRate === null ? null : Number(c.lateFeeCapRate),
    roundDown: c.lateFeeRoundDown,
  };
}

/**
 * Contract columns for the given terms. `decidedNone` marks a contract that was
 * deliberately given no fee (value 0 without a type), so that it is told apart
 * from one that never had terms (both null).
 */
export function lateFeeColumns(terms: LateFeeTerms | null, from: Date | null, decidedNone = false) {
  return {
    lateFeeType: terms?.type ?? null,
    lateFeeValue: terms?.value ?? (decidedNone ? 0 : null),
    lateFeePeriod: terms?.period ?? null,
    lateFeeGraceDays: terms?.graceDays ?? 0,
    lateFeeCapRate: terms?.capRate ?? null,
    lateFeeRoundDown: terms?.roundDown ?? true,
    lateFeeFrom: terms ? from : null,
  };
}

function toApi(terms: LateFeeTerms | null) {
  return (
    terms && {
      type: terms.type,
      value: terms.value,
      period: terms.period,
      grace_days: terms.graceDays,
      cap_rate: terms.capRate,
      round_down: terms.roundDown,
      text: describeLateFee(terms),
    }
  );
}

/** The terms a new contract starts with; null until the shop has set them. */
export async function defaultLateFeeTerms(db: Db = prisma): Promise<LateFeeTerms | null> {
  const row = await db.systemSetting.findUnique({ where: { key: DEFAULT_KEY } });
  if (!row?.value) return null;
  try {
    const parsed = lateFeeTermsSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? toTerms(parsed.data) : null;
  } catch {
    return null;
  }
}

// Terms never set. Contracts decided to have no fee keep a value of 0
const withoutTerms: Prisma.ContractWhereInput = { status: "active", lateFeeType: null, lateFeeValue: null };

export async function getDefault() {
  const [terms, contractsWithout] = await Promise.all([
    defaultLateFeeTerms(),
    prisma.contract.count({ where: withoutTerms }),
  ]);
  return { data: { terms: toApi(terms), contracts_without: contractsWithout, legal_cap_rate: LEGAL_CAP_RATE } };
}

export async function saveDefault(terms: LateFeeTermsInput | null) {
  const value = terms ? JSON.stringify(terms) : "";
  await prisma.systemSetting.upsert({
    where: { key: DEFAULT_KEY },
    create: { key: DEFAULT_KEY, value },
    update: { value },
  });
  return getDefault();
}

/** Put the default terms on every running contract that has none. */
export async function applyDefaultToContracts(from: Date) {
  const terms = await defaultLateFeeTerms();
  if (!terms) throw httpError(409, "ยังไม่ได้ตั้งค่าปรับเริ่มต้น");
  const { count } = await prisma.contract.updateMany({
    where: withoutTerms,
    data: lateFeeColumns(terms, from),
  });
  return { data: { updated: count } };
}

export async function saveContractTerms(id: string, terms: LateFeeTermsInput | null, from: Date | null) {
  const save = async (tx: Tx) => {
    const contract = await lockContract(tx, id);
    if (!LIVE_CONTRACT_STATUSES.includes(contract.status)) {
      throw httpError(409, "ตั้งค่าปรับได้เฉพาะสัญญาที่ยังไม่ปิด");
    }
    await tx.contract.update({ where: { id }, data: lateFeeColumns(terms && toTerms(terms), from, true) });
    // Taking the fee away can settle a contract that only the fee kept open
    await completeContractIfSettled(tx, id);
  };
  await retryOnDeadlock(() => prisma.$transaction(save));
  return getContractLateFees(id);
}

// ─── What is owed ─────────────────────────────────────────────────────────────

export const lateFeeInclude = {
  payments: {
    where: { rejectedAt: null },
    select: { amount: true, paymentDate: true, isLateFee: true },
  },
  lateFeeWaivers: { select: { amount: true } },
} satisfies Prisma.InstallmentInclude;

/** The columns of an installment that its fee is worked out from */
const assessable = {
  id: true,
  installmentNumber: true,
  dueDate: true,
  amountDue: true,
  amountPaid: true,
  ...lateFeeInclude,
} satisfies Prisma.InstallmentSelect;
type AssessableInstallment = Prisma.InstallmentGetPayload<{ select: typeof assessable }>;

/** The columns of a contract that say what it charges */
const charging = {
  id: true,
  status: true,
  lateFeeType: true,
  lateFeeValue: true,
  lateFeePeriod: true,
  lateFeeGraceDays: true,
  lateFeeCapRate: true,
  lateFeeRoundDown: true,
  lateFeeFrom: true,
} satisfies Prisma.ContractSelect;
type ChargingContract = Omit<Prisma.ContractGetPayload<{ select: typeof charging }>, "id">;

export interface LateFeeLine {
  installment_id: string;
  installment_number: number;
  due_date: Date;
  days_late: number;
  fee: number;
  paid: number;
  waived: number;
  /** After credit_applied */
  outstanding: number;
  /** Fee money taken in excess on other installments that covers part of this one */
  credit_applied: number;
  capped: boolean;
}

/** One installment's late fee as of a day, without credit from the others. */
export function assessInstallment(
  contract: ChargingContract,
  inst: AssessableInstallment,
  asOf: Date
): LateFeeLine {
  const terms = lateFeeTermsOf(contract);
  const charged =
    terms !== null &&
    contract.status !== "cancelled" &&
    (contract.lateFeeFrom === null || inst.dueDate >= contract.lateFeeFrom);
  const result = charged
    ? computeLateFee(
        {
          dueDate: inst.dueDate,
          amountDue: Number(inst.amountDue),
          amountPaid: Number(inst.amountPaid),
          payments: inst.payments
            .filter((p) => !p.isLateFee)
            .map((p) => ({ amount: Number(p.amount), paymentDate: p.paymentDate })),
        },
        terms,
        asOf
      )
    : { daysLate: 0, fee: 0, capped: false };

  const total = (rows: Array<{ amount: unknown }>) => round2(rows.reduce((sum, r) => sum + Number(r.amount), 0));
  const paid = total(inst.payments.filter((p) => p.isLateFee));
  const waived = total(inst.lateFeeWaivers);
  return {
    installment_id: inst.id,
    installment_number: inst.installmentNumber,
    due_date: inst.dueDate,
    days_late: result.daysLate,
    fee: result.fee,
    paid,
    waived,
    outstanding: Math.max(0, round2(result.fee - paid - waived)),
    credit_applied: 0,
    capped: result.capped,
  };
}

/** The fees of a contract as of a day, with fee money taken in excess set against the others. */
function assess(contract: ChargingContract, installments: AssessableInstallment[], asOf: Date) {
  const linesOn = (day: Date) =>
    installments
      .map((inst) => assessInstallment(contract, inst, day))
      .filter((l) => l.fee > 0 || l.paid > 0 || l.waived > 0);
  const today = todayInBangkok();
  const { lines, overpaid } = applyFeeCredit(linesOn(asOf), asOf < today ? linesOn(today) : undefined);
  return { lines, outstanding: round2(lines.reduce((sum, l) => sum + l.outstanding, 0)), overpaid };
}

/** Every installment of the contract that has, or had, a late fee. Oldest first. */
export async function assessContract(db: Db, id: string, asOf: Date) {
  const contract = await db.contract.findUnique({
    where: { id },
    include: { installments: { orderBy: { installmentNumber: "asc" }, include: lateFeeInclude } },
  });
  if (!contract) throw httpError(404, "ไม่พบสัญญา");
  return { contract, ...assess(contract, contract.installments, asOf) };
}

export interface LateFeeDebt {
  outstanding: number;
  /** Late fee still owed per installment id */
  byInstallment: Map<string, number>;
}

/**
 * Late fees owed on live contracts as of today, by contract id; contracts that owe
 * none are left out. A fee is never stored, so the database first picks the few
 * installments that can have one (past due, paid late, or with fee money or a
 * waiver on them) and only those are read and worked out.
 */
export async function lateFeeDebts(contractIds?: string[]): Promise<Map<string, LateFeeDebt>> {
  const debts = new Map<string, LateFeeDebt>();
  if (contractIds?.length === 0) return debts;

  const today = todayInBangkok();
  const picked = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT i.id
    FROM contracts c
    JOIN installments i ON i.contract_id = c.id
    WHERE c.late_fee_type IS NOT NULL
      AND c.status IN (${Prisma.join(LIVE_CONTRACT_STATUSES)})
      ${contractIds ? Prisma.sql`AND c.id IN (${Prisma.join(contractIds)})` : Prisma.empty}
      AND (
        (i.status IN (${Prisma.join(OPEN_INSTALLMENT_STATUSES)}) AND i.due_date < ${today})
        OR EXISTS (
          SELECT 1 FROM payments p
          WHERE p.installment_id = i.id AND p.rejected_at IS NULL
            AND (p.is_late_fee = 1 OR p.payment_date > i.due_date)
        )
        OR EXISTS (SELECT 1 FROM late_fee_waivers w WHERE w.installment_id = i.id)
      )`;
  if (picked.length === 0) return debts;

  const rows = await prisma.installment.findMany({
    where: { id: { in: picked.map((row) => row.id) } },
    select: { ...assessable, contract: { select: charging } },
    orderBy: { installmentNumber: "asc" },
  });
  const contracts = new Map<string, { contract: ChargingContract; installments: AssessableInstallment[] }>();
  for (const { contract, ...inst } of rows) {
    const known = contracts.get(contract!.id);
    if (known) known.installments.push(inst);
    else contracts.set(contract!.id, { contract: contract!, installments: [inst] });
  }
  for (const [id, { contract, installments }] of contracts) {
    const { lines, outstanding } = assess(contract, installments, today);
    if (outstanding <= 0) continue;
    debts.set(id, { outstanding, byInstallment: new Map(lines.map((l) => [l.installment_id, l.outstanding])) });
  }
  return debts;
}

export async function getContractLateFees(id: string, asOf: Date = todayInBangkok()) {
  const { contract, lines, outstanding, overpaid } = await assessContract(prisma, id, asOf);
  const waivers = await prisma.lateFeeWaiver.findMany({
    where: { installment: { contractId: id } },
    include: { installment: { select: { installmentNumber: true } }, createdBy: { select: { id: true, name: true } } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
  return {
    data: {
      as_of: asOf,
      terms: toApi(lateFeeTermsOf(contract)),
      // No fee because someone chose so, not because terms were never set
      decided_none: contract.lateFeeType === null && contract.lateFeeValue !== null,
      from: contract.lateFeeFrom,
      lines,
      outstanding,
      // Fee money received that no installment can use: to be returned outside the system
      overpaid,
      waivers: waivers.map((w) => ({
        installment_number: w.installment.installmentNumber,
        amount: Number(w.amount),
        reason: w.reason,
        created_by: w.createdBy,
        created_at: w.createdAt,
      })),
    },
  };
}

// ─── Waiving, and closing the contract ────────────────────────────────────────

export async function waiveLateFee(
  contractId: string,
  input: { installment_id: string; amount: number; reason: string },
  userId: string
) {
  const waive = async (tx: Tx) => {
    const contract = await lockContract(tx, contractId);
    if (!LIVE_CONTRACT_STATUSES.includes(contract.status)) {
      throw httpError(409, "ยกเว้นค่าปรับได้เฉพาะสัญญาที่ยังไม่ปิด");
    }
    const { lines } = await assessContract(tx, contractId, todayInBangkok());
    const line = lines.find((l) => l.installment_id === input.installment_id);
    if (!line || line.outstanding <= 0) throw httpError(409, "งวดนี้ไม่มีค่าปรับค้าง");
    if (input.amount > line.outstanding) {
      throw httpError(400, `ยกเว้นได้ไม่เกินค่าปรับที่ค้างอยู่ ${line.outstanding.toFixed(2)} บาท`);
    }
    await tx.lateFeeWaiver.create({
      data: {
        installmentId: input.installment_id,
        amount: input.amount,
        reason: input.reason,
        createdByUserId: userId,
      },
    });
    await completeContractIfSettled(tx, contractId);
  };
  await retryOnDeadlock(() => prisma.$transaction(waive));
  return getContractLateFees(contractId);
}

/**
 * Close the contract's installment sales whose down payment is approved in full.
 * The others stay as they are: approving the down payment closes them.
 */
export async function completeSalesOfContract(tx: Tx, contractId: string) {
  const sales = await tx.sale.findMany({
    where: {
      contractSales: { some: { contractId } },
      paymentMethod: "installment",
      status: { notIn: ["cancelled", "completed"] },
    },
    select: { id: true },
    orderBy: { id: "asc" },
  });
  for (const { id } of sales) {
    if (!(await downPaymentSettled(tx, id))) continue;
    await tx.sale.updateMany({ where: { id, status: { not: "cancelled" } }, data: { status: "completed" } });
  }
}

/**
 * Close the contract (and its installment sales) once every installment is paid,
 * no late fee is left to collect and no payment waits for approval.
 */
export async function completeContractIfSettled(tx: Tx, contractId: string) {
  const openLeft = await tx.installment.count({
    where: { contractId, status: { in: OPEN_INSTALLMENT_STATUSES } },
  });
  if (openLeft > 0) return;
  const unapproved = await tx.payment.count({
    where: { ...(await ofContract(tx, contractId)), verified: false, rejectedAt: null },
  });
  if (unapproved > 0) return;
  // A contract without a schedule has nothing to settle
  const { contract, outstanding } = await assessContract(tx, contractId, todayInBangkok());
  const running = LIVE_CONTRACT_STATUSES.includes(contract.status);
  if (contract.installments.length === 0 || !running || outstanding > 0) return;

  await tx.contract.update({ where: { id: contractId }, data: { status: "completed" } });
  await completeSalesOfContract(tx, contractId);
}

/** Undo completeContractIfSettled after a payment that closed the contract is rejected. */
export async function reopenContract(tx: Tx, contractId: string) {
  const reopened = await tx.contract.updateMany({
    where: { id: contractId, status: "completed" },
    data: { status: "active" },
  });
  if (reopened.count > 0) {
    await tx.sale.updateMany({
      where: {
        contractSales: { some: { contractId } },
        paymentMethod: "installment",
        status: "completed",
      },
      data: { status: "active" },
    });
  }
}
