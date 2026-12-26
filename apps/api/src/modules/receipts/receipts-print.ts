import { bahtText } from "../../lib/baht-text.js";
import type { DateWriter } from "../../lib/dates.js";
import { baht, printPage } from "../../lib/print-page.js";
import type { Shop } from "../../lib/shop.js";
import { sumOf } from "../finance/money.js";
import { linesOf, remainderOf, type FullReceipt } from "./receipts.service.js";

/** "—" stands for "not known" on finance companies added while selling */
const known = (value: string | null | undefined) => (value && value !== "—" && value !== "-" ? value : "");

export function printReceipt(receipt: FullReceipt, shop: Shop, dates: DateWriter): string {
  const total = Number(receipt.totalAmount);
  const money = receipt.items.filter((i) => i.payment.paymentChannel !== "deposit");
  const cash = sumOf(money.filter((i) => i.payment.paymentChannel === "cash"), (i) => i.amount);
  const transfer = sumOf(money.filter((i) => i.payment.paymentChannel !== "cash"), (i) => i.amount);
  const remainder = remainderOf(receipt);
  const { customer } = receipt;

  // Lines that take money off get no number of their own
  let number = 0;
  return printPage(shop, {
    title: "ใบเสร็จรับเงิน",
    facts: [`เลขที่ ${receipt.receiptNumber}`, `วันที่ ${dates.date(receipt.receivedOn)}`],
    party: {
      role: "ได้รับเงินจาก",
      name: customer.name,
      address: known(customer.address),
      facts: known(customer.phone) ? [`โทร. ${customer.phone}`] : [],
    },
    columns: [
      { label: "ที่", width: 10, align: "center" },
      { label: "รายการ", width: 148 },
      { label: "จำนวนเงิน (บาท)", width: 32, align: "right" },
    ],
    rows: linesOf(receipt).map(({ text, details, amount }) => [
      amount < 0 ? "" : String(++number),
      { text, details },
      baht(amount),
    ]),
    notes: [
      `(${bahtText(total)})`,
      `รับเป็น ${[cash > 0 && `เงินสด ${baht(cash)}`, transfer > 0 && `เงินโอน ${baht(transfer)}`].filter(Boolean).join(" และ ")}`,
      ...(remainder ? [`${remainder.label} ${baht(remainder.amount)}`] : []),
    ],
    sums: [["รับเงินครั้งนี้", total]],
    signatures: [["ผู้จ่ายเงิน"], ["ผู้รับเงิน", receipt.issuedBy.name]],
    stamp: receipt.voidedAt
      ? { text: ["ยกเลิก"], detail: `${dates.date(receipt.voidedAt)}: ${receipt.voidReason ?? "-"}` }
      : undefined,
  });
}
