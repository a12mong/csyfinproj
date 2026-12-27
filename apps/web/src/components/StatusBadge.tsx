import type { Motorcycle } from "@csyfinproj/shared";
import { PAYMENT_STATE_LABELS, type PaymentState } from "@/lib/paymentStatus";
import { Badge, type Tone } from "@/components/ui";

/** A motorcycle's status, or a payment's: <StatusBadge status={paymentState(p)} /> */
type BadgeStatus = Motorcycle["status"] | PaymentState;

const statusConfig: Record<BadgeStatus, { label: string; tone: Tone }> = {
  in_stock: {
    label: "พร้อมขาย",
    tone: "green",
  },
  reserved: {
    label: "จองแล้ว",
    tone: "amber",
  },
  sold: {
    label: "ขายแล้ว",
    tone: "red",
  },
  approved: {
    label: PAYMENT_STATE_LABELS.approved,
    tone: "green",
  },
  pending: {
    label: PAYMENT_STATE_LABELS.pending,
    tone: "amber",
  },
  rejected: {
    label: PAYMENT_STATE_LABELS.rejected,
    tone: "red",
  },
};

export default function StatusBadge({ status }: { status: BadgeStatus }) {
  const config: { label: string; tone: Tone } = statusConfig[status] ?? {
    label: status,
    tone: "gray",
  };
  return (
    <Badge tone={config.tone}>{config.label}</Badge>
  );
}
