import { maskIdCard } from "../../lib/audit.js";
import { bahtText } from "../../lib/baht-text.js";
import { formatThaiDate, formatThaiDateTime } from "../../lib/dates.js";
import { esc } from "../../lib/html.js";
import { baht, printPage } from "../../lib/print-page.js";
import { effectivePurpose } from "../../lib/sale-receivables.js";
import type { Shop } from "../../lib/shop.js";
import { satang } from "../finance/money.js";

const CHANNELS: Record<string, string> = {
  cash: "เงินสด",
  bank_transfer: "โอนธนาคาร",
  line: "โอนเงิน (ส่งสลิปทาง LINE)",
  deposit: "หักจากเงินมัดจำที่รับไว้",
};

/** What was paid for. Plain text: escape it where it is printed. */
function describe(invoice: any, bikeName: string): string {
  const { sale, payment } = invoice;
  const company =
    sale?.financeCompanyName || sale?.financialInstitution?.name || invoice.customer?.name || "สถาบันการเงิน";

  /** The buyer handed over all of the price at once */
  const inFull =
    sale?.paymentMethod === "cash" &&
    payment?.paymentChannel === "cash" &&
    satang(payment.amount) === satang(sale.totalPrice) - satang(sale.discountAmount);
  switch (invoice.type) {
    case "motorcycle":
      return payment && effectivePurpose(payment, sale) === "finance_payout"
        ? `ยอดจัดไฟแนนซ์จาก ${company} ค่ารถจักรยานยนต์ ${bikeName}`
        : `ชำระค่าซื้อรถจักรยานยนต์ ${bikeName}${inFull ? " (เงินสดเต็มจำนวน)" : ""}`;
    case "down_payment":
      return `ชำระเงินดาวน์รถจักรยานยนต์ ${bikeName}`;
    case "installment": {
      const number = payment?.installment?.installmentNumber;
      const contract = payment?.contract?.contractNumber;
      return `ชำระค่างวด${number ? `ที่ ${number}` : ""}${contract ? ` สัญญาเลขที่ ${contract}` : ""}`;
    }
    case "commission":
      return `ค่าแนะนำการขาย/ค่าคอมมิชชั่น (Commission) - ${company}`;
    case "addon":
      return `สินค้า/บริการเสริม: ${payment?.addon?.name ?? "อุปกรณ์ตกแต่ง"}`;
    default:
      return "ชำระค่าบริการ / สินค้า";
  }
}

interface Line {
  text: string;
  /** Small, below it */
  details: string[];
  amount: number;
}

const bikeName = (bike: any) => [bike.brand, bike.model].filter(Boolean).join(" ");
const bikeNumbers = (bike: any) => `เลขตัวถัง ${bike.chassisNumber} · เลขเครื่องยนต์ ${bike.engineNumber ?? "-"}`;

/** The one thing that was paid for */
function paidLine(invoice: any, receiptNumber?: string): Line {
  const { payment, sale } = invoice;
  // A contract can cover several motorcycles; everything else is about the sale's own
  const bikes: any[] = (payment?.contract?.contractSales ?? []).flatMap((cs: any) => cs.sale?.motorcycle ?? []);
  if (bikes.length === 0 && sale?.motorcycle) bikes.push(sale.motorcycle);
  return {
    text: describe(invoice, bikes.map(bikeName).join(", ")).trim(),
    details: [
      ...bikes.map((bike) => `${bikeName(bike)} · ${bikeNumbers(bike)}`),
      ...(payment
        ? [`ชำระวันที่ ${formatThaiDate(payment.paymentDate)} · ช่องทาง: ${CHANNELS[payment.paymentChannel] ?? payment.paymentChannel}`]
        : []),
      ...(receiptNumber ? [`รับเงินแล้วตามใบเสร็จรับเงินเลขที่ ${receiptNumber}`] : []),
    ],
    amount: Number(invoice.totalAmount),
  };
}

/** Every motorcycle on the wholesale bill, at its price */
const bikeLines = (bill: any): Line[] =>
  bill.sales.map(({ motorcycle, totalPrice, discountAmount }: any) => ({
    text: `${bikeName(motorcycle)} สี${motorcycle.color}`,
    details: [bikeNumbers(motorcycle)],
    amount: (satang(totalPrice) - satang(discountAmount)) / 100,
  }));

export function generateInvoiceHtml(
  invoice: any,
  options: { maskId: boolean; shop: Shop; /** Of the receipt written for the same money */ receiptNumber?: string }
): string {
  const { shop, receiptNumber } = options;
  const { customer, sale, payment, wholesaleBill: bill } = invoice;
  // Money gets one receipt. Where the shop wrote one, where the money came in
  // earlier as a deposit, or the goods went out on credit, this is a tax invoice only
  const isReceipt = !receiptNumber && invoice.type !== "wholesale" && payment?.paymentChannel !== "deposit";

  // Finance companies added while selling carry a made-up number starting FI-
  const idCard = (value: string | null | undefined) =>
    !value || value.startsWith("FI-") ? "—" : esc(options.maskId ? maskIdCard(value) : value);
  const party = (role: string, person: any) => `
    <div class="party">
      <div>${role} <strong>${esc(person.name)}</strong><div class="small">ที่อยู่ ${esc(person.address || "—")}</div></div>
      <div class="small right">เลขประจำตัวผู้เสียภาษี / บัตรประชาชน ${idCard(person.idCardNumber)}<br>โทร. ${esc(person.phone)}</div>
    </div>`;
  const buyer = sale?.buyerCustomer;

  const lines = bill ? bikeLines(bill) : [paidLine(invoice, receiptNumber)];
  const total = Number(invoice.totalAmount);
  const rows = lines.map(
    (line, i) => `
        <tr>
          <td class="n">${i + 1}</td>
          <td>${esc(line.text)} ${line.details.map((d) => `<div class="small">${esc(d)}</div>`).join("")}</td>
          <td class="amount">${baht(line.amount)}</td>
        </tr>`
  );
  const body = `${party("ลูกค้า", customer)}${
    buyer && buyer.id !== customer.id ? party("ผู้เช่าซื้อ / ผู้ใช้รถ", buyer) : ""
  }
    <table class="list">
      <thead><tr><th class="n">ที่</th><th>รายการ</th><th class="amount">ราคารวม VAT (บาท)</th></tr></thead>
      <tbody>${rows.join("")}${
        bill
          ? `
        <tr class="total">
          <td colspan="2">รวม ${bill.sales.length} คัน ตามบิลขายส่งเลขที่ ${esc(bill.billNumber)}</td>
          <td class="amount">${baht(total)}</td>
        </tr>`
          : ""
      }
      </tbody>
    </table>
    <div class="sums">
      <div>(${bahtText(total)})</div>
      <table>
        <tr><td>มูลค่าก่อนภาษี</td><td>${baht(Number(invoice.amount))}</td></tr>
        <tr><td>ภาษีมูลค่าเพิ่ม 7%</td><td>${baht(Number(invoice.vatAmount))}</td></tr>
        <tr><td>ยอดรวมทั้งสิ้น</td><td>${baht(total)}</td></tr>
      </table>
    </div>`;

  const contract = payment?.contract ?? payment?.installment?.contract;
  return printPage(shop, {
    title: isReceipt ? "ใบกำกับภาษี / ใบเสร็จรับเงิน" : "ใบกำกับภาษี",
    subtitle: isReceipt ? "TAX INVOICE / RECEIPT" : "TAX INVOICE",
    facts: [`เลขที่ ${invoice.invoiceNumber}`, `วันที่ ${formatThaiDateTime(invoice.issuedAt)}`],
    notices: [
      ...(sale?.status === "cancelled" ? ["รายการขายนี้ถูกยกเลิกแล้ว"] : []),
      ...(contract?.status === "cancelled" ? ["สัญญาของใบกำกับนี้ถูกยกเลิกแล้ว"] : []),
      ...(bill?.status === "cancelled" ? ["บิลขายส่งนี้ถูกยกเลิกแล้ว"] : []),
    ],
    body,
    signatures: [
      [bill ? "ผู้รับสินค้า" : "ผู้จ่ายเงิน", customer.name],
      [bill ? "ผู้ขาย" : "ผู้รับเงิน", `ผู้มีอำนาจลงนาม ${shop.short_name}`],
    ],
    separable: Boolean(bill),
  });
}
