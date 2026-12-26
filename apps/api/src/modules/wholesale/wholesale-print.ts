import { bahtText } from "../../lib/baht-text.js";
import { BIKE_LABELS, bikeCells } from "../../lib/bike.js";
import type { DateWriter } from "../../lib/dates.js";
import { baht, printPage, type Cell, type Column, type PaperParts } from "../../lib/print-page.js";
import type { Shop } from "../../lib/shop.js";
import { satang } from "../finance/money.js";
import { figuresOf } from "./figures.js";
import type { FullBill } from "./wholesale.service.js";

/** The motorcycles of a bill, one line each, on the bill and on its tax invoice */
export const BIKE_COLUMNS: Column[] = [
  { label: "ที่", width: 10, align: "center" },
  { label: BIKE_LABELS[0], width: 55 },
  { label: BIKE_LABELS[1], width: 24 },
  { label: BIKE_LABELS[2], width: 37, code: true },
  { label: BIKE_LABELS[3], width: 32, code: true },
  { label: "ราคารวม VAT (บาท)", width: 32, align: "right" },
];

export const bikeRows = (sales: Array<Pick<FullBill["sales"][number], "motorcycle" | "totalPrice" | "discountAmount">>): Cell[][] =>
  sales.map(({ motorcycle: m, totalPrice, discountAmount }, i) => [
    String(i + 1),
    ...bikeCells(m),
    baht((satang(totalPrice) - satang(discountAmount)) / 100),
  ]);

/** Delivery note and bill in one: what was handed over, what it costs and when it is due. */
export function printBill(bill: FullBill, shop: Shop, dates: DateWriter, copies: PaperParts["copies"] = "together"): string {
  const cancelled = bill.status === "cancelled";
  // A bill cancelled as a whole still shows what was on it
  const sales = cancelled ? bill.sales : bill.sales.filter((s) => s.status !== "cancelled");
  const { total, approved, pending } = figuresOf({ sales, payments: bill.payments.filter((p) => !p.rejectedAt) });
  const paid = (satang(approved) + satang(pending)) / 100;
  const { customer } = bill;

  return printPage(shop, {
    title: "ใบส่งของ / บิลขายส่ง",
    facts: [`เลขที่ ${bill.billNumber}`, `วันที่ ${dates.date(bill.billDate)}`],
    party: {
      role: "ผู้ซื้อ",
      name: customer.name,
      address: customer.address ?? "",
      facts: [`โทร. ${customer.phone}`, `เครดิต ${bill.creditDays} วัน`, `ครบกำหนด ${dates.date(bill.dueDate)}`],
    },
    columns: BIKE_COLUMNS,
    rows: bikeRows(sales),
    notes: [
      `(${bahtText(total)})`,
      `รวม ${sales.length} คัน`,
      ...(paid > 0 && !cancelled ? [`รับชำระแล้ว ${baht(paid)} · คงค้าง ${baht((satang(total) - satang(paid)) / 100)}`] : []),
    ],
    sums: [["รวมทั้งสิ้น", total]],
    signatures: [["ผู้รับรถ"], ["ผู้ส่งรถ", bill.soldBy.name]],
    stamp: cancelled ? { text: ["ยกเลิก"] } : undefined,
    copies,
  });
}
