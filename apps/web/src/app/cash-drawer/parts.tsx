import { formatDate, formatPrice } from "@/lib/format";
import type { CashPayment, CountStatus, EntryStatus, Statement, StatementLine } from "./types";
import { Badge, type Tone } from "@/components/ui";

// ─── Badges and figures ───────────────────────────────────────────────────────

const STATUSES = {
  pending: ["รออนุมัติ", "amber"],
  submitted: ["รออนุมัติ", "amber"],
  approved: ["อนุมัติแล้ว", "green"],
  rejected: ["ปฏิเสธ", "red"],
  returned: ["ตีกลับ", "red"],
} as const satisfies Record<EntryStatus | CountStatus, readonly [string, Tone]>;

export function StatusBadge({ status }: { status: EntryStatus | CountStatus }) {
  const [label, tone] = STATUSES[status];
  return <Badge tone={tone}>{label}</Badge>;
}

/** Cash found compared with cash expected, in words: a bare minus sign is easy to misread. */
export function Difference({ value, className = "" }: { value: number; className?: string }) {
  if (value === 0) return <span className={`text-green-700 ${className}`}>ตรง</span>;
  return (
    <span className={`${value < 0 ? "text-red-600" : "text-amber-700"} ${className}`}>
      {value < 0 ? "ขาด" : "เกิน"} {formatPrice(Math.abs(value))}
    </span>
  );
}

// ─── The day's sheet ──────────────────────────────────────────────────────────

function Line({ label, amount, sign, note }: { label: string; amount: number; sign?: "+" | "−"; note?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-1 text-sm">
      <span className="text-gray-600">
        {label}
        {note && <span className="ml-1.5 text-xs text-amber-700">{note}</span>}
      </span>
      <span className="whitespace-nowrap tabular-nums text-gray-900">
        {sign && `${sign} `}
        {formatPrice(amount)}
      </span>
    </div>
  );
}

const pendingNote = (l: StatementLine) => (l.pending > 0 ? `รออนุมัติ ${formatPrice(l.pending)}` : undefined);

/** Opening, money in, money out and what should be left, in the order of the shop's daily sheet. */
export function StatementTable({ statement }: { statement: Statement }) {
  const { opening, money_in, money_out, expected, parts_transfer } = statement;
  return (
    <div>
      <Line label="ยอดยกมา" amount={opening} />
      {money_in.map((l) => (
        <Line key={l.key} label={l.label} amount={l.amount} sign="+" note={pendingNote(l)} />
      ))}
      {money_out.map((l) => (
        <Line key={l.key} label={l.label} amount={l.amount} sign="−" note={pendingNote(l)} />
      ))}
      <div className="mt-2 flex items-baseline justify-between gap-4 border-t border-gray-200 pt-2">
        <span className="text-sm font-semibold text-gray-900">ควรมีในเก๊ะ</span>
        <span className={`text-lg font-bold tabular-nums ${expected < 0 ? "text-red-600" : "text-gray-900"}`}>
          {formatPrice(expected)}
        </span>
      </div>
      {parts_transfer > 0 && (
        <p className="mt-1 text-xs text-gray-500">ยอดอะไหล่ที่ลูกค้าโอน {formatPrice(parts_transfer)} ไม่ได้อยู่ในเก๊ะ</p>
      )}
    </div>
  );
}

// ─── Customers' payments ──────────────────────────────────────────────────────

export function paymentLabel(p: CashPayment): string {
  const nth = p.installment_number ? `งวดที่ ${p.installment_number}` : "";
  switch (p.purpose) {
    case "installment":
      return nth || "ค่างวด";
    case "late_fee":
      return `ค่าปรับ${nth}`;
    case "down_payment":
      return "เงินดาวน์";
    case "motorcycle":
      return "ขายสด";
    case "addon":
      return p.item ?? "สินค้า/บริการเสริม";
    case "finance_payout":
      return "ยอดจัดไฟแนนซ์";
    case "wholesale":
      return "รับชำระขายส่ง";
    case "booking_deposit":
      return "มัดจำจองรถ";
    case "transfer_fee":
      return "ฝากค่าโอนเล่ม";
    default:
      return "ค่าคอมมิชชัน";
  }
}

export const paymentDetail = (p: CashPayment) =>
  [p.customer_name, p.document, formatDate(p.payment_date), p.recorded_by && `บันทึกโดย ${p.recorded_by.name}`]
    .filter(Boolean)
    .join(" · ");

export const errorText = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/** Money typed in a form. Null when it is not an amount with at most 2 decimals. */
export function parseMoney(value: string): number | null {
  const typed = value.trim();
  if (typed === "") return 0;
  return /^\d{1,7}(\.\d{0,2})?$/.test(typed) ? Number(typed) : null;
}
