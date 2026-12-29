import { maskIdCard } from "../../lib/mask.js";
import { bahtText } from "../../lib/baht-text.js";
import { bikeAndColor, bikeNumbers, bikeText, type BikeFields } from "../../lib/bike.js";
import type { DateWriter } from "../../lib/dates.js";
import { satang } from "../../lib/money.js";
import { baht, type PaperParts } from "../../lib/print-page.js";
import { effectivePurpose, settledBy } from "../../lib/sale-receivables.js";
import type { Shop } from "../../lib/shop.js";
import { BIKE_COLUMNS, bikeRows } from "./bill-bikes.js";
import { currentFigures, issuedFigures, sameFigures } from "./figures.js";
import { priceOf } from "./subject.js";

const CHANNELS: Record<string, string> = {
  cash: "เงินสด",
  bank_transfer: "โอนธนาคาร",
  line: "โอนเงิน (ส่งสลิปทาง LINE)",
  deposit: "หักจากเงินมัดจำที่รับไว้",
};

/** What was paid for, or only sold. `bike` ends the text where the motorcycle itself was. */
function describe(invoice: any, bike: string, isPaid: boolean): string {
  const { sale, payment } = invoice;
  const company =
    sale?.financeCompanyName || sale?.financialInstitution?.name || invoice.customer?.name || "สถาบันการเงิน";

  /** The buyer handed over all of the price at once */
  const inFull =
    isPaid &&
    sale?.paymentMethod === "cash" &&
    payment?.paymentChannel === "cash" &&
    satang(payment.amount) === satang(sale.totalPrice) - satang(sale.discountAmount);
  const paid = isPaid ? "ชำระ" : "";
  switch (invoice.type) {
    case "motorcycle":
      return payment && effectivePurpose(payment, sale) === "finance_payout"
        ? `ยอดจัดไฟแนนซ์จาก ${company} ค่ารถจักรยานยนต์ ${bike}`
        : `${paid}ค่าซื้อรถจักรยานยนต์ ${bike}${inFull ? " (เงินสดเต็มจำนวน)" : ""}`;
    case "down_payment":
      return `${paid}เงินดาวน์รถจักรยานยนต์ ${bike}`;
    case "installment": {
      const number = payment?.installment?.installmentNumber;
      const contract = payment?.contract?.contractNumber;
      return `${paid}ค่างวด${number ? `ที่ ${number}` : ""}${contract ? ` สัญญาเลขที่ ${contract}` : ""}`;
    }
    case "commission":
      return `ค่าส่งเสริมการขาย - ${company}`;
    case "addon":
      return `สินค้า/บริการเสริม: ${payment?.addon?.name ?? "อุปกรณ์ตกแต่ง"}`;
    case "promotion_fee":
      return invoice.promotionFee.description;
    default:
      return `${paid}ค่าบริการ / สินค้า`;
  }
}

/** Invoices whose text names the motorcycle; the numbers stand below it */
const FOR_BIKE = ["motorcycle", "down_payment"];

/** What stands on an invoice: always the amounts it is for today, adjustments included. */
export function invoiceParts(
  invoice: any,
  options: {
    maskId: boolean;
    shop: Shop;
    dates: DateWriter;
    /** Of the receipt written for the same money */
    receiptNumber?: string;
    /** On wholesale invoices only */
    copies?: PaperParts["copies"];
  }
): PaperParts {
  const { shop, dates, receiptNumber } = options;
  const { customer, sale, payment, wholesaleBill: bill, promotionFee: fee } = invoice;
  const { amount, vat, total } = currentFigures(invoice);
  const [last] = invoice.adjustments;
  // An adjustment changes what the goods are invoiced at, not the money that came in
  const isPaid = !last || (payment && satang(total) === settledBy(payment));
  // So that whoever gets the paper finds the change in the list of adjustments. One taken back leaves no trace here
  const prices = new Map<string, number>((last?.lines ?? []).map((l: any) => [l.saleId, Number(l.totalAfter)]));
  const isAdjusted =
    !sameFigures(issuedFigures(invoice), currentFigures(invoice)) ||
    (bill?.sales ?? []).some((s: any) => prices.has(s.id) && prices.get(s.id) !== priceOf(s));
  const adjustedBy = isAdjusted ? [`ปรับยอดตามรายการเลขที่ ${last.adjustmentNumber}`] : [];
  /** Made out for all of something whose money comes at another time, perhaps in parts */
  const onAccount = bill || fee;
  // Money gets one receipt. Where the shop wrote one, where the money came in
  // earlier as a deposit, is yet to come, or another amount came in, this is a tax
  // invoice only
  const isReceipt = isPaid && !receiptNumber && !onAccount && payment?.paymentChannel !== "deposit";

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
    ...(payment && isPaid
      ? [`ชำระวันที่ ${dates.date(payment.paymentDate)} · ช่องทาง: ${CHANNELS[payment.paymentChannel] ?? payment.paymentChannel}`]
      : []),
    ...(receiptNumber ? [`รับเงินแล้วตามใบเสร็จรับเงินเลขที่ ${receiptNumber}`] : []),
    ...(buyer
      ? [
          `ผู้เช่าซื้อ / ผู้ใช้รถ ${buyer.name} · เลขบัตรประชาชน ${idCard(buyer.idCardNumber)} · โทร. ${buyer.phone}`,
          `ที่อยู่ ${buyer.address || "—"}`,
        ]
      : []),
  ];
  const contract = payment?.contract ?? payment?.installment?.contract;
  const cancelled = [
    ...(sale?.status === "cancelled" ? ["รายการขายนี้ถูกยกเลิกแล้ว"] : []),
    ...(contract?.status === "cancelled" ? ["สัญญาของใบกำกับนี้ถูกยกเลิกแล้ว"] : []),
    ...(bill?.status === "cancelled" ? ["บิลขายส่งนี้ถูกยกเลิกแล้ว"] : []),
    ...(fee?.cancelledAt ? ["รายการนี้ถูกยกเลิกแล้ว"] : []),
  ];
  return {
    title: isReceipt ? "ใบกำกับภาษี / ใบเสร็จรับเงิน" : "ใบกำกับภาษี",
    subtitle: isReceipt ? "TAX INVOICE / RECEIPT" : "TAX INVOICE",
    facts: [`เลขที่ ${invoice.invoiceNumber}`, `วันที่ ${dates.date(invoice.issuedAt)}`],
    party: {
      role: "ลูกค้า",
      name: customer.name,
      address: customer.address || "—",
      facts: [
        // Who is registered for VAT needs the branch on the paper to claim the tax
        `เลขประจำตัวผู้เสียภาษี / บัตรประชาชน ${idCard(customer.idCardNumber)}${customer.taxBranch ? ` (${customer.taxBranch})` : ""}`,
        `โทร. ${customer.phone}`,
      ],
    },
    columns: bill
      ? BIKE_COLUMNS
      : [
          { label: "ที่", width: 10, align: "center" },
          { label: "รายการ", width: 148 },
          { label: "ราคารวม VAT (บาท)", width: 32, align: "right" },
        ],
    rows: bill
      ? bikeRows(bill.sales, prices)
      : [["1", { text: describe(invoice, named ? bikeAndColor(named) : "", isPaid).trim(), details }, baht(total)]],
    notes: [
      `(${bahtText(total)})`,
      ...(bill ? [`รวม ${bill.sales.length} คัน ตามบิลขายส่งเลขที่ ${bill.billNumber}`] : []),
      ...adjustedBy,
    ],
    sums: [
      ["มูลค่าก่อนภาษี", amount],
      ["ภาษีมูลค่าเพิ่ม 7%", vat],
      ["ยอดรวมทั้งสิ้น", total],
    ],
    signatures: [
      [fee ? "ผู้รับบริการ" : bill || !isPaid ? "ผู้รับสินค้า" : "ผู้จ่ายเงิน", customer.name],
      [fee ? "ผู้ให้บริการ" : bill || !isPaid ? "ผู้ขาย" : "ผู้รับเงิน", `ผู้มีอำนาจลงนาม ${shop.short_name}`],
    ],
    stamp: cancelled.length > 0 ? { text: cancelled } : undefined,
    copies: bill ? (options.copies ?? "together") : undefined,
  };
}
