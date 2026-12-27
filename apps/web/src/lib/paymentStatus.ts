export type PaymentState = "approved" | "rejected" | "pending";

export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = {
  approved: "อนุมัติแล้ว",
  rejected: "ปฏิเสธแล้ว",
  pending: "รออนุมัติ",
};

/** Where a payment stands. `verified: false` alone covers both waiting and rejected ones. */
export function paymentState(p: {
  verified?: boolean | null;
  rejectedAt?: string | Date | null;
  rejected_at?: string | Date | null;
}): PaymentState {
  if (p.rejectedAt || p.rejected_at) return "rejected";
  return p.verified ? "approved" : "pending";
}

/** An installment is marked paid when the money is recorded; it counts once that is approved. */
export const isPaidUnapproved = (inst: { status: string; payments?: Array<Parameters<typeof paymentState>[0] & { isLateFee?: boolean }> }) =>
  inst.status === "paid" && (inst.payments ?? []).some((p) => !p.isLateFee && paymentState(p) === "pending");
