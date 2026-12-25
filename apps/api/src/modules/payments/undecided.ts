import type { Prisma } from "@prisma/client";
import type { Tx } from "../../lib/locks.js";
import { voidReceiptsOf } from "../receipts/receipts.service.js";

/**
 * Reject every payment of something that is being cancelled which nobody has
 * decided on yet, and void the receipts for them. Answers the deposits whose
 * money moved with it: the caller settles those (settleDeposits).
 */
export async function rejectUndecided(
  tx: Tx,
  where: Prisma.PaymentWhereInput,
  userId: string,
  reason: string
): Promise<string[]> {
  const undecided = { verified: false, rejectedAt: null };
  const waiting = await tx.payment.findMany({
    where: { ...where, ...undecided },
    select: { id: true, notes: true, depositId: true },
    orderBy: { id: "asc" },
  });
  const rejectedAt = new Date();
  for (const payment of waiting) {
    // Decided by someone else meanwhile: left as it is
    await tx.payment.updateMany({
      where: { id: payment.id, ...undecided },
      data: {
        rejectedAt,
        rejectedByUserId: userId,
        // Same marker as a rejection by hand: the web reads the reason from it
        notes: [payment.notes, `[Rejected] ${reason}`].filter(Boolean).join("\n"),
      },
    });
  }
  await voidReceiptsOf(tx, waiting.map((p) => p.id), reason, userId);
  return waiting.flatMap((p) => p.depositId ?? []);
}
