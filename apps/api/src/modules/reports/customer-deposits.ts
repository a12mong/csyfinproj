import type { Prisma } from "@prisma/client";
import { BIKE_FIELDS, type BikeFields } from "../../lib/bike.js";
import { prisma } from "../../lib/prisma.js";
import { DEPOSIT_LABELS, ledgerInclude, payoutStatus } from "../deposits/ledger.js";
import { sumOf } from "../finance/money.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/receipt-of.js";
import { count, longDate, money, periodText, shortDate } from "./format.js";
import { bikeColumns, bikeOnReport, type Report, type ReportContext, type Row, type Sheet } from "./report.js";

// Money customers left with the shop. It is a debt of the shop until it pays for
// a motorcycle, goes back, is paid on, or the shop keeps it, so whoever does the
// books needs each of those apart. As in the deposits themselves, entries that
// wait for approval count, because the money has moved, and rejected ones do not.

const TITLE = "รายงานมัดจำและเงินฝาก";

const bike = { select: BIKE_FIELDS } as const;
const include = {
  customer: { select: { name: true } },
  motorcycle: bike,
  sale: { select: { motorcycle: bike } },
  payments: { include: { ...RECEIPT_OF_PAYMENT, wholesaleBill: { select: { billNumber: true } }, sale: { select: { motorcycle: bike } } } },
  payouts: ledgerInclude.payouts,
} satisfies Prisma.CustomerDepositInclude;
type Deposit = Prisma.CustomerDepositGetPayload<{ include: typeof include }>;

type Way = "received" | "used" | "refund" | "fee_paid" | "kept";
/** The columns of the movements, each with its words in the summary. */
const WAYS: Array<{ way: Way; column: string; summary: string }> = [
  { way: "received", column: "รับฝาก", summary: "รับฝาก" },
  { way: "used", column: "หักค่ารถ", summary: "หักเป็นค่ารถ" },
  { way: "refund", column: "คืนลูกค้า", summary: "คืนลูกค้า" },
  { way: "fee_paid", column: "จ่ายค่าโอน", summary: "จ่ายค่าโอนเล่ม" },
  { way: "kept", column: "ริบ", summary: "ริบเป็นรายได้ร้าน" },
];

interface Movement {
  way: Way;
  day: Date;
  at: Date;
  amount: number;
  document: string;
  detail: string;
  /** The one the money was left for, or went to */
  bike: BikeFields | null;
  waiting: boolean;
}

const bikeOf = (d: Deposit) => d.motorcycle ?? d.sale?.motorcycle ?? null;

/** What the deposit is for, with what the customer is waiting for while there is no motorcycle */
const purposeOf = (d: Deposit) => [DEPOSIT_LABELS[d.kind], !bikeOf(d) && d.wanted].filter(Boolean).join(": ");

function movementsOf(d: Deposit): Movement[] {
  return [
    ...d.payments
      .filter((p) => !p.rejectedAt)
      .map((p): Movement => {
        const isUse = p.paymentChannel === "deposit";
        return {
          way: isUse ? "used" : "received",
          day: p.paymentDate,
          at: p.createdAt,
          amount: Number(p.amount),
          document: (isUse && p.wholesaleBill?.billNumber) || receiptOf(p)?.receipt_number || "-",
          detail: isUse ? (p.sale ? "ค่ารถ" : "บิลขายส่ง") : purposeOf(d),
          bike: isUse ? (p.sale?.motorcycle ?? null) : bikeOf(d),
          waiting: !p.verified,
        };
      }),
    ...d.payouts
      .filter((p) => payoutStatus(p) !== "rejected")
      .map(
        (p): Movement => ({
          way: p.kind,
          day: p.paidOn,
          at: p.createdAt,
          amount: Number(p.amount),
          document: p.cashEntry?.docNumber ?? "-",
          detail: p.notes ?? "",
          bike: bikeOf(d),
          waiting: payoutStatus(p) === "pending",
        })
      ),
  ];
}

const totalOf = (movements: Movement[], way: Way) => sumOf(movements.filter((m) => m.way === way), (m) => m.amount);
/** What the shop still holds after these movements */
const heldAfter = (movements: Movement[]) => sumOf(movements, (m) => (m.way === "received" ? m.amount : -m.amount));

export async function customerDeposits({ period, buddhist }: ReportContext): Promise<Report> {
  const deposits = await prisma.customerDeposit.findMany({
    // Closed before the period: nothing of it moved since. One closed later may have been open then
    where: { payments: { some: { paymentDate: { lte: period.to } } } },
    include,
    orderBy: { depositNumber: "asc" },
  });
  const all = deposits.map((deposit) => ({
    deposit,
    movements: movementsOf(deposit).filter((m) => m.day <= period.to),
  }));
  const before = all.flatMap(({ movements }) => movements.filter((m) => m.day < period.from));
  const during = all
    .flatMap(({ deposit, movements }) => movements.filter((m) => m.day >= period.from).map((movement) => ({ deposit, movement })))
    .sort((a, b) => a.movement.day.getTime() - b.movement.day.getTime() || a.movement.at.getTime() - b.movement.at.getTime());
  const moved = during.map((m) => m.movement);
  const opening = heldAfter(before);
  const closing = sumOf([opening, heldAfter(moved)], (n) => n);

  const rows = during.map(
    ({ deposit, movement }): Row => ({
      kind: "line",
      cells: [
        shortDate(movement.day, buddhist),
        deposit.depositNumber,
        deposit.customer.name,
        movement.detail,
        ...bikeOnReport(movement.bike),
        movement.document,
        ...WAYS.map(({ way }) => (way === movement.way ? money(movement.amount) : "")),
      ],
    })
  );
  if (rows.length > 0) {
    rows.push({ kind: "total", label: `รวม ${count(rows.length)} รายการ`, cells: WAYS.map(({ way }) => money(totalOf(moved, way))) });
  }

  const held = all
    .map(({ deposit, movements }) => ({ deposit, movements, balance: heldAfter(movements) }))
    .filter(({ balance }) => balance > 0);
  const heldRows = held.map(({ deposit, movements, balance }): Row => {
    const first = movements.find((m) => m.way === "received");
    const received = totalOf(movements, "received");
    return {
      kind: "line",
      cells: [
        deposit.depositNumber,
        shortDate(first?.day, buddhist),
        deposit.customer.name,
        purposeOf(deposit),
        ...bikeOnReport(bikeOf(deposit)),
        money(received),
        money((Math.round(received * 100) - Math.round(balance * 100)) / 100),
        money(balance),
      ],
    };
  });
  if (held.length > 0) {
    heldRows.push({ kind: "total", label: `รวม ${count(held.length)} รายการ`, cells: [money(sumOf(held, (h) => h.balance))] });
  }

  const amount = { width: 16, align: "right" as const };
  const sheets: Sheet[] = [
    {
      title: `${TITLE}: เคลื่อนไหว`,
      tab: "เคลื่อนไหว",
      period: periodText(period, buddhist),
      orientation: "landscape",
      columns: [
        { label: "วันที่", width: 15.5 },
        { label: "เลขที่", width: 19 },
        { label: "ลูกค้า", width: 25.5 },
        { label: "รายละเอียด", width: 24 },
        ...bikeColumns(28, 14, 31, 22),
        { label: "เอกสาร", width: 18 },
        ...WAYS.map(({ column }) => ({ ...amount, label: column })),
      ],
      rows,
      empty: "ไม่มีการรับหรือจ่ายเงินฝากในช่วงนี้",
      summary: [
        { label: "ยกมา", value: `${money(opening)} บาท` },
        ...WAYS.map(({ way, summary }) => ({ label: summary, value: `${money(totalOf(moved, way))} บาท` })),
        { label: "ร้านยังถืออยู่", value: `${money(closing)} บาท` },
      ],
      footnotes: ["เงินฝากเป็นของลูกค้า ยังไม่ใช่รายได้ จนกว่าจะหักเป็นค่ารถหรือร้านริบ"],
    },
    {
      title: `${TITLE}: คงเหลือ`,
      tab: "คงเหลือ",
      period: `ณ วันที่ ${longDate(period.to, buddhist)}`,
      orientation: "landscape",
      columns: [
        { label: "เลขที่", width: 19 },
        { label: "วันที่รับ", width: 15.5 },
        { label: "ลูกค้า", width: 42 },
        { label: "สำหรับ", width: 34 },
        ...bikeColumns(40, 18, 34, 25),
        { label: "รับฝาก", width: 17, align: "right" },
        { label: "ใช้หรือจ่ายแล้ว", width: 17, align: "right" },
        { label: "คงเหลือ", width: 17, align: "right" },
      ],
      rows: heldRows,
      empty: "ร้านไม่ได้ถือเงินฝากของลูกค้า ณ วันนี้",
    },
  ];

  const waiting = moved.filter((m) => m.waiting);
  const checks =
    waiting.length > 0
      ? [`มี ${count(waiting.length)} รายการที่ยังรออนุมัติ รวม ${money(sumOf(waiting, (m) => m.amount))} บาท นับอยู่ในรายงานนี้แล้ว`]
      : [];
  return { key: "customer_deposits", title: TITLE, sheets, checks };
}
