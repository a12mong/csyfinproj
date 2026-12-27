import type { Prisma } from "@prisma/client";
import type { DateRange } from "../../lib/dates.js";
import { sumOf } from "../../lib/money.js";
import { prisma } from "../../lib/prisma.js";

// What money came in. Finance and the dashboard take it from here, so the same
// label shows the same number (what is owed: see installments/figures.ts):
//
//   collected  approved payments, by payment date. Late fees are included, and so
//              is money customers leave as a deposit; paying with that deposit
//              later brings in nothing and is left out.
//   pending    recorded payments nobody has approved or rejected yet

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
