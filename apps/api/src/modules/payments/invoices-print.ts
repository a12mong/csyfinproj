import { maskIdCard } from "../../lib/audit.js";
import { bahtText } from "../../lib/baht-text.js";
import { bikeAndColor, bikeNumbers, bikeText, type BikeFields } from "../../lib/bike.js";
import { formatThaiDate, formatThaiDateTime } from "../../lib/dates.js";
import { baht, printPage, type PaperParts } from "../../lib/print-page.js";
import { effectivePurpose } from "../../lib/sale-receivables.js";
import type { Shop } from "../../lib/shop.js";
import { satang } from "../finance/money.js";
import { BIKE_COLUMNS, bikeRows } from "../wholesale/wholesale-print.js";

const CHANNELS: Record<string, string> = {
  cash: "เงินสด",
  bank_transfer: "โอนธนาคาร",
  line: "โอนเงิน (ส่งสลิปทาง LINE)",
  deposit: "หักจากเงินมัดจำที่รับไว้",
};

/** What was paid for. `bike` ends the text where the motorcycle itself was. */
function describe(invoice: any, bike: string): string {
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
        ? `ยอดจัดไฟแนนซ์จาก ${company} ค่ารถจักรยานยนต์ ${bike}`
        : `ชำระค่าซื้อรถจักรยานยนต์ ${bike}${inFull ? " (เงินสดเต็มจำนวน)" : ""}`;
    case "down_payment":
      return `ชำระเงินดาวน์รถจักรยานยนต์ ${bike}`;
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

/** Invoices whose text names the motorcycle; the numbers stand below it */
const FOR_BIKE = ["motorcycle", "down_payment"];

export function generateInvoiceHtml(
  invoice: any,
  options: {
    maskId: boolean;
    shop: Shop;
    /** Of the receipt written for the same money */
    receiptNumber?: string;
    /** On wholesale invoices only */
    copies?: PaperParts["copies"];
  }
): string {
  const { shop, receiptNumber } = options;
  const { customer, sale, payment, wholesaleBill: bill } = invoice;
  // Money gets one receipt. Where the shop wrote one, where the money came in
  // earlier as a deposit, or the goods went out on credit, this is a tax invoice only
  const isReceipt = !receiptNumber && invoice.type !== "wholesale" && payment?.paymentChannel !== "deposit";

  // Finance companies added while selling carry a made-up number starting FI-
  const idCard = (value: string | null | undefined) =>
    !value || value.startsWith("FI-") ? "—" : options.maskId ? maskIdCard(value) : value;

  // A contract can cover several motorcycles; everything else is about the sale's own
  const bikes: BikeFields[] = (payment?.contract?.contractSales ?? []).flatMap((cs: any) => cs.sale?.motorcycle ?? []);
  if (bikes.length === 0 && sale?.motorcycle) bikes.push(sale.motorcycle);
  const named = FOR_BIKE.includes(invoice.type) && bikes.length === 1 ? bikes[0]! : null;
  const buyer = sale?.buyerCustomer && sale.buyerCustomer.id !== customer.id ? sale.buyerCustomer : null;
  const details = [
    ...(named ? [bikeNumbers(named)] : bikes.map(bikeText)),
    ...(payment
      ? [`ชำระวันที่ ${formatThaiDate(payment.paymentDate)} · ช่องทาง: ${CHANNELS[payment.paymentChannel] ?? payment.paymentChannel}`]
      : []),
    ...(receiptNumber ? [`รับเงินแล้วตามใบเสร็จรับเงินเลขที่ ${receiptNumber}`] : []),
    ...(buyer
      ? [
          `ผู้เช่าซื้อ / ผู้ใช้รถ ${buyer.name} · เลขบัตรประชาชน ${idCard(buyer.idCardNumber)} · โทร. ${buyer.phone}`,
          `ที่อยู่ ${buyer.address || "—"}`,
        ]
      : []),
  ];
  const total = Number(invoice.totalAmount);

  const contract = payment?.contract ?? payment?.installment?.contract;
  const cancelled = [
    ...(sale?.status === "cancelled" ? ["รายการขายนี้ถูกยกเลิกแล้ว"] : []),
    ...(contract?.status === "cancelled" ? ["สัญญาของใบกำกับนี้ถูกยกเลิกแล้ว"] : []),
    ...(bill?.status === "cancelled" ? ["บิลขายส่งนี้ถูกยกเลิกแล้ว"] : []),
  ];
  return printPage(shop, {
    title: isReceipt ? "ใบกำกับภาษี / ใบเสร็จรับเงิน" : "ใบกำกับภาษี",
    subtitle: isReceipt ? "TAX INVOICE / RECEIPT" : "TAX INVOICE",
    facts: [`เลขที่ ${invoice.invoiceNumber}`, `วันที่ ${formatThaiDateTime(invoice.issuedAt)}`],
    party: {
      role: "ลูกค้า",
      name: customer.name,
      address: customer.address || "—",
      facts: [`เลขประจำตัวผู้เสียภาษี / บัตรประชาชน ${idCard(customer.idCardNumber)}`, `โทร. ${customer.phone}`],
    },
    columns: bill
      ? BIKE_COLUMNS
      : [
          { label: "ที่", width: 10, align: "center" },
          { label: "รายการ", width: 148 },
          { label: "ราคารวม VAT (บาท)", width: 32, align: "right" },
        ],
    rows: bill
      ? bikeRows(bill.sales)
      : [["1", { text: describe(invoice, named ? bikeAndColor(named) : "").trim(), details }, baht(total)]],
    notes: [
      `(${bahtText(total)})`,
      ...(bill ? [`รวม ${bill.sales.length} คัน ตามบิลขายส่งเลขที่ ${bill.billNumber}`] : []),
    ],
    sums: [
      ["มูลค่าก่อนภาษี", Number(invoice.amount)],
      ["ภาษีมูลค่าเพิ่ม 7%", Number(invoice.vatAmount)],
      ["ยอดรวมทั้งสิ้น", total],
    ],
    signatures: [
      [bill ? "ผู้รับสินค้า" : "ผู้จ่ายเงิน", customer.name],
      [bill ? "ผู้ขาย" : "ผู้รับเงิน", `ผู้มีอำนาจลงนาม ${shop.short_name}`],
    ],
    stamp: cancelled.length > 0 ? { text: cancelled } : undefined,
    copies: bill ? (options.copies ?? "together") : undefined,
  });
}
