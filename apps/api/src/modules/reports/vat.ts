import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { calculateVat } from "../../lib/vat.js";
import { LIVE_CONTRACT_STATUSES, settledBy } from "../../lib/sale-receivables.js";
import { satang, sumOf } from "../../lib/money.js";
import { billFiguresOf as billTotals, billLedger } from "../balances/index.js";
import { ADJUSTMENTS, adjustmentsOf, currentFigures, difference, issuedFigures, type AdjustmentOfMonth } from "../tax-invoices/index.js";
import { asMoments, count, dayOf, money, monthOf } from "./format.js";
import type { Column, Report, ReportContext, Row, Sheet } from "./report.js";

// Columns and heading follow the forms of the Revenue Department's VAT notice 89
// as amended by 197 and 202: https://www.rd.go.th/3374.html

const UNKNOWN = "-";

/** Totals, before VAT and VAT, of the documents on a report. */
interface Figures {
  net: number;
  vat: number;
}
const totalCells = (rows: Figures[]) => {
  const net = sumOf(rows, (r) => r.net);
  const vat = sumOf(rows, (r) => r.vat);
  return [money(net), money(vat), money((satang(net) + satang(vat)) / 100)];
};

const columns = (party: string): Column[] => [
  { label: "ลำดับ", width: 11, align: "right" },
  { label: "วัน เดือน ปี", width: 21, group: "ใบกำกับภาษี" },
  { label: "เลขที่", width: 33, group: "ใบกำกับภาษี" },
  { label: `ชื่อ${party}`, width: 58 },
  { label: `เลขประจำตัวผู้เสียภาษีของ${party}`, width: 30 },
  { label: "สถานประกอบการ", width: 24 },
  { label: "มูลค่าสินค้าหรือบริการ", width: 25, align: "right" },
  { label: "ภาษีมูลค่าเพิ่ม", width: 21, align: "right" },
  { label: "รวม", width: 25, align: "right" },
  { label: "หมายเหตุ", width: 29 },
];

function vatSheet(
  { shop, dates }: ReportContext,
  month: Date,
  sheet: Pick<Sheet, "title" | "rows" | "empty" | "footnotes"> & { party: string }
): Sheet {
  const { party, ...rest } = sheet;
  return {
    ...rest,
    period: `เดือนภาษี ${dates.month(month)}`,
    heading: [
      `ชื่อผู้ประกอบการ ${shop.name}`,
      `เลขประจำตัวผู้เสียภาษี ${shop.tax_id}`,
      `ชื่อสถานประกอบการ ${shop.name} (${shop.branch})`,
    ],
    orientation: "landscape",
    columns: columns(party),
  };
}

// ─── Sales VAT ────────────────────────────────────────────────────────────────

const SOLD: Record<string, string> = {
  motorcycle: "ค่ารถ",
  down_payment: "เงินดาวน์",
  installment: "ค่างวด",
  commission: "ค่าส่งเสริมการขาย",
  promotion_fee: "ค่าส่งเสริมการขาย",
  addon: "อุปกรณ์/บริการ",
  wholesale: "ขายส่ง",
};

interface Buyer {
  type: string;
  idCardNumber: string;
  taxBranch: string | null;
}

/** Tax IDs of companies start with 0; a person's is their ID card number. */
const isCompany = ({ type, idCardNumber }: Buyer) => type === "finance" || /^0\d{12}$/.test(idCardNumber);

/**
 * The report needs the tax ID and branch of buyers who are VAT-registered. A
 * person's ID card number is left out: they are not, and it is private.
 */
function buyerCells(buyer: Buyer): [taxId: string, branch: string] {
  if (!isCompany(buyer)) return [UNKNOWN, UNKNOWN];
  // Finance companies added while selling carry a made-up number starting FI-
  return [/^\d{13}$/.test(buyer.idCardNumber) ? buyer.idCardNumber : UNKNOWN, buyer.taxBranch ?? UNKNOWN];
}

const buyer = { name: true, type: true, idCardNumber: true, taxBranch: true } as const;
const invoiceInclude = {
  ...ADJUSTMENTS,
  customer: { select: buyer },
  sale: { select: { status: true } },
  wholesaleBill: { select: { status: true } },
  promotionFee: { select: { cancelledAt: true } },
  payment: {
    select: {
      contract: { select: { status: true } },
      installment: { select: { contract: { select: { status: true } } } },
    },
  },
} satisfies Prisma.TaxInvoiceInclude;

/**
 * VAT on hire purchase falls due with each installment, paid or not (Revenue
 * Code section 78(2)). The system makes the invoice when the money is approved,
 * so installments that fell due without one are not on the report. An invoice
 * counts with what it was made out for: adjusting it leaves no installment without one.
 */
async function dueWithoutInvoice(month: ReturnType<typeof monthOf>) {
  const installments = await prisma.installment.findMany({
    where: {
      dueDate: { gte: month.start, lt: month.end },
      contract: { status: { in: LIVE_CONTRACT_STATUSES }, financialInstitutionId: null },
    },
    select: { amountDue: true, payments: { select: { taxInvoices: { select: { totalAmount: true } } } } },
  });
  return installments
    .map((i) => satang(i.amountDue) - satang(sumOf(i.payments.flatMap((p) => p.taxInvoices), (t) => t.totalAmount)))
    .filter((left) => left > 0);
}

/** Goods delivered on credit: their VAT falls due on delivery, before the money comes in. */
const billsWithoutInvoice = (month: ReturnType<typeof monthOf>) =>
  prisma.wholesaleBill.findMany({
    where: { billDate: { gte: month.start, lt: month.end }, status: { not: "cancelled" }, taxInvoices: { none: {} } },
    select: { billNumber: true, ...billLedger },
    orderBy: { billNumber: "asc" },
  });

export async function salesVat(context: ReportContext): Promise<Report> {
  const { period, dates } = context;
  const month = monthOf(period.to);
  const [invoices, uninvoiced, bills, adjustments, withheld] = await Promise.all([
    prisma.taxInvoice.findMany({
      where: { issuedAt: asMoments(month) },
      include: invoiceInclude,
      orderBy: [{ issuedAt: "asc" }, { invoiceNumber: "asc" }],
    }),
    dueWithoutInvoice(month),
    billsWithoutInvoice(month),
    adjustmentsOf(month),
    withheldSheet(context, month),
  ]);

  const isCancelled = ({ sale, wholesaleBill, payment, promotionFee }: (typeof invoices)[number]) =>
    !!promotionFee?.cancelledAt ||
    [sale, wholesaleBill, payment?.contract, payment?.installment?.contract].some((x) => x?.status === "cancelled");

  const rows = invoices.map((invoice, i): Row => {
    const { customer } = invoice;
    const { amount, vat, total } = currentFigures(invoice);
    const adjusted = difference(issuedFigures(invoice), currentFigures(invoice)).total;
    return {
      kind: "line",
      cells: [
        count(i + 1),
        dates.date(dayOf(invoice.issuedAt)),
        invoice.invoiceNumber,
        customer.name,
        ...buyerCells(customer),
        money(amount),
        money(vat),
        money(total),
        [
          SOLD[invoice.type] ?? invoice.type,
          isCancelled(invoice) && (invoice.promotionFee ? "ยกเลิกแล้ว" : "ยกเลิกการขาย"),
          invoice.adjustments.length > 0 && `ปรับยอด ${signed(adjusted)}`,
        ]
          .filter(Boolean)
          .join(", "),
      ],
    };
  });
  if (invoices.length > 0) {
    const figures = invoices.map(currentFigures).map(({ amount, vat }) => ({ net: amount, vat }));
    rows.push({ kind: "total", label: `รวม ${count(invoices.length)} ใบ`, cells: [...totalCells(figures), ""] });
  }

  const checks: string[] = [];
  const companies = invoices.map((i) => i.customer).filter(isCompany);
  const incomplete = [...new Set(companies.filter((c) => buyerCells(c).includes(UNKNOWN)).map((c) => c.name))];
  if (incomplete.length > 0) {
    checks.push(
      `ผู้ซื้อที่เป็นบริษัทยังไม่มีเลขประจำตัวผู้เสียภาษีหรือสาขา: ${incomplete.join(", ")} กรอกได้ที่หน้าลูกค้า`
    );
  }
  const cancelled = invoices.filter(isCancelled).length;
  if (cancelled > 0) {
    checks.push(
      `ใบกำกับภาษี ${count(cancelled)} ใบเป็นของการขายหรือสัญญาที่ยกเลิกแล้ว ยอดยังรวมอยู่ในรายงาน ให้นักบัญชีดูว่าต้องออกใบลดหนี้หรือไม่`
    );
  }
  if (uninvoiced.length > 0) {
    const left = uninvoiced.reduce((sum, n) => sum + n, 0) / 100;
    checks.push(
      `ค่างวดเช่าซื้อที่ครบกำหนดในเดือนนี้ ${count(uninvoiced.length)} งวด ยอด ${money(left)} บาท (VAT ${money(calculateVat(left, "included").vatAmount)}) ยังไม่มีใบกำกับภาษีจึงไม่อยู่ในรายงาน ภาษีของเช่าซื้อเกิดเมื่อถึงกำหนดงวดแม้ยังไม่ได้รับเงิน ให้นักบัญชีดูก่อนยื่น`
    );
  }
  if (bills.length > 0) {
    checks.push(
      `บิลขายส่งของเดือนนี้ที่ยังไม่ได้ออกใบกำกับภาษี จึงไม่อยู่ในรายงาน: ${bills.map((b) => b.billNumber).join(", ")} ยอด ${money(sumOf(bills, (b) => billTotals(b).total))} บาท ภาษีของการขายเชื่อเกิดเมื่อส่งรถแม้ยังไม่ได้รับเงิน`
    );
  }

  checks.push(...adjustmentChecks(adjustments, month, context));

  const title = "รายงานภาษีขาย";
  const sheet = vatSheet(context, month.start, {
    title,
    party: "ผู้ซื้อสินค้า/ผู้รับบริการ",
    rows,
    empty: "ไม่มีใบกำกับภาษีขายในเดือนนี้",
  });
  // Right behind the invoices: whoever gets the report sees what was adjusted
  const adjusted = adjustments.length > 0 && adjustmentSheet(context, month, adjustments, invoices.map((i) => Number(i.totalAmount)));
  const others = [adjusted, withheld].filter((s): s is Sheet => Boolean(s));
  return { key: "sales_vat", title, sheets: others.length > 0 ? [{ ...sheet, tab: "ใบกำกับภาษีขาย" }, ...others] : [sheet], checks };
}

// ─── Adjusted amounts ─────────────────────────────────────────────────────────

/** +1,234.50 or -1,234.50: a change always says its direction */
const signed = (n: number) => `${n > 0 ? "+" : ""}${money(n)}`;

const REAL = "ขายหรือรับเงินจริง";

/** Numbers of the invoices, each once, with the amounts that no longer agree */
const differing = (adjustments: AdjustmentOfMonth[]) => new Map(adjustments.filter((a) => a.differs).map((a) => [a.invoiceNumber, a.real]));

function adjustmentChecks(adjustments: AdjustmentOfMonth[], month: ReturnType<typeof monthOf>, { dates }: ReportContext): string[] {
  const checks: string[] = [];
  const differ = [...differing(adjustments)];
  if (differ.length > 0) {
    checks.push(
      `ใบกำกับภาษีที่ปรับแล้วยอดไม่ตรงกับที่${REAL} ${count(differ.length)} ใบ: ${differ.map(([number, real]) => `${number} (จริง ${money(real)})`).join(", ")} ใบเสร็จของลูกค้ายังเป็นยอดที่รับจริง`
    );
  }
  const late = adjustments.filter((a) => dayOf(a.madeAt) >= month.end);
  if (late.length > 0) {
    const last = late.map((a) => a.madeAt).sort((a, b) => b.getTime() - a.getTime())[0]!;
    checks.push(
      `มีการปรับยอดหลังจบเดือนนี้ ${count(late.length)} รายการ ล่าสุดวันที่ ${dates.date(dayOf(last))} ถ้าส่งชุดของเดือนนี้ให้สำนักงานบัญชีไปก่อนหน้านั้นต้องส่งใหม่`
    );
  }
  return checks;
}

/**
 * Every change of the month's invoices, one line each, under the category it was
 * booked to. With it the amounts first made out can always be worked back.
 */
function adjustmentSheet(
  { shop, dates }: ReportContext,
  month: ReturnType<typeof monthOf>,
  adjustments: AdjustmentOfMonth[],
  issued: number[]
): Sheet {
  const changeCells = (rows: AdjustmentOfMonth[]) => [
    signed(sumOf(rows, (a) => a.difference.amount)),
    signed(sumOf(rows, (a) => a.difference.vat)),
    signed(sumOf(rows, (a) => a.difference.total)),
    "",
    "",
  ];
  const categories = [...new Map(adjustments.map((a) => [a.category.id, a.category.name]))];
  const rows = categories.flatMap(([id, name]): Row[] => {
    const own = adjustments.filter((a) => a.category.id === id);
    return [
      { kind: "group", text: `หมวด ${name}` },
      ...own.map((a): Row => ({
        kind: "line",
        cells: [
          `${a.number}\n${dates.date(dayOf(a.madeAt))}`,
          dates.date(dayOf(a.issuedAt)),
          a.invoiceNumber,
          a.customer,
          money(a.before.total),
          money(a.after.total),
          signed(a.difference.amount),
          signed(a.difference.vat),
          signed(a.difference.total),
          money(a.real),
          `${a.reason}\nโดย ${a.by}`,
        ],
      })),
      { kind: "total", label: `รวมหมวด ${name} ${count(own.length)} รายการ`, cells: changeCells(own) },
    ];
  });
  if (categories.length > 1) {
    rows.push({ kind: "total", label: `รวมทุกหมวด ${count(adjustments.length)} รายการ`, cells: changeCells(adjustments) });
  }
  const before = sumOf(issued, (n) => n);
  const change = sumOf(adjustments, (a) => a.difference.total);
  const differ = differing(adjustments).size;
  return {
    title: "รายการปรับยอดใบกำกับภาษีขาย",
    tab: "การปรับยอด",
    period: `เดือนภาษี ${dates.month(month.start)}`,
    heading: [`ชื่อผู้ประกอบการ ${shop.name}`, `เลขประจำตัวผู้เสียภาษี ${shop.tax_id}`],
    orientation: "landscape",
    columns: [
      { label: "เลขที่รายการ / วันที่ปรับ", width: 22 },
      { label: "วันที่", width: 18, group: "ใบกำกับภาษี" },
      { label: "เลขที่", width: 32, group: "ใบกำกับภาษี" },
      { label: "ชื่อผู้ซื้อ", width: 36 },
      { label: "เดิม", width: 22, align: "right", group: "ยอดรวม VAT" },
      { label: "หลังปรับ", width: 22, align: "right", group: "ยอดรวม VAT" },
      { label: "ก่อน VAT", width: 22, align: "right", group: "ส่วนที่ปรับ" },
      { label: "VAT", width: 19, align: "right", group: "ส่วนที่ปรับ" },
      { label: "รวม", width: 22, align: "right", group: "ส่วนที่ปรับ" },
      { label: REAL, width: 22, align: "right" },
      { label: "เหตุผล / ผู้ปรับ", width: 40 },
    ],
    rows,
    empty: "ไม่มีการปรับยอดในเดือนนี้",
    summary: [
      { label: "ยอดรวม VAT ตอนออกใบกำกับ", value: `${money(before)} บาท` },
      { label: "ปรับยอดรวม", value: `${signed(change)} บาท` },
      { label: "ยอดรวม VAT ในรายงานภาษีขาย", value: `${money((satang(before) + satang(change)) / 100)} บาท` },
    ],
    footnotes: [
      "การปรับยอดเปลี่ยนเฉพาะใบกำกับภาษี รายการขาย เงินที่รับ และใบเสร็จรับเงินของลูกค้ายังเป็นยอดเดิม",
      ...(differ > 0 ? [`ใบกำกับภาษี ${count(differ)} ใบในรายการนี้มียอดหลังปรับไม่ตรงกับช่อง ${REAL}`] : []),
    ],
  };
}

/**
 * Tax that finance companies kept back from commissions and promotion fees, and paid
 * in for the shop.
 * It comes off the shop's own income tax, so the accountant matches it with the
 * certificates the companies send.
 */
async function withheldSheet({ shop, dates }: ReportContext, month: ReturnType<typeof monthOf>): Promise<Sheet | null> {
  const payments = await prisma.payment.findMany({
    where: { withheldTax: { gt: 0 }, verified: true, paymentDate: { gte: month.start, lt: month.end } },
    include: {
      sale: { select: { financeCompanyName: true, customer: { select: { name: true } }, invoiceCustomer: { select: buyer } } },
      promotionFee: {
        select: { description: true, customer: { select: buyer }, taxInvoice: { select: { invoiceNumber: true, amount: true, vatAmount: true, ...ADJUSTMENTS } } },
      },
      taxInvoices: { select: { invoiceNumber: true } },
    },
    orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  if (payments.length === 0) return null;
  const figures = payments.map((p) => {
    const earned = settledBy(p);
    const invoice = p.promotionFee?.taxInvoice;
    // Of a promotion fee the VAT is as typed from the company's document, and this may be a part of the fee
    const of = invoice && currentFigures(invoice);
    const vat = of ? Math.round((earned * satang(of.vat)) / satang(of.total)) / 100 : calculateVat(earned / 100, "included").vatAmount;
    return { p, net: (earned - satang(vat)) / 100, vat, withheld: Number(p.withheldTax), received: Number(p.amount) };
  });
  const total = (pick: (f: (typeof figures)[number]) => number) => money(sumOf(figures, pick));
  return {
    title: "ภาษีที่ถูกหัก ณ ที่จ่าย",
    tab: "ถูกหัก ณ ที่จ่าย",
    period: `เดือนภาษี ${dates.month(month.start)}`,
    heading: [`ชื่อผู้ประกอบการ ${shop.name}`, `เลขประจำตัวผู้เสียภาษี ${shop.tax_id}`],
    orientation: "landscape",
    columns: [
      { label: "วันที่รับเงิน", width: 21 },
      { label: "ผู้หักภาษี", width: 50 },
      { label: "เลขประจำตัวผู้เสียภาษี", width: 30 },
      { label: "ค่าคอมจากการขายให้ / รายการ", width: 46 },
      { label: "เลขที่ใบกำกับภาษี", width: 33 },
      { label: "ก่อน VAT", width: 24, align: "right" },
      { label: "VAT", width: 21, align: "right" },
      { label: "ภาษีที่ถูกหัก", width: 24, align: "right" },
      { label: "เข้าบัญชีจริง", width: 25, align: "right" },
    ],
    rows: [
      ...figures.map(({ p, net, vat, withheld, received }): Row => {
        const fee = p.promotionFee;
        const company = fee?.customer ?? p.sale?.invoiceCustomer;
        return {
          kind: "line",
          cells: [
            dates.date(p.paymentDate),
            company?.name ?? p.sale?.financeCompanyName ?? UNKNOWN,
            company ? buyerCells(company)[0] : UNKNOWN,
            fee?.description ?? p.sale?.customer.name ?? UNKNOWN,
            (fee?.taxInvoice ? [fee.taxInvoice] : p.taxInvoices).map((t) => t.invoiceNumber).join(", ") || UNKNOWN,
            money(net),
            money(vat),
            money(withheld),
            money(received),
          ],
        };
      }),
      {
        kind: "total",
        label: `รวม ${count(payments.length)} รายการ`,
        cells: [total((f) => f.net), total((f) => f.vat), total((f) => f.withheld), total((f) => f.received)],
      },
    ],
    empty: "ไม่มีภาษีที่ถูกหักในเดือนนี้",
    footnotes: ["ให้ตรวจกับหนังสือรับรองการหักภาษี ณ ที่จ่ายที่ได้จากบริษัทไฟแนนซ์"],
  };
}

// ─── Purchase VAT ─────────────────────────────────────────────────────────────

interface PurchaseDocument extends Figures {
  number: string | null;
  /** On the document */
  date: Date | null;
  /** When the shop got it. The report lists them in this order. */
  received: Date;
  /** When it was entered and checked */
  recorded: Date;
  supplier: string;
  taxId: string | null;
  branch: string | null;
}

/** Paper VAT returns are due on this day of the following month. */
const FILING_DAY = 15;

/**
 * The month a document is claimed in: its own, or, when it was recorded after
 * that month's return was due, the month it was recorded. So a month that was
 * filed doesn't change any more, and a late invoice isn't lost.
 */
function taxMonthOf({ date, received, recorded }: PurchaseDocument): Date {
  const own = monthOf(date ?? received);
  const due = new Date(own.end.getTime());
  due.setUTCDate(FILING_DAY);
  return recorded <= due ? own.start : monthOf(recorded).start;
}

/** Every purchase tax invoice of that month: those that came with goods, and those of scanned motorcycles. */
async function purchaseInvoicesOf(month: ReturnType<typeof monthOf>): Promise<PurchaseDocument[]> {
  const days = { gte: month.start, lt: month.end };
  const [notes, invoices] = await Promise.all([
    prisma.deliveryNote.findMany({
      where: {
        status: "verified",
        // A scanned note is a delivery note, not a tax invoice
        bikeScan: false,
        vatAmount: { gt: 0 },
        OR: [{ documentDate: days }, { documentDate: null, receivedDate: days }, { verifiedAt: asMoments(month) }],
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
    prisma.purchaseInvoice.findMany({
      where: { status: "confirmed", vatAmount: { gt: 0 }, OR: [{ invoiceDate: days }, { confirmedAt: asMoments(month) }] },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const documents = [
    ...notes.map((n) => ({
      number: n.supplierDocNumber,
      date: n.documentDate,
      received: n.receivedDate,
      recorded: n.verifiedAt ? dayOf(n.verifiedAt) : n.receivedDate,
      supplier: n.supplierName,
      taxId: n.supplierTaxId,
      branch: n.supplierBranch,
      net: Number(n.subtotal ?? 0),
      vat: Number(n.vatAmount),
    })),
    ...invoices.map((i) => {
      const recorded = dayOf(i.confirmedAt ?? i.createdAt);
      return {
        number: i.invoiceNumber,
        date: i.invoiceDate,
        received: recorded,
        recorded,
        supplier: i.supplierName,
        taxId: i.supplierTaxId,
        branch: i.supplierBranch,
        net: Number(i.subtotal),
        vat: Number(i.vatAmount),
      };
    }),
  ];
  return documents
    .filter((d) => taxMonthOf(d).getTime() === month.start.getTime())
    .sort((a, b) => a.received.getTime() - b.received.getTime());
}

/** Whole months from the month of the invoice to the tax month it is claimed in. */
const monthsLate = (date: Date, month: Date) =>
  (month.getUTCFullYear() - date.getUTCFullYear()) * 12 + month.getUTCMonth() - date.getUTCMonth();

/** Purchase VAT can be claimed up to six months after the invoice's own month. */
const CLAIM_WITHIN_MONTHS = 6;

export async function purchaseVat(context: ReportContext): Promise<Report> {
  const { period, dates } = context;
  const month = monthOf(period.to);
  const [documents, unpriced] = await Promise.all([
    purchaseInvoicesOf(month),
    prisma.deliveryNoteBike.count({
      where: {
        deliveryNote: { status: "verified", receivedDate: { lt: month.end } },
        motorcycle: { purchaseInvoiceItems: { none: { purchaseInvoice: { status: "confirmed" } } } },
      },
    }),
  ]);

  const rows = documents.map((doc, i): Row => {
    const late = doc.date ? monthsLate(doc.date, month.start) : 0;
    return {
      kind: "line",
      cells: [
        count(i + 1),
        dates.date(doc.date),
        doc.number ?? UNKNOWN,
        doc.supplier,
        doc.taxId ?? UNKNOWN,
        doc.branch ?? UNKNOWN,
        money(doc.net),
        money(doc.vat),
        money((satang(doc.net) + satang(doc.vat)) / 100),
        late === 0 ? "" : `ใบกำกับเดือน ${dates.month(doc.date!)}`,
      ],
    };
  });
  if (documents.length > 0) {
    rows.push({ kind: "total", label: `รวม ${count(documents.length)} ใบ`, cells: [...totalCells(documents), ""] });
  }

  const checks: string[] = [];
  const nameOf = (doc: PurchaseDocument) => doc.number ?? `ของ ${doc.supplier} รับ ${dates.date(doc.received)}`;
  const listed = (docs: PurchaseDocument[]) => docs.map(nameOf).join(", ");
  const incomplete = documents.filter((d) => !d.number || !d.date || !d.taxId || !d.branch);
  if (incomplete.length > 0) {
    checks.push(`ใบกำกับภาษีซื้อที่ข้อมูลยังไม่ครบ (เลขที่ วันที่ เลขผู้เสียภาษี หรือสาขาของผู้ขาย): ${listed(incomplete)}`);
  }
  const earlier = documents.filter((d) => d.date && monthsLate(d.date, month.start) > 0);
  if (earlier.length > 0) {
    checks.push(`ใบกำกับของเดือนก่อนที่บันทึกหลังวันที่ ${FILING_DAY} จึงมาอยู่เดือนนี้ ถ้าเคยยื่นไปแล้วต้องไม่ยื่นซ้ำ: ${listed(earlier)}`);
  }
  const tooLate = documents.filter((d) => d.date && monthsLate(d.date, month.start) > CLAIM_WITHIN_MONTHS);
  if (tooLate.length > 0) {
    checks.push(`ใบกำกับภาษีซื้อที่ออกเกิน ${CLAIM_WITHIN_MONTHS} เดือนแล้ว ให้นักบัญชีดูว่ายังใช้ได้หรือไม่: ${listed(tooLate)}`);
  }
  if (unpriced > 0) checks.push(`รถ ${count(unpriced)} คันที่รับเข้าแล้วยังไม่มีใบกำกับภาษีซื้อที่ยืนยัน จึงไม่อยู่ในรายงาน`);
  checks.push("รายงานนี้มีเฉพาะใบกำกับภาษีซื้อที่บันทึกในระบบ ใบกำกับของค่าใช้จ่ายอื่นหรือของระบบอะไหล่ต้องรวมเอง");

  const title = "รายงานภาษีซื้อ";
  const sheet = vatSheet(context, month.start, {
    title,
    party: "ผู้ขายสินค้า/ผู้ให้บริการ",
    rows,
    empty: "ไม่มีใบกำกับภาษีซื้อในเดือนนี้",
  });
  return { key: "purchase_vat", title, sheets: [sheet], checks };
}
