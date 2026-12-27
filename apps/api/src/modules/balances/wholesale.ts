import type { Prisma } from "@prisma/client";
import type { prisma } from "../../lib/prisma.js";
import type { Tx } from "../../lib/locks.js";
import { satang } from "../../lib/money.js";

// What a wholesale bill is worth and how much of it is paid. Nothing of it is
// stored: the total is the price of the motorcycles still on the bill.

export const billLedger = {
  sales: { where: { status: { not: "cancelled" } }, select: { totalPrice: true, discountAmount: true } },
  payments: { where: { rejectedAt: null }, select: { amount: true, verified: true } },
} satisfies Prisma.WholesaleBillInclude;
type Ledger = {
  sales: Array<{ totalPrice: unknown; discountAmount: unknown }>;
  payments: Array<{ amount: unknown; verified: boolean }>;
};

export interface BillFigures {
  total: number;
  approved: number;
  /** Recorded, waiting for approval */
  pending: number;
  /** Not recorded yet */
  outstanding: number;
}

/** Of a bill's live sales and its payments that were not rejected. */
export function billFiguresOf({ sales, payments }: Ledger): BillFigures {
  const total = sales.reduce((sum, s) => sum + satang(s.totalPrice) - satang(s.discountAmount), 0);
  const paid = (verified: boolean) =>
    payments.filter((p) => p.verified === verified).reduce((sum, p) => sum + satang(p.amount), 0);
  const [approved, pending] = [paid(true), paid(false)];
  return {
    total: total / 100,
    approved: approved / 100,
    pending: pending / 100,
    outstanding: Math.max(0, total - approved - pending) / 100,
  };
}

export async function billFigures(db: typeof prisma | Tx, id: string): Promise<BillFigures> {
  return billFiguresOf(await db.wholesaleBill.findUniqueOrThrow({ where: { id }, select: billLedger }));
}

/**
 * After a payment or the motorcycles changed: the bill is paid once all of its
 * price is approved, and its sales are finished with it. Something taken back
 * opens both again. The caller holds the lock on the bill.
 */
export async function settleBill(tx: Tx, id: string): Promise<void> {
  const { total, approved, pending } = await billFigures(tx, id);
  const paid = total > 0 && approved >= total && pending === 0;
  await tx.wholesaleBill.updateMany({
    where: { id, status: paid ? "open" : "paid" },
    data: { status: paid ? "paid" : "open" },
  });
  await tx.sale.updateMany({
    where: { wholesaleBillId: id, status: paid ? "active" : "completed" },
    data: { status: paid ? "completed" : "active" },
  });
}
