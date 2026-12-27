import type { Prisma, SaleStatus } from "@prisma/client";
import { isOverdue, todayInBangkok } from "../../lib/dates.js";
import { satang, sumOf } from "../../lib/money.js";
import { LIVE_CONTRACT_STATUSES, OPEN_INSTALLMENT_STATUSES } from "../../lib/sale-receivables.js";

// What is owed on installments. Finance, the dashboard and the customer page all
// take it from here, so the same label shows the same number everywhere (money that
// came in: see payments/collected.ts):
//
//   owed       amount due − amount paid of installments on live contracts.
//              amount paid includes recorded payments still waiting for approval
//   overdue    still open and due before today in Thailand

export const LIVE_SALE_STATUSES: SaleStatus[] = ["active", "defaulted"];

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

/** Never below 0: too much paid on one installment is not a discount on somebody else's */
export const remainingOf = (inst: Owed): number =>
  Math.max(0, satang(inst.amountDue) - satang(inst.amountPaid)) / 100;

export const sumRemaining = (rows: readonly Owed[]): number => sumOf(rows, remainingOf);

export const isOpen = (inst: { status: string }): boolean =>
  (OPEN_INSTALLMENT_STATUSES as string[]).includes(inst.status);

export const isOverdueInstallment = (inst: { status: string; dueDate: Date }, today: Date): boolean =>
  isOpen(inst) && isOverdue(inst.dueDate, today);
