import { bahtText } from "../../lib/baht-text.js";
import { formatThaiDate } from "../../lib/dates.js";
import { esc } from "../../lib/html.js";
import { baht, printPage } from "../../lib/print-page.js";
import type { Shop } from "../../lib/shop.js";
import { sumOf } from "../finance/money.js";
import { linesOf, remainderOf, type FullReceipt } from "./receipts.service.js";

/** "—" stands for "not known" on finance companies added while selling */
const known = (value: string | null | undefined) => (value && value !== "—" && value !== "-" ? value : "");

export function printReceipt(receipt: FullReceipt, shop: Shop): string {
  const lines = linesOf(receipt);
  const total = Number(receipt.totalAmount);
  const money = receipt.items.filter((i) => i.payment.paymentChannel !== "deposit");
  const cash = sumOf(money.filter((i) => i.payment.paymentChannel === "cash"), (i) => i.amount);
  const transfer = sumOf(money.filter((i) => i.payment.paymentChannel !== "cash"), (i) => i.amount);
  const remainder = remainderOf(receipt);
  const { customer } = receipt;

  // Lines that take money off get no number of their own
  let number = 0;
  const rows = lines.map(
    (line) => `
        <tr>
          <td class="n">${line.amount < 0 ? "" : ++number}</td>
          <td>${esc(line.text)}${line.details.map((d) => `<div class="small">${esc(d)}</div>`).join("")}</td>
          <td class="amount">${baht(line.amount)}</td>
        </tr>`
  );
  const body = `
    <div class="payer">
      <div>ได้รับเงินจาก <strong>${esc(customer.name)}</strong>${known(customer.address) ? `<div class="small">${esc(customer.address)}</div>` : ""}</div>
      ${known(customer.phone) ? `<div class="small right">โทร. ${esc(customer.phone)}</div>` : ""}
    </div>
    <table>
      <thead><tr><th class="n">ที่</th><th>รายการ</th><th class="amount">จำนวนเงิน (บาท)</th></tr></thead>
      <tbody>${rows.join("")}
        <tr class="total">
          <td colspan="2">รับเงินครั้งนี้ (${bahtText(total)})</td>
          <td class="amount">${baht(total)}</td>
        </tr>
      </tbody>
    </table>
    <div class="foot">
      <span>รับเป็น ${[cash > 0 && `เงินสด ${baht(cash)}`, transfer > 0 && `เงินโอน ${baht(transfer)}`].filter(Boolean).join(" และ ")}</span>
      ${remainder ? `<span>${esc(remainder.label)} ${baht(remainder.amount)}</span>` : ""}
    </div>
    ${receipt.voidedAt ? `<div class="foot" style="color:#dc2626">ยกเลิกเมื่อ ${formatThaiDate(receipt.voidedAt)}: ${esc(receipt.voidReason)}</div>` : ""}`;

  return printPage(
    shop,
    {
      title: "ใบเสร็จรับเงิน",
      facts: [`เลขที่ ${receipt.receiptNumber}`, `วันที่ ${formatThaiDate(receipt.receivedOn)}`],
      body,
      signatures: ["ผู้จ่ายเงิน", `ผู้รับเงิน (${receipt.issuedBy.name})`],
      stamp: receipt.voidedAt ? "ยกเลิก" : undefined,
    },
    lines.length + lines.filter((l) => l.details.length > 1).length
  );
}
