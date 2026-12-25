import { Prisma, type SaleStatus } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { isOverdue, todayInBangkok, type DateRange } from "../../lib/dates.js";
import { LIVE_CONTRACT_STATUSES, OPEN_INSTALLMENT_STATUSES } from "../../lib/sale-receivables.js";
import { assessContract } from "../late-fees/late-fees.service.js";

// What the money figures mean. Finance, the dashboard and the customer page all
// take them from here, so the same label shows the same number everywhere:
//
//   collected  approved payments, by payment date. Late fees are included, and so
//              is money customers leave as a deposit; paying with that deposit
//              later brings in nothing and is left out.
//   pending    recorded payments nobody has approved or rejected yet
//   owed       amount due − amount paid of installments on live contracts.
//              amount paid includes recorded payments still waiting for approval
//   overdue    still open and due before today in Thailand

const LIVE_SALE_STATUSES: SaleStatus[] = ["active", "defaulted"];

/** Installments whose money is still owed. Old ones can hang off a sale without a contract. */
export const LIVE_INSTALLMENT: Prisma.InstallmentWhereInput = {
  OR: [
    { contract: { status: { in: LIVE_CONTRACT_STATUSES } } },
    { contractId: null, sale: { status: { in: LIVE_SALE_STATUSES } } },
  ],
};

export const OPEN_INSTALLMENT: Prisma.InstallmentWhereInput = {
  ...LIVE_INSTALLMENT,
  status: { in: OPEN_INSTALLMENT_STATUSES },
};

export const overdueInstallment = (today: Date = todayInBangkok()): Prisma.InstallmentWhereInput => ({
  ...OPEN_INSTALLMENT,
  dueDate: { lt: today },
});

interface Owed {
  amountDue: unknown;
  amountPaid: unknown;
}

export const satang = (n: unknown) => Math.round(Number(n ?? 0) * 100);

export function sumOf<T>(rows: readonly T[], pick: (row: T) => unknown): number {
  return rows.reduce((sum, row) => sum + satang(pick(row)), 0) / 100;
}

/** Never below 0: too much paid on one installment is not a discount on somebody else's */
export const remainingOf = (inst: Owed): number =>
  Math.max(0, satang(inst.amountDue) - satang(inst.amountPaid)) / 100;

export const sumRemaining = (rows: readonly Owed[]): number => sumOf(rows, remainingOf);

export const isOpen = (inst: { status: string }): boolean =>
  (OPEN_INSTALLMENT_STATUSES as string[]).includes(inst.status);

export const isOverdueInstallment = (inst: { status: string; dueDate: Date }, today: Date): boolean =>
  isOpen(inst) && isOverdue(inst.dueDate, today);

/** Payments that brought money in: not those taken out of a deposit the shop already held */
export const NEW_MONEY = { paymentChannel: { not: "deposit" } } satisfies Prisma.PaymentWhereInput;

/** Money that came in during the range: see the definitions above. */
export async function collectedIn(range: DateRange) {
  const groups = await prisma.payment.groupBy({
    by: ["verified", "isLateFee", "paymentChannel"],
    where: { paymentDate: { gte: range.start, lt: range.end }, rejectedAt: null, ...NEW_MONEY },
    _sum: { amount: true },
    _count: { _all: true },
  });
  const approved = groups.filter((g) => g.verified);
  const total = (rows: typeof groups) => sumOf(rows, (g) => g._sum.amount);
  return {
    collected: total(approved),
    count: approved.reduce((n, g) => n + g._count._all, 0),
    lateFees: total(approved.filter((g) => g.isLateFee)),
    cash: total(approved.filter((g) => g.paymentChannel === "cash")),
    transfer: total(approved.filter((g) => g.paymentChannel !== "cash")),
    pending: total(groups.filter((g) => !g.verified)),
  };
}

export interface LateFeeDebt {
  outstanding: number;
  /** Late fee still owed per installment id */
  byInstallment: Map<string, number>;
}

const ASSESS_AT_ONCE = 8;

/**
 * Late fees owed on live contracts, by contract id; contracts that owe none are
 * left out. A fee is never stored, so contracts where something was paid late or
 * is past due are picked first and only those are worked out.
 */
export async function lateFeeDebts(
  contractIds?: string[],
  asOf: Date = todayInBangkok()
): Promise<Map<string, LateFeeDebt>> {
  const debts = new Map<string, LateFeeDebt>();
  if (contractIds?.length === 0) return debts;

  const candidates = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT DISTINCT c.id
    FROM contracts c
    JOIN installments i ON i.contract_id = c.id
    WHERE c.late_fee_type IS NOT NULL
      AND c.status IN (${Prisma.join(LIVE_CONTRACT_STATUSES)})
      ${contractIds ? Prisma.sql`AND c.id IN (${Prisma.join(contractIds)})` : Prisma.empty}
      AND (
        (i.status IN (${Prisma.join(OPEN_INSTALLMENT_STATUSES)}) AND i.due_date < ${asOf})
        OR EXISTS (
          SELECT 1 FROM payments p
          WHERE p.installment_id = i.id AND p.rejected_at IS NULL
            AND p.is_late_fee = 0 AND p.payment_date > i.due_date
        )
      )`;

  for (let i = 0; i < candidates.length; i += ASSESS_AT_ONCE) {
    const chunk = candidates.slice(i, i + ASSESS_AT_ONCE);
    const results = await Promise.all(chunk.map(({ id }) => assessContract(prisma, id, asOf)));
    for (const { contract, lines, outstanding } of results) {
      if (outstanding <= 0) continue;
      debts.set(contract.id, {
        outstanding,
        byInstallment: new Map(lines.map((l) => [l.installment_id, l.outstanding])),
      });
    }
  }
  return debts;
}
