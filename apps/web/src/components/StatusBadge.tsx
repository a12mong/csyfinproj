import type { Motorcycle } from "@csyfinproj/shared";
import { installmentLabel, saleStatusLabel, TH, todayLocalISO } from "@/lib/format";
import { isPaidUnapproved, PAYMENT_STATE_LABELS, paymentState, type PaymentState } from "@/lib/paymentStatus";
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

/** A sale and a contract go through the same four */
const RUNNING: Record<string, Tone> = { active: "blue", completed: "green", defaulted: "red", cancelled: "gray" };

export const SaleBadge = ({ sale }: { sale: Parameters<typeof saleStatusLabel>[0] }) => (
  <Badge tone={RUNNING[sale.status]}>{saleStatusLabel(sale)}</Badge>
);

export const ContractBadge = ({ status }: { status: string }) => (
  <Badge tone={RUNNING[status]}>{TH.contractStatus[status] ?? status}</Badge>
);

type AnyInstallment = Parameters<typeof isPaidUnapproved>[0] & { dueDate: string | Date };

/** An installment as of today */
export function InstallmentBadge({ installment, cancelled = false }: { installment: AnyInstallment; /** Its contract is cancelled */ cancelled?: boolean }) {
  if (isPaidUnapproved(installment)) return <Badge tone="amber">จ่ายครบ รออนุมัติ</Badge>;
  // Nothing is due on a cancelled contract any more
  if (cancelled && installment.status !== "paid") return <Badge>ยกเลิก</Badge>;
  const day = String(installment.dueDate).slice(0, 10);
  const today = todayLocalISO();
  const tone: Tone =
    installment.status === "paid" ? "green" : day < today ? "red" : day === today ? "amber" : installment.status === "partially_paid" ? "sky" : "gray";
  return <Badge tone={tone}>{installmentLabel(installment)}</Badge>;
}

const PAYMENT_TEXT: Record<PaymentState, string> = { approved: "text-green-600", pending: "text-amber-600", rejected: "text-red-600" };

/** Whether a payment is approved, as text in a line about it */
export function PaymentStateText({ payment }: { payment: Parameters<typeof paymentState>[0] }) {
  const state = paymentState(payment);
  return <span className={`font-medium ${PAYMENT_TEXT[state]}`}>{PAYMENT_STATE_LABELS[state]}</span>;
}
