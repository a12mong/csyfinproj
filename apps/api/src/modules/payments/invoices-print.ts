import { maskIdCard } from "../../lib/audit.js";
import { formatThaiDate, formatThaiDateTime } from "../../lib/dates.js";
import { esc } from "../../lib/html.js";
import { effectivePurpose } from "../../lib/sale-receivables.js";
import { sampleFields, type Shop } from "../../lib/shop.js";
import { satang } from "../finance/money.js";

function formatCurrency(val: number) {
  return new Intl.NumberFormat("th-TH", { minimumFractionDigits: 2 }).format(val);
}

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
    case "wholesale":
      return `ขายส่งรถจักรยานยนต์ ${invoice.wholesaleBill?.sales.length ?? 0} คัน ตามบิลเลขที่ ${invoice.wholesaleBill?.billNumber ?? "-"}`;
    case "addon":
      return `สินค้า/บริการเสริม: ${payment?.addon?.name ?? "อุปกรณ์ตกแต่ง"}`;
    default:
      return "ชำระค่าบริการ / สินค้า";
  }
}

export function generateInvoiceHtml(
  invoice: any,
  options: { maskId: boolean; shop: Shop; /** Of the receipt written for the same money */ receiptNumber?: string }
): string {
  const { shop, receiptNumber } = options;
  // Money gets one receipt. Where the shop wrote one, where the money came in
  // earlier as a deposit, or the goods went out on credit, this is a tax invoice only
  const isReceipt = !receiptNumber && invoice.type !== "wholesale" && invoice.payment?.paymentChannel !== "deposit";
  const title = isReceipt ? "ใบกำกับภาษี / ใบเสร็จรับเงิน" : "ใบกำกับภาษี";
  const customer = invoice.customer;
  const sale = invoice.sale;
  const payment = invoice.payment;

  // Finance companies added while selling carry a made-up number starting FI-
  const idCard = (value: string | null | undefined) =>
    !value || value.startsWith("FI-") ? "—" : esc(options.maskId ? maskIdCard(value) : value);

  // A contract can cover several motorcycles; everything else is about the sale's own
  const contractBikes = (payment?.contract?.contractSales ?? []).flatMap((cs: any) => cs.sale?.motorcycle ?? []);
  const wholesaleBikes = (invoice.wholesaleBill?.sales ?? []).map((s: any) => s.motorcycle);
  const bikes: any[] = [...contractBikes, ...wholesaleBikes];
  if (bikes.length === 0 && sale?.motorcycle) bikes.push(sale.motorcycle);
  const nameOf = (bike: any) => [bike.brand, bike.model].filter(Boolean).join(" ");

  const small = (text: string) => `<br/><span style="font-size: 11px; color: #555;">${text}</span>`;
  const description =
    esc(describe(invoice, bikes.map(nameOf).join(", ")).trim()) +
    bikes
      .map((b) =>
        small(`${esc(nameOf(b))} | เลขตัวถัง: ${esc(b.chassisNumber)} | เลขเครื่องยนต์: ${esc(b.engineNumber)}`)
      )
      .join("") +
    (payment
      ? small(
          `ชำระวันที่ ${formatThaiDate(payment.paymentDate)} | ช่องทาง: ${esc(CHANNELS[payment.paymentChannel] ?? payment.paymentChannel)}`
        )
      : "") +
    (receiptNumber ? small(`รับเงินแล้วตามใบเสร็จรับเงินเลขที่ ${esc(receiptNumber)}`) : "");

  const contract = payment?.contract ?? payment?.installment?.contract;
  const cancelled = [
    sale?.status === "cancelled" && "รายการขายนี้ถูกยกเลิกแล้ว",
    contract?.status === "cancelled" && "สัญญาของใบกำกับนี้ถูกยกเลิกแล้ว",
    invoice.wholesaleBill?.status === "cancelled" && "บิลขายส่งนี้ถูกยกเลิกแล้ว",
  ].filter(Boolean);

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>${title} เลขที่ ${esc(invoice.invoiceNumber)}</title>
      <style>
        body { font-family: 'Sarabun', Arial, sans-serif; line-height: 1.5; color: #333; padding: 20px; max-width: 800px; margin: auto; font-size: 14px; }
        .header-table { width: 100%; border: none; margin-bottom: 20px; }
        .header-table td { border: none; padding: 0; }
        .company-info { width: 60%; }
        .doc-info { width: 40%; text-align: right; }
        .title { font-weight: bold; font-size: 20px; color: #000; margin-bottom: 5px; }
        .invoice-details { border: 1px solid #ccc; padding: 10px; border-radius: 5px; background-color: #f9f9f9; display: inline-block; text-align: left; }
        .section-title { font-size: 14px; font-weight: bold; margin-top: 15px; margin-bottom: 5px; border-bottom: 1px solid #ddd; padding-bottom: 3px; }
        .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 15px; }
        .label { font-weight: bold; }
        table.item-table { width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 13px; }
        table.item-table th, table.item-table td { border: 1px solid #ccc; padding: 10px; }
        table.item-table th { background-color: #f2f2f2; font-weight: bold; text-align: center; }
        .totals-table { width: 45%; margin-left: 55%; border-collapse: collapse; margin-top: 15px; font-size: 13px; }
        .totals-table td { padding: 6px 10px; border: 1px solid #ccc; }
        .totals-table td.label-cell { font-weight: bold; background-color: #f9f9f9; text-align: right; }
        .totals-table td.value-cell { text-align: right; font-weight: bold; }
        .signature-block { display: flex; justify-content: space-between; margin-top: 60px; page-break-inside: avoid; }
        .signature-col { text-align: center; width: 40%; }
        .sig-line { border-bottom: 1px dotted #333; margin: 40px auto 5px auto; width: 80%; }
        @media print {
          body { padding: 0; }
          .no-print { display: none; }
        }
      </style>
    </head>
    <body>
      <div class="no-print" style="margin-bottom: 20px; text-align: right;">
        <button type="button" data-print style="padding: 10px 20px; background: #0284c7; color: white; border: none; border-radius: 5px; cursor: pointer; font-weight: bold;">พิมพ์เอกสาร (Print)</button>
      </div>${
        sampleFields(shop).length > 0
          ? `
      <div class="no-print" style="border: 1px solid #d97706; background: #fffbeb; color: #92400e; padding: 8px 12px; margin-bottom: 15px;">ข้อมูลร้านบนใบนี้ยังเป็นข้อมูลตัวอย่าง ให้ผู้ดูแลระบบแก้ที่หน้าตั้งค่าระบบก่อนใช้จริง</div>`
          : ""
      }
${cancelled
  .map(
    (text) =>
      `      <div style="border: 2px solid #dc2626; color: #dc2626; padding: 8px 12px; margin-bottom: 15px; text-align: center; font-weight: bold;">${text}</div>`
  )
  .join("\n")}

      <table class="header-table">
        <tr>
          <td class="company-info">
            <div style="font-weight: bold; font-size: 16px; color: #000;">${esc(shop.name)} (${esc(shop.branch)})</div>
            <div style="font-size: 12px; color: #555; margin-top: 3px;">
              เลขประจำตัวผู้เสียภาษี: ${esc(shop.tax_id)}<br/>
              ที่อยู่: ${esc(shop.address)}<br/>
              โทรศัพท์: ${esc(shop.phone)}
            </div>
          </td>
          <td class="doc-info">
            <div class="title">${title}</div>
            <div style="font-size: 12px; font-weight: bold; color: #555; margin-bottom: 8px;">${isReceipt ? "TAX INVOICE / RECEIPT" : "TAX INVOICE"}</div>
            <div class="invoice-details">
              <strong>เลขที่เอกสาร:</strong> ${esc(invoice.invoiceNumber)}<br/>
              <strong>วันที่ออกเอกสาร:</strong> ${formatThaiDateTime(invoice.issuedAt)}
            </div>
          </td>
        </tr>
      </table>

      <div class="section-title">ข้อมูลลูกค้า (Customer Information)</div>
      <div class="info-grid">
        <div><span class="label">ชื่อลูกค้า:</span> ${esc(customer.name)}</div>
        <div><span class="label">เลขบัตรประชาชน / เลขผู้เสียภาษี:</span> ${idCard(customer.idCardNumber)}</div>
        <div style="grid-column: span 2;"><span class="label">ที่อยู่:</span> ${esc(customer.address || "—")}</div>
        <div><span class="label">เบอร์โทรศัพท์:</span> ${esc(customer.phone)}</div>
        <div><span class="label">ประเภทลูกค้า:</span> ${customer.type === "finance" ? "บริษัทการเงิน (Finance Company)" : "ลูกค้าทั่วไป (Personal)"}</div>
      </div>

      ${sale?.buyerCustomer && sale.buyerCustomer.id !== customer.id ? `
      <div class="section-title" style="margin-top: 10px;">ข้อมูลผู้เช่าซื้อ / ผู้ใช้รถ (End-Customer / Buyer)</div>
      <div class="info-grid">
        <div><span class="label">ชื่อลูกค้าจริง:</span> ${esc(sale.buyerCustomer.name)}</div>
        <div><span class="label">เลขบัตรประชาชน:</span> ${idCard(sale.buyerCustomer.idCardNumber)}</div>
        <div style="grid-column: span 2;"><span class="label">ที่อยู่:</span> ${esc(sale.buyerCustomer.address || "—")}</div>
        <div><span class="label">เบอร์โทรศัพท์:</span> ${esc(sale.buyerCustomer.phone)}</div>
      </div>
      ` : ""}

      <table class="item-table">
        <thead>
          <tr>
            <th style="width: 10%;">ลำดับ (No.)</th>
            <th style="width: 60%; text-align: left;">รายการรายละเอียด (Description)</th>
            <th style="width: 30%; text-align: right;">จำนวนเงินรวมสุทธิ (Amount)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="text-align: center; vertical-align: top;">1</td>
            <td style="text-align: left; vertical-align: top; line-height: 1.6;">
              ${description}
            </td>
            <td style="text-align: right; vertical-align: top; font-weight: bold;">
              ${formatCurrency(Number(invoice.totalAmount))} บาท
            </td>
          </tr>
        </tbody>
      </table>

      <table class="totals-table">
        <tr>
          <td class="label-cell">มูลค่าก่อนภาษี (Amount Before VAT):</td>
          <td class="value-cell">${formatCurrency(Number(invoice.amount))} บาท</td>
        </tr>
        <tr>
          <td class="label-cell">ภาษีมูลค่าเพิ่ม (VAT 7%):</td>
          <td class="value-cell">${formatCurrency(Number(invoice.vatAmount))} บาท</td>
        </tr>
        <tr>
          <td class="label-cell" style="background-color: #e5e7eb;">ยอดสุทธิรวมภาษี (Net Total):</td>
          <td class="value-cell" style="background-color: #e5e7eb; color: #1e3a8a;">${formatCurrency(Number(invoice.totalAmount))} บาท</td>
        </tr>
      </table>

      <div class="signature-block">
        <div class="signature-col">
          <div class="sig-line"></div>
          <p>ลงชื่อ..........................................................ผู้จ่ายเงิน</p>
          <p>( ${esc(customer.name)} )</p>
        </div>
        <div class="signature-col">
          <div class="sig-line"></div>
          <p>ลงชื่อ..........................................................ผู้รับเงิน</p>
          <p>( ผู้มีอำนาจลงนาม ${esc(shop.short_name)} )</p>
        </div>
      </div>
      <script src="/api/v1/static/print.js"></script>
    </body>
    </html>
  `;
}
