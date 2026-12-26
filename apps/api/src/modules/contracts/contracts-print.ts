import { maskIdCard } from "../../lib/audit.js";
import type { DateWriter } from "../../lib/dates.js";
import { esc } from "../../lib/html.js";
import type { Shop } from "../../lib/shop.js";
import { describeLateFee } from "../late-fees/late-fee.js";
import { lateFeeTermsOf } from "../late-fees/late-fees.service.js";
import { rateLabel, type InterestMethod } from "./installment-schedule.js";

export interface PrintOptions {
  /** Hide the middle of the customer's ID card number */
  maskId: boolean;
  /** Down payment approved so far, over every linked sale */
  downPaid: number;
  shop: Shop;
  dates: DateWriter;
}

function formatCurrency(val: number) {
  return new Intl.NumberFormat("th-TH", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(val);
}

const salesOf = (contract: any): any[] => (contract.contractSales ?? []).map((cs: any) => cs.sale).filter(Boolean);
const total = (sales: any[], pick: (sale: any) => number) =>
  Math.round(sales.reduce((sum, sale) => sum + pick(sale), 0) * 100) / 100;

/** Down payment over every linked sale, as on the shop's card. */
const downPaymentOf = (contract: any) => total(salesOf(contract), (s) => Number(s.downPayment ?? 0));

/** Cash price over every linked sale, after discount. */
const cashPriceOf = (contract: any) =>
  total(salesOf(contract), (s) => Number(s.totalPrice) - Number(s.discountAmount ?? 0));

/** "ราคาเช่าซื้อ" on the paper card: every installment plus the down payment, whichever method. */
const hirePurchasePriceOf = (contract: any) => Number(contract.totalAmount) + downPaymentOf(contract);

const idCardOf = (contract: any, { maskId }: PrintOptions) => {
  const id = String(contract.customer.idCardNumber ?? "");
  return esc(maskId ? maskIdCard(id) : id);
};

const isFlat = (contract: any) => contract.interestMethod === "flat_monthly";

// The content security policy blocks inline handlers; print.js handles data-print
const PRINT_BUTTON = `
      <div class="no-print" style="margin-bottom: 20px; text-align: right;">
        <button type="button" data-print style="padding: 10px 20px; background: #0284c7; color: white; border: none; border-radius: 5px; cursor: pointer; font-weight: bold;">พิมพ์เอกสาร (Print)</button>
      </div>
      <script src="/api/v1/static/print.js"></script>`;

const cancelledBox = (contract: any) =>
  contract.status === "cancelled"
    ? `
      <div style="border: 2px solid #dc2626; color: #dc2626; padding: 8px 12px; margin-bottom: 15px; text-align: center; font-weight: bold;">สัญญานี้ถูกยกเลิกแล้ว</div>`
    : "";

const isDownPaid = (contract: any, { downPaid }: PrintOptions) =>
  Math.round(downPaid * 100) >= Math.round(downPaymentOf(contract) * 100);

function motorcycleGrid(m: any): string {
  return `
      <div class="grid">
        <div><span class="label">ยี่ห้อ:</span> <span class="value">${esc(m.brand)}</span></div>
        <div><span class="label">รุ่น:</span> <span class="value">${esc(m.model)}</span></div>
        <div><span class="label">ปี:</span> <span class="value">${esc(m.year)}</span></div>
        <div><span class="label">สี:</span> <span class="value">${esc(m.color)}</span></div>
        <div><span class="label">เลขตัวถัง (Chassis #):</span> <span class="value">${esc(m.chassisNumber)}</span></div>
        <div><span class="label">เลขเครื่องยนต์ (Engine #):</span> <span class="value">${esc(m.engineNumber)}</span></div>
      </div>`;
}

const motorcycleText = (m: any) =>
  `ยี่ห้อ <strong>${esc(m?.brand || "-")}</strong> รุ่น <strong>${esc(m?.model || "-")}</strong> หมายเลขตัวถัง <strong>${esc(m?.chassisNumber || "-")}</strong> หมายเลขเครื่องยนต์ <strong>${esc(m?.engineNumber || "-")}</strong> สี <strong>${esc(m?.color || "-")}</strong>`;

export function generateCoverPageHtml(contract: any, options: PrintOptions): string {
  const customer = contract.customer;
  const sales = salesOf(contract);
  const motorcycles = sales.map((s) => s.motorcycle).filter(Boolean);

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>ใบปะหน้าสัญญา เลขที่ ${esc(contract.contractNumber)}</title>
      <style>
        body { font-family: 'Sarabun', Arial, sans-serif; line-height: 1.6; color: #333; padding: 20px; max-width: 800px; margin: auto; }
        .header { text-align: center; margin-bottom: 30px; border-bottom: 2px solid #333; padding-bottom: 15px; }
        .header h1 { margin: 0; font-size: 24px; color: #000; }
        .header p { margin: 5px 0 0 0; font-size: 14px; }
        .section-title { font-size: 16px; font-weight: bold; background-color: #f2f2f2; padding: 5px 10px; margin-top: 20px; border-left: 4px solid #333; }
        .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-top: 10px; }
        .label { font-weight: bold; }
        .value { color: #555; }
        .footer { margin-top: 50px; text-align: center; font-size: 12px; color: #777; border-top: 1px solid #ccc; padding-top: 10px; }
        table { width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 14px; }
        th, td { border: 1px solid #ddd; padding: 8px; text-align: left; }
        th { background-color: #f9f9f9; font-weight: bold; }
        @media print {
          body { padding: 0; }
          .no-print { display: none; }
        }
      </style>
    </head>
    <body>${PRINT_BUTTON}${cancelledBox(contract)}

      <div class="header">
        <h1>ใบปะหน้าสัญญาเช่าซื้อรถจักรยานยนต์</h1>
        <p>${esc(options.shop.name)}</p>
        <p>เลขที่สัญญา: ${esc(contract.contractNumber)} | วันที่ทำสัญญา: ${options.dates.date(contract.startDate)}</p>
      </div>

      <div class="section-title">ข้อมูลลูกค้า (ผู้เช่าซื้อ)</div>
      <div class="grid">
        <div><span class="label">ชื่อ-นามสกุล:</span> <span class="value">${esc(customer.name)}</span></div>
        <div><span class="label">เลขบัตรประชาชน:</span> <span class="value">${idCardOf(contract, options)}</span></div>
        <div style="grid-column: span 2;"><span class="label">ที่อยู่:</span> <span class="value">${esc(customer.address || "-")}</span></div>
        <div><span class="label">เบอร์โทรศัพท์:</span> <span class="value">${esc(customer.phone)}</span></div>
        <div><span class="label">อีเมล:</span> <span class="value">${esc(customer.email || "-")}</span></div>
      </div>

      <div class="section-title">รายละเอียดรถจักรยานยนต์ที่เช่าซื้อ</div>
      ${
        motorcycles.length > 0
          ? motorcycles
              .map((m, n) => (motorcycles.length > 1 ? `<p class="label">คันที่ ${n + 1}</p>` : "") + motorcycleGrid(m))
              .join("")
          : `<p style="color: red;">ไม่พบข้อมูลตัวรถในระบบสัญญา</p>`
      }

      <div class="section-title">เงื่อนไขการชำระเงินและค่างวด</div>
      <div class="grid">
        <div><span class="label">ราคารถเงินสดเต็มจำนวน:</span> <span class="value">${sales.length > 0 ? formatCurrency(cashPriceOf(contract)) : "-"} บาท</span></div>
        ${
          isDownPaid(contract, options)
            ? `<div><span class="label">เงินดาวน์ชำระแล้ว:</span> <span class="value">${sales.length > 0 ? formatCurrency(downPaymentOf(contract)) : "-"} บาท</span></div>`
            : `<div><span class="label">เงินดาวน์ตามสัญญา:</span> <span class="value">${formatCurrency(downPaymentOf(contract))} บาท (ชำระแล้ว ${formatCurrency(options.downPaid)} บาท)</span></div>`
        }
        <div><span class="label">ยอดจัดเช่าซื้อ (เงินต้น):</span> <span class="value">${formatCurrency(Number(contract.totalPrincipal))} บาท</span></div>
        <div><span class="label">อัตราดอกเบี้ย:</span> <span class="value">${esc(rateLabel(contract.interestMethod as InterestMethod, Number(contract.interestRate)))}</span></div>
        <div><span class="label">จำนวนงวดผ่อนชำระ:</span> <span class="value">${esc(contract.numInstallments)} งวด</span></div>
        <div><span class="label">ระยะเวลาผ่อนชำระ:</span> <span class="value">${esc(contract.numInstallments)} เดือน</span></div>
        <div><span class="label">ค่างวดต่อเดือน:</span> <span class="value">${contract.installments?.[0] ? formatCurrency(Number(contract.installments[0].amountDue)) : "-"} บาท</span></div>
        <div><span class="label">ยอดชำระรวมดอกเบี้ย:</span> <span class="value">${formatCurrency(Number(contract.totalAmount))} บาท</span></div>
        <div><span class="label">ราคาเช่าซื้อ (รวมเงินดาวน์):</span> <span class="value">${formatCurrency(hirePurchasePriceOf(contract))} บาท</span></div>
      </div>

      <div class="footer">
        <p>${esc(options.shop.name)}</p>
      </div>
    </body>
    </html>
  `;
}

export function generateFullAgreementHtml(contract: any, options: PrintOptions): string {
  const lateFee = lateFeeTermsOf(contract);
  const customer = contract.customer;
  const sales = salesOf(contract);

  const flat = isFlat(contract);
  const downPayment = downPaymentOf(contract);
  const property =
    sales.length > 1
      ? `รถจักรยานยนต์ จำนวน ${sales.length} คัน ดังนี้
        <ol>${sales.map((s) => `<li>${motorcycleText(s.motorcycle)}</li>`).join("")}</ol>`
      : `รถจักรยานยนต์ ${motorcycleText(sales[0]?.motorcycle)}`;

  const downPaymentRow = flat && downPayment > 0 ? `
    <tr>
      <td style="text-align: center;">ดาวน์</td>
      <td style="text-align: center;">${options.dates.date(contract.startDate)}</td>
      <td style="text-align: right;">${formatCurrency(downPayment)} บาท</td>
      <td style="text-align: right;">-</td>
      <td style="text-align: right;">-</td>
      <td style="text-align: right;">${formatCurrency(Number(contract.totalAmount))} บาท</td>
    </tr>
  ` : "";

  const installmentRows = contract.installments?.map((inst: any) => `
    <tr>
      <td style="text-align: center;">${esc(inst.installmentNumber)}</td>
      <td style="text-align: center;">${options.dates.date(inst.dueDate)}</td>
      <td style="text-align: right;">${formatCurrency(Number(inst.amountDue))} บาท</td>
      <td style="text-align: right;">${formatCurrency(Number(inst.principalPortion))} บาท</td>
      <td style="text-align: right;">${formatCurrency(Number(inst.interestPortion))} บาท</td>
      <td style="text-align: right;">${formatCurrency(Number(inst.remainingBalance))} บาท</td>
    </tr>
  `).join("") ?? "";

  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta charset="utf-8">
      <title>สัญญาเช่าซื้อ เลขที่ ${esc(contract.contractNumber)}</title>
      <style>
        body { font-family: 'Sarabun', Arial, sans-serif; line-height: 1.5; color: #000; padding: 20px; max-width: 800px; margin: auto; font-size: 14px; }
        .title { text-align: center; font-weight: bold; font-size: 18px; margin-bottom: 20px; }
        .section-text { text-indent: 2.5em; margin-bottom: 10px; text-align: justify; }
        table { width: 100%; border-collapse: collapse; margin: 15px 0; font-size: 12px; }
        th, td { border: 1px solid #000; padding: 6px; text-align: left; }
        th { background-color: #f2f2f2; text-align: center; }
        .signature-block { display: flex; justify-content: space-between; margin-top: 50px; page-break-inside: avoid; }
        .signature-col { text-align: center; width: 45%; }
        .sig-line { border-bottom: 1px dotted #000; margin: 30px auto 5px auto; width: 80%; }
        .page-break { page-break-after: always; }
        @media print {
          body { padding: 0; }
          .no-print { display: none; }
        }
      </style>
    </head>
    <body>${PRINT_BUTTON}${cancelledBox(contract)}

      <div class="title">หนังสือสัญญาเช่าซื้อรถจักรยานยนต์</div>
      
      <p style="text-align: right;">เลขที่สัญญา: ${esc(contract.contractNumber)}</p>
      <p style="text-align: right;">ทำที่: ${esc(options.shop.short_name)}</p>
      <p style="text-align: right;">วันที่: ${options.dates.date(contract.startDate)}</p>

      <div class="section-text">
        สัญญาฉบับนี้ทำขึ้นระหว่าง <strong>${esc(options.shop.name)}</strong> สำนักงานตั้งอยู่เลขที่ ${esc(options.shop.address)} ซึ่งต่อไปในสัญญานี้จะเรียกว่า <strong>"ผู้ให้เช่าซื้อ"</strong> ฝ่ายหนึ่ง กับ <strong>คุณ ${esc(customer.name)}</strong> ถือบัตรประจำตัวประชาชนเลขที่ ${idCardOf(contract, options)} อยู่บ้านเลขที่ ${esc(customer.address || "...")} ซึ่งต่อไปในสัญญานี้จะเรียกว่า <strong>"ผู้เช่าซื้อ"</strong> อีกฝ่ายหนึ่ง ทั้งสองฝ่ายได้ตกลงทำสัญญากันดังมีข้อความต่อไปนี้:
      </div>

      <div class="section-text">
        <strong>ข้อ 1. รายละเอียดทรัพย์สิน:</strong> ผู้ให้เช่าซื้อตกลงให้เช่าซื้อและผู้เช่าซื้อตกลงเช่าซื้อ${property}
      </div>

      <div class="section-text">
        <strong>ข้อ 2. มูลค่าสัญญาและการชำระเงิน:</strong> คู่สัญญาตกลงราคาเช่าซื้อทรัพย์สินเป็นจำนวนเงินรวมทั้งสิ้น <strong>${formatCurrency(hirePurchasePriceOf(contract))} บาท</strong> โดยผู้เช่าซื้อ${isDownPaid(contract, options) ? "ได้ชำระเงินดาวน์ไว้ในวันทำสัญญานี้จำนวน" : "ตกลงชำระเงินดาวน์จำนวน"} <strong>${sales.length > 0 ? formatCurrency(downPayment) : "-"} บาท</strong> และตกลงจะชำระยอดจัดเช่าซื้อที่เหลือจำนวน <strong>${formatCurrency(Number(contract.totalPrincipal))} บาท</strong> พร้อมดอกเบี้ยเป็นงวดๆ ทั้งหมด <strong>${esc(contract.numInstallments)} งวด</strong> ค่างวดละ <strong>${contract.installments?.[0] ? formatCurrency(Number(contract.installments[0].amountDue)) : "-"} บาท</strong> ตามรายละเอียดตารางท้ายสัญญานี้
      </div>

      <div class="section-text">
        <strong>ข้อ 3. การโอนกรรมสิทธิ์:</strong> กรรมสิทธิ์ในทรัพย์สินที่เช่าซื้อนี้ยังคงเป็นของผู้ให้เช่าซื้อจนกว่าผู้เช่าซื้อจะได้ชำระเงินค่าเช่าซื้อจนครบถ้วนตามสัญญาและปฏิบัติตามเงื่อนไขในสัญญานี้ครบทุกประการแล้ว ผู้ให้เช่าซื้อจึงจะโอนกรรมสิทธิ์ให้แก่ผู้เช่าซื้อ
      </div>

      <div class="section-text">
        <strong>ข้อ 4. การผิดนัดชำระสัญญา:</strong> หากผู้เช่าซื้อผิดนัดชำระค่าเช่าซื้อสามงวดติดต่อกัน หรือละเมิดเงื่อนไขใดๆ ในสัญญานี้ ผู้ให้เช่าซื้อมีสิทธิ์ที่จะบอกเลิกสัญญาเช่าซื้อและเข้าครอบครองทรัพย์สินกลับคืนมาได้ทันที${lateFee ? ` และหากผู้เช่าซื้อชำระค่างวดล่าช้า ผู้เช่าซื้อตกลงชำระค่าปรับ ${esc(describeLateFee(lateFee))}` : ""}
      </div>

      <div class="page-break"></div>

      <div class="title" style="margin-top: 20px;">ตารางกำหนดการชำระค่างวด (Payment Schedule)</div>
      <table>
        <thead>
          <tr>
            <th>งวดที่</th>
            <th>วันครบกำหนด</th>
            <th>ยอดที่ต้องชำระ</th>
            <th>ส่วนของเงินต้น</th>
            <th>ส่วนของดอกเบี้ย</th>
            <th>${flat ? "ค่าเช่าซื้อคงเหลือ" : "ยอดเงินคงเหลือ"}</th>
          </tr>
        </thead>
        <tbody>
          ${downPaymentRow}${installmentRows}
        </tbody>
      </table>

      <div class="signature-block">
        <div class="signature-col">
          <div class="sig-line"></div>
          <p>ลงชื่อ..........................................................ผู้เช่าซื้อ</p>
          <p>( คุณ ${esc(customer.name)} )</p>
        </div>
        <div class="signature-col">
          <div class="sig-line"></div>
          <p>ลงชื่อ..........................................................ผู้ให้เช่าซื้อ</p>
          <p>( ${esc(options.shop.short_name)} )</p>
        </div>
      </div>

      <div class="signature-block" style="margin-top: 30px;">
        <div class="signature-col">
          <div class="sig-line"></div>
          <p>ลงชื่อ..........................................................พยาน</p>
          <p>(..........................................................)</p>
        </div>
        <div class="signature-col">
          <div class="sig-line"></div>
          <p>ลงชื่อ..........................................................พยาน</p>
          <p>(..........................................................)</p>
        </div>
      </div>
    </body>
    </html>
  `;
}
