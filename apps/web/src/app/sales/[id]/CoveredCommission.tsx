import Link from "next/link";
import { formatMonth } from "@/lib/format";
import type { SaleDetail } from "./types";

/** Instead of an amount: the sum for a month that this sale's commission is part of */
export function CoveredCommission({ fee }: { fee: NonNullable<SaleDetail["promotionFee"]> }) {
  return (
    <>
      รวมในยอดรายเดือน {formatMonth(fee.month.slice(0, 7))}{" "}
      <Link href={`/sales?tab=promotion&fee=${fee.id}`} className="whitespace-nowrap font-medium text-primary-600 hover:underline">
        {fee.feeNumber}
      </Link>
      {fee.taxInvoice && ` · ใบกำกับ ${fee.taxInvoice.invoiceNumber}`}
    </>
  );
}
