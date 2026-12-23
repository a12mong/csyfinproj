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
