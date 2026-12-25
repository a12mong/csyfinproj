import type { CustomerDeposit, DepositKind, Payment, Prisma } from "@prisma/client";
import type { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../../lib/dates.js";
import { httpError } from "../../lib/http-error.js";
import { lockDeposits, type Tx } from "../../lib/locks.js";
import type { PaymentPurpose } from "../../lib/sale-receivables.js";
import { satang } from "../finance/money.js";
import { releaseBike } from "./bikes.js";

// What is left of the money a customer left with the shop. Rows waiting for
// approval count: the money has moved already. Rejected ones do not.

export const DEPOSIT_PURPOSE = {
  booking: "booking_deposit",
  transfer_fee: "transfer_fee",
} as const satisfies Record<DepositKind, PaymentPurpose>;

export const DEPOSIT_LABELS: Record<DepositKind, string> = {
  booking: "มัดจำจองรถ",
  transfer_fee: "ฝากค่าโอนเล่มทะเบียน",
};

export const ledgerInclude = {
  payments: true,
  payouts: { include: { cashEntry: { select: { status: true, docNumber: true, rejectReason: true } } } },
} satisfies Prisma.CustomerDepositInclude;
type WithLedger = Prisma.CustomerDepositGetPayload<{ include: typeof ledgerInclude }>;

/** A payout in cash is approved as an entry of the drawer, any other one by itself. */
export const payoutStatus = (p: WithLedger["payouts"][number]) => p.cashEntry?.status ?? p.status;

export interface DepositFigures {
  received: number;
  /** Part of `received` that nobody has approved yet */
  pending: number;
  /** Taken off the price of a sale or a bill */
  used: number;
  /** Refunded, paid on for the customer, or kept by the shop */
  paid_out: number;
  balance: number;
}

export function figuresOf(deposit: Pick<WithLedger, "payments" | "payouts">): DepositFigures {
  const live = deposit.payments.filter((p) => !p.rejectedAt);
  const total = (rows: Array<{ amount: unknown }>) => rows.reduce((sum, r) => sum + satang(r.amount), 0);
  const incoming = live.filter((p) => p.paymentChannel !== "deposit");
  const received = total(incoming);
  const used = total(live.filter((p) => p.paymentChannel === "deposit"));
  const paidOut = total(deposit.payouts.filter((p) => payoutStatus(p) !== "rejected"));
  return {
    received: received / 100,
    pending: total(incoming.filter((p) => !p.verified)) / 100,
    used: used / 100,
    paid_out: paidOut / 100,
    balance: (received - used - paidOut) / 100,
  };
}

export async function depositFigures(db: typeof prisma | Tx, id: string): Promise<DepositFigures> {
  return figuresOf(await db.customerDeposit.findUniqueOrThrow({ where: { id }, include: ledgerInclude }));
}

/**
 * After money of a deposit moved: refuse to go below zero, close it when nothing
 * is left, open it again when something came back, and hold or release its
 * motorcycle to match. The caller holds the lock on the deposit.
 */
export async function settleDeposit(tx: Tx, deposit: CustomerDeposit): Promise<DepositFigures> {
  const figures = await depositFigures(tx, deposit.id);
  if (figures.balance < 0) {
    throw httpError(409, `เงินฝาก ${deposit.depositNumber} ถูกใช้หรือจ่ายออกไปแล้ว ต้องยกเลิกการใช้เงินนั้นก่อน`);
  }
  const closed = figures.balance === 0;
  if (closed !== (deposit.closedAt !== null)) {
    await tx.customerDeposit.update({ where: { id: deposit.id }, data: { closedAt: closed ? new Date() : null } });
  }
  if (deposit.kind === "booking" && deposit.motorcycleId) {
    if (closed) await releaseBike(tx, deposit.motorcycleId, deposit.id);
    else if (deposit.closedAt) {
      // Money came back, e.g. from a cancelled sale. The motorcycle too, unless someone else has it now
      const taken = await tx.customerDeposit.count({
        where: { motorcycleId: deposit.motorcycleId, kind: "booking", closedAt: null, id: { not: deposit.id } },
      });
      if (taken === 0) {
        await tx.motorcycle.updateMany({ where: { id: deposit.motorcycleId, status: "in_stock" }, data: { status: "reserved" } });
      }
    }
  }
  return figures;
}

/** One deposit and how much of it to use; no amount = as much as fits */
export interface DepositUse {
  id: string;
  amount?: number;
}

/** What each deposit gives towards `due`, in the order chosen. Reads only: the caller holds the locks. */
export async function planUse(
  tx: Tx,
  deposits: CustomerDeposit[],
  uses: DepositUse[],
  customerId: string,
  due: number
): Promise<Array<{ deposit: CustomerDeposit; amount: number }>> {
  const plan: Array<{ deposit: CustomerDeposit; amount: number }> = [];
  let left = satang(due);
  for (const use of uses) {
    const deposit = deposits.find((d) => d.id === use.id)!;
    if (deposit.customerId !== customerId) throw httpError(409, `มัดจำ ${deposit.depositNumber} เป็นของลูกค้ารายอื่น`);
    if (deposit.kind !== "booking") throw httpError(409, `${deposit.depositNumber} เป็นเงินฝากค่าโอนเล่ม นำมาหักค่ารถไม่ได้`);
    const balance = satang((await depositFigures(tx, deposit.id)).balance);
    if (balance <= 0) throw httpError(409, `มัดจำ ${deposit.depositNumber} ไม่มียอดเหลือแล้ว`);
    const amount = use.amount === undefined ? Math.min(balance, left) : satang(use.amount);
    if (amount > balance) {
      throw httpError(409, `มัดจำ ${deposit.depositNumber} เหลือ ${(balance / 100).toFixed(2)} บาท หักเกินจากนี้ไม่ได้`);
    }
    if (amount > left) throw httpError(400, "ยอดมัดจำที่หักมากกว่ายอดที่ลูกค้าต้องจ่าย");
    if (amount > 0) plan.push({ deposit, amount: amount / 100 });
    left -= amount;
  }
  return plan;
}

/** Money that came into a deposit and that nobody has approved yet */
export const UNAPPROVED_RECEIPTS = {
  paymentChannel: { not: "deposit" },
  verified: false,
  rejectedAt: null,
} satisfies Prisma.PaymentWhereInput;

/** Whether everything that came into the deposit is approved: only then may its use be. */
export async function depositApproved(db: typeof prisma | Tx, depositId: string): Promise<boolean> {
  return (await db.payment.count({ where: { depositId, ...UNAPPROVED_RECEIPTS } })) === 0;
}

/** Pay with deposits: a payment for each, which brings in no new money and waits for approval like any other. */
export async function takeFromDeposits(
  tx: Tx,
  uses: Array<{ deposit: CustomerDeposit; amount: number }>,
  paidFor: { purpose: PaymentPurpose; saleId?: string; wholesaleBillId?: string; batchId?: string },
  userId: string
): Promise<Payment[]> {
  const payments: Payment[] = [];
  for (const { deposit, amount } of uses) {
    payments.push(
      await tx.payment.create({
        data: {
          ...paidFor,
          depositId: deposit.id,
          amount,
          paymentChannel: "deposit",
          paymentDate: todayInBangkok(),
          recordedByUserId: userId,
        },
      })
    );
    await settleDeposit(tx, deposit);
  }
  return payments;
}

/** Lock the deposits and settle each. Only where reads are current: see FRESH_READS. */
export async function settleDeposits(tx: Tx, ids: string[]): Promise<void> {
  for (const deposit of await lockDeposits(tx, ids)) await settleDeposit(tx, deposit);
}
