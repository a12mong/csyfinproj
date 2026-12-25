import { TH, formatDate, formatPrice, formatTime, sumMoney, todayLocalISO } from "@/lib/format";
import { paymentState } from "@/lib/paymentStatus";
import { buyerOf } from "./SalePicker";
import type { Receiptable } from "@/components/ReceiptAction";
import { isExpected, itemLabel, splitNotes } from "./helpers";
import type { BillPayment, BillSale, PaymentBill } from "./types";

export const totalOf = (payments: BillPayment[]) => sumMoney(payments, (p) => p.amount);

/** The customer behind a bill, also when a finance company pays part of it. */
export const customerOf = (bill: PaymentBill): string =>
  (bill.sale ? buyerOf(bill.sale) : (bill.contract ?? bill.wholesale ?? bill.deposit)?.customer)?.name ?? "—";

/** Why nothing on this bill can be approved any more. */
export function cancelledText(bill: PaymentBill): string | null {
  if (bill.contract?.status === "cancelled") return "สัญญาถูกยกเลิกแล้ว";
  if (bill.wholesale?.status === "cancelled") return "บิลถูกยกเลิกแล้ว";
  return bill.sale?.status === "cancelled" ? "การขายถูกยกเลิกแล้ว" : null;
}

/** When the motorcycle was sold: "วันนี้ 14:32 น." for the customer who has just been in. */
export function soldAt({ saleDate, createdAt }: Pick<BillSale, "saleDate" | "createdAt">): string {
  const day = todayLocalISO(new Date(createdAt));
  // A sale typed in or imported later has no time of its own
  if (day !== saleDate.slice(0, 10)) return formatDate(saleDate);
  return `${day === todayLocalISO() ? "วันนี้" : formatDate(createdAt)} ${formatTime(createdAt)} น.`;
}

/** Payments of one bill that are checked against the same money, so they are decided together. */
export interface BillSection {
  key: string;
  title: string;
  /** Someone else than the customer pays: say so also when the bill has no other section */
  isFinance: boolean;
  payments: BillPayment[];
}

/**
 * A sale's bill: what the buyer pays at the counter, apart from what the finance
 * company transferred and what it still has to transfer. Everything that is paid bit by bit over time:
 * one section for each slip.
 */
export function sectionsOf(bill: PaymentBill): BillSection[] {
  const sections = new Map<string, BillSection>();
  for (const p of bill.payments) {
    const isFinance =
      bill.sale?.paymentMethod === "finance_company" && (p.purpose === "finance_payout" || p.purpose === "commission");
    const isInstallment = p.purpose === "installment" || p.purpose === "late_fee";
    const bySlip = isInstallment || bill.kind === "wholesale" || bill.kind === "deposit";
    // Not here yet: never approved in one go with what has arrived
    const isWaiting = isFinance && isExpected(p);
    const key = isWaiting ? "finance-expected" : isFinance ? "finance" : bySlip ? `slip:${p.batchId ?? p.id}` : "buyer";
    const section = sections.get(key);
    if (section) {
      section.payments.push(p);
      continue;
    }
    const title = isFinance
      ? [isWaiting ? "รอไฟแนนซ์โอน" : "ไฟแนนซ์จ่าย", bill.sale?.financeCompanyName].filter(Boolean).join(" · ")
      : bySlip
        ? `รับวันที่ ${formatDate(p.paymentDate)}`
        : "ลูกค้าจ่าย";
    sections.set(key, { key, title, isFinance, payments: [p] });
  }
  return [...sections.values()];
}

/** Payments of a bill as receipts see them. What a finance company has not sent yet is no money received. */
export const receiptablesOf = (payments: BillPayment[]): Receiptable[] =>
  payments
    .filter((p) => !isExpected(p))
    .map((p) => ({
      id: p.id,
      date: p.paymentDate.slice(0, 10),
      payer: p.purpose === "finance_payout" || p.purpose === "commission" ? "finance" : "buyer",
      amount: Number(p.amount),
      channel: p.paymentChannel,
      state: paymentState(p),
      receipt: p.receipt,
      invoiced: p.taxInvoices.length > 0,
    }));

export interface PaymentDetails {
  /** Day, channel and people */
  line: string;
  rejection: string | null;
  note: string;
}

export function detailsOf(p: BillPayment, bill: PaymentBill): PaymentDetails {
  const { note, reason } = splitNotes(p.notes);
  const state = paymentState(p);
  return {
    line: [
      ...(isExpected(p)
        ? ["รอไฟแนนซ์โอน ยังไม่ได้บันทึกวันที่เงินเข้า"]
        : [
            `ชำระ ${formatDate(p.paymentDate)}`,
            (TH.paymentChannel[p.paymentChannel] ?? p.paymentChannel) +
              (p.paymentChannel === "deposit" && p.deposit ? ` ${p.deposit.depositNumber}` : ""),
          ]),
      p.recordedBy && `บันทึกโดย ${p.recordedBy.name}`,
      state === "approved" && p.verifiedBy && `อนุมัติโดย ${p.verifiedBy.name}`,
    ]
      .filter(Boolean)
      .join(" · "),
    rejection:
      state === "rejected"
        ? `ปฏิเสธ${p.rejectedBy ? `โดย ${p.rejectedBy.name}` : ""}: ${
            reason || (bill.sale?.status === "cancelled" ? "ยกเลิกรายการขาย" : "ไม่ได้ระบุเหตุผล")
          }`
        : null,
    note,
  };
}

const MAX_LISTED = 6;

/** "เงินดาวน์ ฿5,000, หมวกกันน็อก ฿350": the items a question is about. */
export function listItems(payments: BillPayment[]): string {
  const items = payments.slice(0, MAX_LISTED).map((p) => `${itemLabel(p)} ${formatPrice(p.amount)}`);
  if (payments.length > MAX_LISTED) items.push(`และอีก ${payments.length - MAX_LISTED} รายการ`);
  return items.join(", ");
}
