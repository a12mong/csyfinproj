import type { Contract, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../contracts/installment-schedule.js";
import {
  LEGAL_CAP_RATE,
  computeLateFee,
  describeLateFee,
  round2,
  type LateFeeTerms,
} from "./late-fee.js";
import { lateFeeTermsSchema, toTerms, type LateFeeTermsInput } from "./late-fees.schemas.js";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Db = typeof prisma | Tx;

const fail = (message: string, statusCode: number) => Object.assign(new Error(message), { statusCode });

const OPEN_STATUSES = ["pending", "overdue", "partially_paid"] as const;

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

/** Contract columns for the given terms. */
export function lateFeeColumns(terms: LateFeeTerms | null, from: Date | null) {
  return {
    lateFeeType: terms?.type ?? null,
    lateFeeValue: terms?.value ?? null,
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

const withoutTerms: Prisma.ContractWhereInput = { status: "active", lateFeeType: null };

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
  if (!terms) throw fail("ยังไม่ได้ตั้งค่าปรับเริ่มต้น", 409);
  const { count } = await prisma.contract.updateMany({
    where: withoutTerms,
    data: lateFeeColumns(terms, from),
  });
  return { data: { updated: count } };
}

export async function saveContractTerms(id: string, terms: LateFeeTermsInput | null, from: Date | null) {
  await prisma.$transaction(async (tx) => {
    const contract = await lockContract(tx, id);
    if (contract.status !== "active" && contract.status !== "defaulted") {
      throw fail("ตั้งค่าปรับได้เฉพาะสัญญาที่ยังไม่ปิด", 409);
    }
    await tx.contract.update({ where: { id }, data: lateFeeColumns(terms && toTerms(terms), from) });
    // Taking the fee away can settle a contract that only the fee kept open
    await completeContractIfSettled(tx, id);
  });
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

type AssessableInstallment = Prisma.InstallmentGetPayload<{ include: typeof lateFeeInclude }>;

export interface LateFeeLine {
  installment_id: string;
  installment_number: number;
  due_date: Date;
  days_late: number;
  fee: number;
  paid: number;
  waived: number;
  outstanding: number;
  capped: boolean;
}

/** One installment's late fee as of a day. */
export function assessInstallment(
  contract: TermColumns & Pick<Contract, "status" | "lateFeeFrom">,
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
    capped: result.capped,
  };
}

/** Every installment of the contract that has, or had, a late fee. Oldest first. */
export async function assessContract(db: Db, id: string, asOf: Date) {
  const contract = await db.contract.findUnique({
    where: { id },
    include: { installments: { orderBy: { installmentNumber: "asc" }, include: lateFeeInclude } },
  });
  if (!contract) throw fail("Contract not found", 404);

  const lines = contract.installments
    .map((inst) => assessInstallment(contract, inst, asOf))
    .filter((l) => l.fee > 0 || l.paid > 0 || l.waived > 0);
  return { contract, lines, outstanding: round2(lines.reduce((sum, l) => sum + l.outstanding, 0)) };
}

export async function getContractLateFees(id: string, asOf: Date = todayInBangkok()) {
  const { contract, lines, outstanding } = await assessContract(prisma, id, asOf);
  return {
    data: {
      as_of: asOf,
      terms: toApi(lateFeeTermsOf(contract)),
      from: contract.lateFeeFrom,
      lines,
      outstanding,
    },
  };
}

// ─── Waiving, and closing the contract ────────────────────────────────────────

/** Serialise changes to one contract's money: payments, waivers and terms wait for each other. */
async function lockContract(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${id} FOR UPDATE`;
  const contract = await tx.contract.findUnique({ where: { id } });
  if (!contract) throw fail("Contract not found", 404);
  return contract;
}

export async function waiveLateFee(
  contractId: string,
  input: { installment_id: string; amount: number; reason: string },
  userId: string
) {
  await prisma.$transaction(async (tx) => {
    const contract = await lockContract(tx, contractId);
    if (contract.status !== "active" && contract.status !== "defaulted") {
      throw fail("ยกเว้นค่าปรับได้เฉพาะสัญญาที่ยังไม่ปิด", 409);
    }
    const { lines } = await assessContract(tx, contractId, todayInBangkok());
    const line = lines.find((l) => l.installment_id === input.installment_id);
    if (!line || line.outstanding <= 0) throw fail("งวดนี้ไม่มีค่าปรับค้าง", 409);
    if (input.amount > line.outstanding) {
      throw fail(`ยกเว้นได้ไม่เกินค่าปรับที่ค้างอยู่ ${line.outstanding.toFixed(2)} บาท`, 400);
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
  });
  return getContractLateFees(contractId);
}

/**
 * Close the contract (and its installment sales) once every installment is paid
 * and no late fee is left to collect.
 */
export async function completeContractIfSettled(tx: Tx, contractId: string) {
  const openLeft = await tx.installment.count({
    where: { contractId, status: { in: [...OPEN_STATUSES] } },
  });
  if (openLeft > 0) return;
  // A contract without a schedule has nothing to settle
  const { contract, outstanding } = await assessContract(tx, contractId, todayInBangkok());
  const running = contract.status === "active" || contract.status === "defaulted";
  if (contract.installments.length === 0 || !running || outstanding > 0) return;

  await tx.contract.update({ where: { id: contractId }, data: { status: "completed" } });
  await tx.sale.updateMany({
    where: { contractSales: { some: { contractId } }, paymentMethod: "installment" },
    data: { status: "completed" },
  });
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
