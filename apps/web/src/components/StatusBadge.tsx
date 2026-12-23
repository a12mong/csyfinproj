import type { Motorcycle } from "@csyfinproj/shared";
import { PAYMENT_STATE_LABELS, type PaymentState } from "@/lib/paymentStatus";

/** A motorcycle's status, or a payment's: <StatusBadge status={paymentState(p)} /> */
type BadgeStatus = Motorcycle["status"] | PaymentState;

const statusConfig: Record<BadgeStatus, { label: string; className: string }> = {
  in_stock: {
    label: "พร้อมขาย",
    className: "bg-green-100 text-green-700",
  },
  reserved: {
    label: "จองแล้ว",
    className: "bg-yellow-100 text-yellow-700",
  },
  sold: {
    label: "ขายแล้ว",
    className: "bg-red-100 text-red-700",
  },
  approved: {
    label: PAYMENT_STATE_LABELS.approved,
    className: "bg-green-100 text-green-700",
  },
  pending: {
    label: PAYMENT_STATE_LABELS.pending,
    className: "bg-yellow-100 text-yellow-700",
  },
  rejected: {
    label: PAYMENT_STATE_LABELS.rejected,
    className: "bg-red-100 text-red-700",
  },
};

export default function StatusBadge({ status }: { status: BadgeStatus }) {
  const config = statusConfig[status] ?? {
    label: status,
    className: "bg-gray-100 text-gray-700",
  };
  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${config.className}`}
    >
      {config.label}
    </span>
  );
}
