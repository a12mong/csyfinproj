import type { CashDirection } from "@prisma/client";
import { todayInBangkok } from "../../lib/dates.js";
import type { PaymentPurpose } from "../../lib/sale-receivables.js";
import { satang } from "../../lib/money.js";
import { CASH_CATEGORIES, categoryOf } from "./categories.js";

// The arithmetic of one count, without the database:
//
//   expected = opening + customers' cash + other money in − money out − cash handed back
//
// Money counts from the moment it moved, approved or not: cash that waits for an
// approval already lies in the drawer, and lunch money is gone before anyone signs
// for it. A rejected row stops counting.

/** Customers' cash, by what it paid for. The keys are those of payments.purpose. */
export const PAYMENT_LINES: Record<PaymentPurpose, string> = {
  motorcycle: "ขายสด",
  down_payment: "เงินดาวน์",
  installment: "ค่างวด",
  late_fee: "ค่าปรับ",
  addon: "สินค้า/บริการเสริม",
  finance_payout: "ยอดจัดไฟแนนซ์",
  commission: "ค่าคอมมิชชัน",
  promotion_fee: "ค่าส่งเสริมการขาย",
  wholesale: "รับชำระขายส่ง",
  booking_deposit: "เงินมัดจำจองรถ",
  transfer_fee: "เงินฝากค่าโอนเล่ม",
};
/** Cash of a payment that was rejected after a count had included it */
const HANDED_BACK = { key: "payment_returned", label: "คืนเงินรายการรับชำระที่ปฏิเสธ" };

export interface StatementLine {
  /** A payment purpose, a key of CASH_CATEGORIES, or payment_returned */
  key: string;
  label: string;
  amount: number;
  count: number;
  /** Part of the amount that nobody has approved yet */
  pending: number;
}

export interface Statement {
  opening: number;
  money_in: StatementLine[];
  money_out: StatementLine[];
  total_in: number;
  total_out: number;
  /** What should be in the drawer at the end */
  expected: number;
  /** Parts sales the customers transferred: never in the drawer, so in no total above */
  parts_transfer: number;
}

export interface PaymentMovement {
  purpose: PaymentPurpose;
  amount: unknown;
  verified: boolean;
}

export interface EntryMovement {
  direction: CashDirection;
  category: string;
  amount: unknown;
  transferAmount: unknown;
  status: "pending" | "approved" | "rejected";
}

export function buildStatement(
  opening: unknown,
  moves: { received: PaymentMovement[]; handedBack: Array<{ amount: unknown }>; entries: EntryMovement[] }
): Statement {
  const lines = new Map<string, { direction: CashDirection; key: string; label: string; amount: number; count: number; pending: number }>();
  const add = (direction: CashDirection, key: string, label: string, amount: unknown, pending: boolean) => {
    const line = lines.get(`${direction}.${key}`) ?? { direction, key, label, amount: 0, count: 0, pending: 0 };
    line.amount += satang(amount);
    line.count += 1;
    if (pending) line.pending += satang(amount);
    lines.set(`${direction}.${key}`, line);
  };

  for (const p of moves.received) add("cash_in", p.purpose, PAYMENT_LINES[p.purpose], p.amount, !p.verified);
  for (const p of moves.handedBack) add("cash_out", HANDED_BACK.key, HANDED_BACK.label, p.amount, false);
  const live = moves.entries.filter((e) => e.status !== "rejected");
  for (const e of live) {
    add(e.direction, e.category, categoryOf(e.category)?.label ?? e.category, e.amount, e.status === "pending");
  }

  // As on the shop's sheet: customers' money first, then the categories in their own order
  const order = [...Object.keys(PAYMENT_LINES), ...CASH_CATEGORIES.map((c) => c.key), HANDED_BACK.key];
  const side = (direction: CashDirection) =>
    [...lines.values()]
      .filter((l) => l.direction === direction)
      .sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const total = (rows: Array<{ amount: number }>) => rows.reduce((sum, r) => sum + r.amount, 0);
  const show = ({ key, label, amount, count, pending }: ReturnType<typeof side>[number]): StatementLine => ({
    key,
    label,
    amount: amount / 100,
    count,
    pending: pending / 100,
  });

  const moneyIn = side("cash_in");
  const moneyOut = side("cash_out");
  return {
    opening: satang(opening) / 100,
    money_in: moneyIn.map(show),
    money_out: moneyOut.map(show),
    total_in: total(moneyIn) / 100,
    total_out: total(moneyOut) / 100,
    expected: (satang(opening) + total(moneyIn) - total(moneyOut)) / 100,
    parts_transfer: live.reduce((sum, e) => sum + satang(e.transferAmount), 0) / 100,
  };
}

export interface CountMoment {
  /** The day that was counted, and when */
  businessDate: Date;
  countedAt: Date;
}

/** Whether a count already had the cash of that day: also the day itself, when it was counted the next morning. */
const hadCashOf = (count: CountMoment, day: Date) =>
  day < count.businessDate ||
  (day.getTime() === count.businessDate.getTime() && todayInBangkok(count.countedAt) > count.businessDate);

/**
 * Whether a customer's cash is taken to be in the drawer until staff say otherwise.
 * `counts` = those not returned, newest first; empty while the drawer is being started.
 */
export function isInDrawer(
  payment: {
    verified: boolean;
    createdAt: Date;
    paymentDate: Date;
    /** Staff say they took this money; a sale also makes rows for money it only expects */
    received: boolean;
    recordedBy: unknown;
  },
  counts: CountMoment[]
): { included: boolean; backdated: boolean } {
  const [last] = counts;
  // At the start only money staff say they received can be part of the first amount
  if (!last) return { backdated: false, included: payment.received };

  // Received, but entered after its day was counted: most likely its cash was in that count.
  // Judged by the counts at the time it was entered, so approving it later changes nothing
  const backdated =
    payment.received &&
    counts.some((c) => c.countedAt < payment.createdAt && hadCashOf(c, payment.paymentDate));
  // A down payment still owed on an imported contract: nobody received it yet
  const stillOwed = !payment.verified && payment.recordedBy === null;
  // Listed at the last count and not ticked there: still not paid, until it is approved
  const leftWaiting =
    !payment.verified && payment.createdAt <= last.countedAt && payment.paymentDate <= last.businessDate;
  return { backdated, included: !backdated && !stillOwed && !leftWaiting };
}
