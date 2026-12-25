import { BILL_AND_DEPOSIT, documentOf, payerNameOf } from "../../lib/payment-owner.js";
import { prisma } from "../../lib/prisma.js";
import { NOT_HELD, effectivePurpose, settledBy } from "../../lib/sale-receivables.js";
import { CASH_CATEGORIES, categoryOf } from "../cash-drawer/categories.js";
import { getDrawerDay, listCounts, type DrawerDay } from "../cash-drawer/cash-drawer.service.js";
import { PAYMENT_LINES, type StatementLine } from "../cash-drawer/statement.js";
import { satang, sumOf } from "../finance/money.js";
import { bikesSold, type SoldBike } from "./bikes-sold.js";
import { count, dayAfter, longDate, money, monthOf, periodText, shortDate } from "./format.js";
import { visible, type Period, type Report, type ReportContext, type Row, type Sheet } from "./report.js";

// The shop's daily sheet: income on the left, expenses on the right, the cash of
// the day below. Everything about the drawer comes from the cash drawer module.
//
// The drawer holds cash only. The shop's sheet also lists what customers
// transferred, as income, and puts the same amount under "into the bank", so the
// cash still comes out right. This report does the same.

const TITLE = "รายงานเงินสดประจำวัน";
const SUMMARY = "สรุป";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

const contractFields = { contractNumber: true, customer: { select: { name: true } } } as const;

/** Money customers transferred. Only once approved: a finance payout is on record before it arrives. */
async function transfersIn({ from, to }: Period) {
  const payments = await prisma.payment.findMany({
    // Money out of a deposit is no new money: it came in with the deposit
    where: { paymentChannel: { notIn: ["cash", "deposit"] }, verified: true, paymentDate: { gte: from, lte: to } },
    include: {
      sale: { include: { customer: { select: { name: true } } } },
      addon: { select: { name: true } },
      contract: { select: contractFields },
      installment: { select: { installmentNumber: true, contract: { select: contractFields } } },
      ...BILL_AND_DEPOSIT,
    },
    orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  return payments.map((p) => ({
    date: p.paymentDate,
    purpose: effectivePurpose(p, p.sale),
    amount: Number(p.amount),
    /** With the tax withheld from it, which is the shop's too */
    earned: settledBy(p) / 100,
    document: documentOf(p) ?? "-",
    customer: payerNameOf(p),
    detail: p.addon?.name ?? (p.installment ? `งวดที่ ${p.installment.installmentNumber}` : null),
  }));
}
type Transfer = Awaited<ReturnType<typeof transfersIn>>[number];

// ─── Summary sheet ────────────────────────────────────────────────────────────

interface Line {
  label: string;
  amount: number;
}

/** Lines that are on the sheet every day, also at 0, so that each keeps its place. */
const ALWAYS_IN = [
  "motorcycle",
  "down_payment",
  "installment",
  "late_fee",
  "addon",
  ...CASH_CATEGORIES.filter((c) => c.direction === "cash_in" && !c.transferOnly).map((c) => c.key),
];
const ALWAYS_OUT = CASH_CATEGORIES.filter((c) => c.direction === "cash_out" && !c.transferOnly && !c.fromDeposits).map((c) => c.key);
const labelOf = (key: string) => PAYMENT_LINES[key as keyof typeof PAYMENT_LINES] ?? categoryOf(key)?.label ?? key;

/** What reached the bank without passing through the drawer. */
const transferredIn = ({ statement }: DrawerDay, transfers: Transfer[]) =>
  sumOf([...transfers.map((t) => t.amount), statement.parts_transfer], (n) => n);

function linesOf(always: string[], moved: Array<Pick<StatementLine, "key" | "label" | "amount">>): Line[] {
  const keys = [...new Set([...always, ...moved.map((m) => m.key)])];
  return keys.map((key) => {
    const rows = moved.filter((m) => m.key === key);
    return { label: rows[0]?.label ?? labelOf(key), amount: sumOf(rows, (r) => r.amount) };
  });
}

/** Refunds and deposits are the customer's own money and transfers only move it: none is an expense of the shop. */
const isExpense = ({ key }: { key: string }) => {
  const category = categoryOf(key);
  return key !== "customer_refund" && key !== "payment_returned" && !category?.transferOnly && !category?.fromDeposits;
};

/** What the shop earned on a sale beside the price: commissions that arrived, and deposits it kept. */
interface Extras {
  commission: number;
  kept: number;
}

function summarySheet(
  drawer: DrawerDay,
  transfers: Transfer[],
  sold: SoldBike[],
  returned: SoldBike[],
  extras: Extras,
  period: string,
  { seesCost }: ReportContext
): Sheet {
  const { statement, counted, difference, status } = drawer;
  const income = [
    { label: "ยอดยกมา", amount: statement.opening },
    ...linesOf(ALWAYS_IN, [
      ...statement.money_in,
      ...transfers.map((t) => ({ key: t.purpose, label: labelOf(t.purpose), amount: t.amount })),
      { key: "parts_sales", label: labelOf("parts_sales"), amount: statement.parts_transfer },
    ]),
  ];
  const expenses = linesOf(ALWAYS_OUT, statement.money_out.filter((l) => l.key !== "bank_deposit"));
  const deposited = sumOf(statement.money_out.filter((l) => l.key === "bank_deposit"), (l) => l.amount);
  expenses.push({ label: "เข้าธนาคาร (นำฝากและลูกค้าโอน)", amount: sumOf([deposited, transferredIn(drawer, transfers)], (n) => n) });

  const soldProfit = sumOf(sold, (b) => b.profit);
  const returnedProfit = sumOf(returned, (b) => b.profit);
  const spent = sumOf(statement.money_out.filter(isExpense), (l) => l.amount);
  const netProfit = sumOf([soldProfit, extras.commission, extras.kept, -returnedProfit, -spent], (n) => n);

  const left = [...(seesCost ? [{ label: "กำไรจากการขายรถ", amount: null }] : []), ...income];
  const rows = Array.from({ length: Math.max(left.length, expenses.length) }, (_, i): Row => {
    const [inLine, outLine] = [left[i], expenses[i]];
    return {
      kind: "line",
      cells: [
        inLine?.label ?? "",
        inLine && inLine.amount !== null ? money(inLine.amount) : "",
        ...(seesCost ? [i === 0 ? money(soldProfit) : ""] : []),
        outLine?.label ?? "",
        outLine ? money(outLine.amount) : "",
      ],
    };
  });
  rows.push({
    kind: "total",
    label: "รวม",
    cells: [
      money(sumOf(income, (l) => l.amount)),
      ...(seesCost ? [money(soldProfit)] : []),
      "",
      money(sumOf(expenses, (l) => l.amount)),
    ],
  });

  const baht = (n: number) => `${money(n)} บาท`;
  const STATUS = { open: "ยังไม่ได้นับ", submitted: "นับแล้ว รออนุมัติ", approved: "นับและอนุมัติแล้ว" };
  return {
    title: TITLE,
    tab: SUMMARY,
    period,
    orientation: "portrait",
    columns: visible([
      { label: "รายการ", width: 50, group: "รายได้" },
      { label: "จำนวนเงิน", width: 26, align: "right", group: "รายได้" },
      seesCost && { label: "กำไร", width: 26, align: "right", group: "รายได้" },
      { label: "รายการ", width: 58, group: "รายจ่าย" },
      { label: "จำนวนเงิน", width: 26, align: "right", group: "รายจ่าย" },
    ]),
    rows,
    empty: "",
    summary: [
      ...(seesCost ? [{ label: "กำไรสุทธิขั้นต้นประจำวัน", value: baht(netProfit) }] : []),
      ...(seesCost && extras.commission > 0 ? [{ label: "รวมค่าคอมมิชชันที่ได้รับ", value: baht(extras.commission) }] : []),
      ...(seesCost && extras.kept > 0 ? [{ label: "รวมมัดจำที่ร้านเก็บไว้", value: baht(extras.kept) }] : []),
      ...(seesCost && returned.length > 0 ? [{ label: "หักกำไรคืนรถ", value: baht(returnedProfit) }] : []),
      { label: "เงินสดประจำวัน", value: baht(statement.expected) },
      ...(counted === null ? [] : [{ label: "เงินสดที่นับได้", value: baht(counted) }]),
      ...(difference ? [{ label: difference > 0 ? "เงินเกิน" : "เงินขาด", value: baht(Math.abs(difference)) }] : []),
      { label: "การนับเงิน", value: STATUS[status] },
    ],
    footnotes: [
      "เงินที่ลูกค้าโอนลงทั้งเป็นรายได้และเข้าธนาคาร จึงไม่เปลี่ยนเงินสดในเก๊ะ",
      ...(seesCost ? ["กำไรขั้นต้น = ราคาขายรถรวม VAT หักราคาทุนรวม VAT บวกค่าคอมมิชชันและมัดจำที่ร้านเก็บไว้ หักรายจ่าย ไม่นับเงินเข้าธนาคาร เงินมัดจำและเงินฝากของลูกค้า และเงินคืนลูกค้า และยังไม่ได้หักทุนของแถม"] : []),
    ],
  };
}

// ─── Detail sheets ────────────────────────────────────────────────────────────

function soldSheet(sold: SoldBike[], period: string, { buddhist, seesCost }: ReportContext): Sheet {
  const rows = sold.map(
    (bike, i): Row => ({
      kind: "line",
      cells: [
        count(i + 1),
        bike.contract ?? "-",
        shortDate(bike.day, buddhist),
        bike.engine ?? "-",
        bike.invoice ?? "-",
        bike.kind,
        money(bike.price),
        money(bike.paid),
        money((satang(bike.price) - satang(bike.paid)) / 100),
      ],
    })
  );
  if (sold.length > 0) {
    const total = (pick: (b: SoldBike) => number) => money(sumOf(sold, pick));
    rows.push({
      kind: "total",
      label: `ขาย ${count(sold.length)} คัน`,
      cells: [total((b) => b.price), total((b) => b.paid), total((b) => (satang(b.price) - satang(b.paid)) / 100)],
    });
  }
  return {
    title: "รายงานการขายรถทุกประเภทการขาย",
    tab: "รถที่ขาย",
    period,
    orientation: "portrait",
    columns: [
      { label: "ลำดับ", width: 11, align: "right" },
      { label: "เลขบัญชี", width: 26 },
      { label: "วันที่", width: 18 },
      { label: "หมายเลขเครื่อง", width: 28 },
      { label: "ใบกำกับภาษี", width: 31 },
      { label: "ประเภท", width: 18 },
      { label: "ราคาขาย", width: 20, align: "right" },
      { label: "ดาวน์/ชำระ", width: 19, align: "right" },
      { label: "คงเหลือ", width: 20, align: "right" },
    ],
    rows,
    empty: "ไม่มีการขายรถในวันนี้",
    summary: seesCost && sold.length > 0 ? [{ label: "กำไรเบื้องต้น", value: `${money(sumOf(sold, (b) => b.profit))} บาท` }] : [],
  };
}

interface Detail {
  document: string;
  date: Date;
  what: string;
  how: string;
  amount: number;
}

function detailSheet(side: "รายได้" | "รายจ่าย", details: Detail[], period: string, buddhist: boolean): Sheet {
  const rows = details.map(
    (d): Row => ({ kind: "line", cells: [d.document, shortDate(d.date, buddhist), d.what, d.how, money(d.amount)] })
  );
  if (details.length > 0) {
    rows.push({
      kind: "total",
      label: `รวม ${count(details.length)} รายการ`,
      cells: [money(sumOf(details, (d) => d.amount))],
    });
  }
  return {
    title: `รายละเอียด${side}ประจำวัน`,
    tab: side,
    period,
    orientation: "portrait",
    columns: [
      { label: "เอกสาร", width: 32 },
      { label: "วันที่", width: 20 },
      { label: "รายการ", width: 86 },
      { label: "เงินสด/โอน", width: 22 },
      { label: "จำนวนเงิน", width: 28, align: "right" },
    ],
    rows,
    empty: `ไม่มี${side}ในวันนี้`,
  };
}

function incomeDetails({ payments, entries }: DrawerDay, transfers: Transfer[]): Detail[] {
  const what = (purpose: Transfer["purpose"], detail: string | null, customer: string | null) =>
    [labelOf(purpose), detail, customer].filter(Boolean).join(" · ");
  return [
    ...payments.map((p) => ({
      document: p.document ?? "-",
      date: day(p.payment_date),
      what: what(p.purpose, p.item ?? (p.installment_number ? `งวดที่ ${p.installment_number}` : null), p.customer_name),
      how: "เงินสด",
      amount: p.amount,
    })),
    ...transfers.map((t) => ({
      document: t.document,
      date: t.date,
      what: what(t.purpose, t.detail, t.customer),
      how: "โอน",
      amount: t.amount,
    })),
    ...entries
      .filter((e) => e.direction === "cash_in")
      .flatMap((e) => {
        const line = { document: e.doc_number, date: day(e.date), what: entryText(e) };
        return [
          { ...line, how: "เงินสด", amount: e.amount },
          { ...line, how: "โอน", amount: e.transfer_amount },
        ].filter((d) => d.amount > 0);
      }),
  ];
}

const entryText = (e: DrawerDay["entries"][number]) =>
  [e.category_label, e.description, e.reference].filter(Boolean).join(" · ");

/** Adds up to the expenses on the summary, so also has what no document of its own stands for. */
function expenseDetails(drawer: DrawerDay, transfers: Transfer[]): Detail[] {
  const { date, entries, statement } = drawer;
  const returned = statement.money_out.filter((l) => l.key === "payment_returned");
  return [
    ...entries
      .filter((e) => e.direction === "cash_out")
      .map((e) => ({ document: e.doc_number, date: day(e.date), what: entryText(e), how: "เงินสด", amount: e.amount })),
    ...returned.map((l) => ({ document: "-", date: day(date), what: l.label, how: "เงินสด", amount: l.amount })),
    { document: "-", date: day(date), what: "เข้าธนาคาร · เงินที่ลูกค้าโอน", how: "โอน", amount: transferredIn(drawer, transfers) },
  ].filter((d) => d.amount > 0);
}

// ─── A month ──────────────────────────────────────────────────────────────────

/** For a monthly set: one line per count instead of four sheets per day. */
async function monthSheet({ from, to }: Period, buddhist: boolean): Promise<Sheet> {
  const counts = [];
  for (let month = monthOf(from).start; month <= to; month = monthOf(month).end) {
    counts.push(...(await listCounts(month.toISOString().slice(0, 7))).data.counts);
  }
  const rows = counts
    .filter((c) => !c.is_start && c.status !== "returned" && day(c.date) >= from && day(c.date) <= to)
    .sort((a, b) => a.date.localeCompare(b.date));
  const lines = rows.map(
    (c): Row => ({
      kind: "line",
      cells: [
        shortDate(day(c.date), buddhist),
        ...[c.opening, c.total_in, c.total_out, c.expected, c.counted, c.difference].map(money),
        c.status === "approved" ? "" : "รออนุมัติ",
      ],
    })
  );
  if (rows.length > 0) {
    lines.push({
      kind: "total",
      label: `รวม ${count(rows.length)} วัน`,
      cells: [
        money(sumOf(rows, (c) => c.total_in)),
        money(sumOf(rows, (c) => c.total_out)),
        "",
        "",
        money(sumOf(rows, (c) => c.difference)),
        "",
      ],
    });
  }
  return {
    title: "รายงานเงินสดรายวัน",
    period: periodText({ from, to }, buddhist),
    orientation: "portrait",
    columns: [
      { label: "วันที่นับ", width: 22 },
      { label: "ยกมา", width: 24, align: "right" },
      { label: "เงินเข้า", width: 24, align: "right" },
      { label: "เงินออก", width: 24, align: "right" },
      { label: "ควรมี", width: 24, align: "right" },
      { label: "นับได้", width: 24, align: "right" },
      { label: "เกิน/ขาด", width: 22, align: "right" },
      { label: "หมายเหตุ", width: 20 },
    ],
    rows: lines,
    empty: "ไม่มีการนับเงินในเก๊ะในช่วงนี้",
  };
}

// ─── Report ───────────────────────────────────────────────────────────────────

export async function dailyCashFlow(context: ReportContext): Promise<Report> {
  const { period, buddhist } = context;
  const report = (sheets: Sheet[], checks: string[] = []): Report => ({ key: "daily_cash_flow", title: TITLE, sheets, checks });
  if (period.from < period.to) return report([await monthSheet(period, buddhist)]);

  const date = period.to;
  const [drawer, { sold, returned, checks }] = await Promise.all([getDrawerDay(date), bikesSold(date, context.seesCost)]);
  const covered = periodText(period, buddhist);
  if (!drawer) {
    const why = "วันนี้ไม่มีการนับเงินในเก๊ะ: ยังไม่เคยเริ่มนับเงินในระบบ หรือยอดไปรวมกับการนับครั้งถัดไป";
    const missing: Sheet = { title: TITLE, tab: SUMMARY, period: covered, orientation: "portrait", columns: [{ label: "รายการ", width: 1 }], rows: [], empty: why };
    return report([missing, soldSheet(sold, covered, context)], [why, ...checks]);
  }

  // Days nobody counted are part of the next count
  const since = day(drawer.since);
  const from = since < date ? dayAfter(since) : date;
  if (from < date) {
    checks.push(`ยอดเงินรวมตั้งแต่ ${longDate(from, buddhist)} เพราะไม่ได้นับเงินในวันก่อนหน้า ส่วนการขายรถและกำไรเป็นของวันนี้วันเดียว`);
  }
  const waiting = sumOf([...drawer.statement.money_in, ...drawer.statement.money_out], (l) => l.pending);
  if (waiting > 0) checks.push(`มีรายการรออนุมัติรวม ${money(waiting)} บาทอยู่ในยอดนี้แล้ว`);

  const refunded = drawer.statement.money_out.some((l) => l.key === "customer_refund");
  const [transfers, ofCancelled, payouts] = await Promise.all([
    transfersIn({ from, to: date }),
    prisma.payment.findMany({
      where: {
        id: { in: drawer.payments.map((p) => p.id) },
        AND: [NOT_HELD, { OR: [{ sale: { status: "cancelled" } }, { wholesaleBill: { status: "cancelled" } }] }],
      },
      select: { amount: true },
    }),
    // Of deposits, without the drawer: kept by the shop, or sent back by bank transfer
    prisma.depositPayout.findMany({
      where: { cashEntryId: null, status: "approved", paidOn: { gte: from, lte: date } },
      select: { kind: true, channel: true, amount: true },
    }),
  ]);
  const extras: Extras = {
    commission: sumOf(
      [...transfers.map((t) => ({ ...t, amount: t.earned })), ...drawer.payments].filter((p) => p.purpose === "commission"),
      (p) => p.amount
    ),
    kept: sumOf(payouts.filter((p) => p.kind === "kept"), (p) => p.amount),
  };
  const sentBack = sumOf(payouts.filter((p) => p.channel === "bank_transfer"), (p) => p.amount);
  if (sentBack > 0) {
    checks.push(`โอนเงินมัดจำหรือเงินฝากของลูกค้าออก ${money(sentBack)} บาท ไม่ผ่านเก๊ะ จึงไม่อยู่ในรายจ่าย`);
  }
  if (ofCancelled.length > 0 && !refunded) {
    checks.push(
      `เงินสดของการขายที่ยกเลิกแล้ว ${money(sumOf(ofCancelled, (p) => p.amount))} บาทยังนับอยู่ในเก๊ะ ถ้าคืนลูกค้าแล้ว ให้บันทึกเงินออกเป็น "คืนเงินลูกค้า"`
    );
  }
  return report(
    [
      summarySheet(drawer, transfers, sold, returned, extras, covered, context),
      soldSheet(sold, covered, context),
      detailSheet("รายได้", incomeDetails(drawer, transfers), covered, buddhist),
      detailSheet("รายจ่าย", expenseDetails(drawer, transfers), covered, buddhist),
    ],
    checks
  );
}
