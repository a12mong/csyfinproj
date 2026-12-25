import { bahtText } from "../../lib/baht-text.js";
import { formatThaiDate } from "../../lib/dates.js";
import { esc } from "../../lib/html.js";
import { baht, printPage } from "../../lib/print-page.js";
import type { Shop } from "../../lib/shop.js";
import { satang } from "../finance/money.js";
import { figuresOf } from "./figures.js";
import type { FullBill } from "./wholesale.service.js";

/** Delivery note and bill in one: what was handed over, what it costs and when it is due. */
export function printBill(bill: FullBill, shop: Shop): string {
  const cancelled = bill.status === "cancelled";
  // A bill cancelled as a whole still shows what was on it
  const sales = cancelled ? bill.sales : bill.sales.filter((s) => s.status !== "cancelled");
  const { total, approved, pending } = figuresOf({ sales, payments: bill.payments.filter((p) => !p.rejectedAt) });
  const paid = (satang(approved) + satang(pending)) / 100;
  const { customer } = bill;

  const rows = sales.map(({ motorcycle: m, totalPrice, discountAmount }, i) => `
        <tr>
          <td class="n">${i + 1}</td>
          <td>${esc(`${m.brand} ${m.model} สี${m.color}`)}<div class="small">${esc(`ตัวถัง ${m.chassisNumber} · เครื่อง ${m.engineNumber ?? "-"}`)}</div></td>
          <td class="amount">${baht((satang(totalPrice) - satang(discountAmount)) / 100)}</td>
        </tr>`);
  const body = `
    <div class="payer">
      <div>ผู้ซื้อ <strong>${esc(customer.name)}</strong><div class="small">${esc(customer.address)}</div></div>
      <div class="right"><div class="small">โทร. ${esc(customer.phone)}</div>
        <div>เครดิต ${bill.creditDays} วัน · ครบกำหนด <strong>${formatThaiDate(bill.dueDate)}</strong></div></div>
    </div>
    <table>
      <thead><tr><th class="n">ที่</th><th>รายการ</th><th class="amount">ราคารวม VAT (บาท)</th></tr></thead>
      <tbody>${rows.join("")}
        <tr class="total">
          <td colspan="2">รวม ${sales.length} คัน (${bahtText(total)})</td>
          <td class="amount">${baht(total)}</td>
        </tr>
      </tbody>
    </table>
    ${paid > 0 && !cancelled ? `<div class="foot"><span>รับชำระแล้ว ${baht(paid)}</span><strong>คงค้าง ${baht((satang(total) - satang(paid)) / 100)}</strong></div>` : ""}`;

  return printPage(
    shop,
    {
      title: "ใบส่งของ / บิลขายส่ง",
      facts: [`เลขที่ ${bill.billNumber}`, `วันที่ ${formatThaiDate(bill.billDate)}`],
      body,
      signatures: ["ผู้รับรถ", `ผู้ส่งรถ (${bill.soldBy.name})`],
      stamp: cancelled ? "ยกเลิก" : undefined,
    },
    sales.length
  );
}
