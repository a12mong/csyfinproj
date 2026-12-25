import { useState } from "react";
import { apiFetch } from "@/lib/api";
import { formatPrice, sumMoney } from "@/lib/format";
import type { PaymentState } from "@/lib/paymentStatus";
import { printUrl, type ReceiptRef } from "@/lib/sales";
import { alertError, confirm, toastSuccess } from "@/lib/swal";

const LINK = "text-xs font-semibold text-primary-600 hover:underline";

export function ReceiptLink({ receipt, className = LINK }: { receipt: ReceiptRef; className?: string }) {
  return (
    <a href={printUrl.receipt(receipt.id)} target="_blank" rel="noopener noreferrer" className={className}>
      ใบเสร็จ {receipt.receipt_number}
    </a>
  );
}

/** A payment as far as receipts care */
export interface Receiptable {
  id: string;
  /** YYYY-MM-DD */
  date: string;
  /** Tells payers of the same bill apart, e.g. the finance company from the buyer */
  payer?: string;
  amount: number;
  channel: string | null;
  state: PaymentState;
  receipt: ReceiptRef | null;
  /** Approved with a tax invoice. Without a receipt that paper is titled as both */
  invoiced?: boolean;
}

/** What goes on one receipt with this payment: everything the same payer handed over that day. */
export function onOneReceipt(payment: Receiptable, all: Receiptable[]): Receiptable[] {
  const isOpen = (p: Receiptable) => !p.receipt && p.state !== "rejected" && p.amount > 0;
  // What a deposit pays was received before: it never makes a receipt by itself
  if (!isOpen(payment) || payment.channel === "deposit") return [];
  return all.filter((p) => isOpen(p) && p.date === payment.date && p.payer === payment.payer);
}

/** The receipt of a payment, or the button that writes one. */
export function ReceiptAction({ payment, all = [payment], onIssued }: { payment: Receiptable; all?: Receiptable[]; onIssued: () => void }) {
  const [issuing, setIssuing] = useState(false);
  if (payment.receipt) return <ReceiptLink receipt={payment.receipt} />;
  const together = onOneReceipt(payment, all);
  if (together.length === 0) return null;

  async function issue() {
    if (issuing) return;
    const money = sumMoney(together.filter((p) => p.channel !== "deposit"), (p) => p.amount);
    const ok = await confirm({
      title: `ออกใบเสร็จ ${formatPrice(money)}?`,
      text:
        [
          together.length > 1 && `รวม ${together.length} รายการที่รับวันเดียวกันไว้ในใบเดียว`,
          together.some((p) => p.invoiced) &&
            "เงินนี้มีใบกำกับภาษี/ใบเสร็จรับเงินแล้ว ถ้าให้ลูกค้าไปแล้วไม่ต้องออกใบเสร็จอีก",
        ]
          .filter(Boolean)
          .join(" · ") || undefined,
      confirmText: "ออกใบเสร็จ",
    });
    if (!ok) return;
    setIssuing(true);
    try {
      const { data } = await apiFetch<{ data: ReceiptRef }>("/receipts", {
        method: "POST",
        body: JSON.stringify({ payment_ids: together.map((p) => p.id) }),
      });
      toastSuccess(`ออกใบเสร็จ ${data.receipt_number} แล้ว กดที่เลขเพื่อพิมพ์`);
      onIssued();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ออกใบเสร็จไม่สำเร็จ");
    } finally {
      setIssuing(false);
    }
  }

  return (
    <button type="button" onClick={issue} disabled={issuing} className={`${LINK} disabled:opacity-50`}>
      {issuing ? "กำลังออก…" : "ออกใบเสร็จ"}
    </button>
  );
}
