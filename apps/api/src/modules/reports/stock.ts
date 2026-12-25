import { prisma } from "../../lib/prisma.js";
import { calculateVat } from "../../lib/vat.js";
import { satang, sumOf } from "../finance/money.js";
import { count, dayBefore, longDate, money, monthOf, periodText, shortDate } from "./format.js";
import { visible, type Report, type ReportContext, type Row, type Sheet } from "./report.js";
import {
  bikeEvents,
  bikeInvoices,
  bikesInStockSince,
  inOrder,
  liveSaleOf,
  modelKey,
  partEvents,
  receiptOf,
  stockAt,
  stockedParts,
  totalOf,
  waitingDeliveries,
  type StockBike,
  type StockEvent,
} from "./stock-events.js";

const BIKES = "รถจักรยานยนต์";
const PARTS = "อะไหล่และอุปกรณ์";

/** Stock changed by hand is on record only from this day on. */
async function historySince(): Promise<Date | null> {
  const row = await prisma.systemSetting.findUnique({ where: { key: "stock_history_since" } });
  const day = new Date(`${row?.value}T00:00:00.000Z`);
  return Number.isNaN(day.getTime()) ? null : day;
}

async function deliveryChecks(day: Date): Promise<string[]> {
  const waiting = await waitingDeliveries(day);
  return waiting > 0 ? [`ใบรับสินค้า ${count(waiting)} ใบยังไม่ได้รับเข้าสต็อก ของในใบจึงไม่อยู่ในรายงาน`] : [];
}

// ─── Stock movement ───────────────────────────────────────────────────────────

/** Heading, movements and total of one model or part. `opening` is what was there before the period. */
function movementRows<T extends { event: StockEvent }>(
  name: string,
  opening: number,
  moves: T[],
  describe: (move: T) => string[],
  buddhist: boolean
): Row[] {
  let balance = opening;
  const lines = [...moves].sort((a, b) => inOrder(a.event, b.event)).map((move): Row => {
    const { day, change, document, what } = move.event;
    balance += change;
    return {
      kind: "line",
      cells: [
        shortDate(day, buddhist),
        what,
        document,
        ...describe(move),
        change > 0 ? count(change) : "",
        change < 0 ? count(-change) : "",
        count(balance),
      ],
    };
  });
  const pieces = (sign: 1 | -1) => totalOf(moves.map((m) => m.event).filter((e) => e.change * sign > 0)) * sign;
  return [
    { kind: "group", text: `${name} (ยกมา ${count(opening)})` },
    ...lines,
    { kind: "total", label: "รวม", cells: [count(pieces(1)), count(pieces(-1)), count(balance)] },
  ];
}

const quantityColumns = [
  { label: "รับ", width: 14, align: "right" as const },
  { label: "จ่าย", width: 14, align: "right" as const },
  { label: "คงเหลือ", width: 18, align: "right" as const },
];

interface Totals {
  opening: number;
  received: number;
  issued: number;
}

const movementSummary = ({ opening, received, issued }: Totals, unit: string) => [
  { label: "ยกมาทั้งหมด", value: `${count(opening)} ${unit}` },
  { label: "รับเข้า", value: `${count(received)} ${unit}` },
  { label: "จ่ายออก", value: `${count(issued)} ${unit}` },
  { label: "คงเหลือทั้งหมด", value: `${count(opening + received - issued)} ${unit}` },
];

function addUp(totals: Totals, opening: number, events: StockEvent[]) {
  totals.opening += opening;
  for (const { change } of events) {
    if (change > 0) totals.received += change;
    else totals.issued -= change;
  }
}

export async function stockMovement({ period, buddhist }: ReportContext): Promise<Report> {
  const [bikes, parts, since, checks] = await Promise.all([
    bikesInStockSince(period.from),
    stockedParts(),
    historySince(),
    deliveryChecks(period.to),
  ]);
  const inPeriod = (e: StockEvent) => e.day >= period.from && e.day <= period.to;
  const title = "รายงานสินค้าเคลื่อนไหว";
  const covered = periodText(period, buddhist);

  // Motorcycles, one group per model
  const models = new Map<string, StockBike[]>();
  for (const bike of bikes) models.set(modelKey(bike), [...(models.get(modelKey(bike)) ?? []), bike]);
  const bikeTotals: Totals = { opening: 0, received: 0, issued: 0 };
  const bikeRows = [...models].flatMap(([key, ofModel]) => {
    const all = ofModel.flatMap((bike) => bikeEvents(bike).map((event) => ({ bike, event })));
    const opening = totalOf(all.map((m) => m.event).filter((e) => e.day < period.from));
    const moves = all.filter((m) => inPeriod(m.event));
    addUp(bikeTotals, opening, moves.map((m) => m.event));
    if (moves.length === 0) return [];
    const { model } = ofModel[0]!;
    return movementRows(
      key === model ? key : `${key} ${model}`,
      opening,
      moves,
      ({ bike }) => [bike.color, bike.engineNumber ?? "-", bike.chassisNumber],
      buddhist
    );
  });

  // Parts, one group per stock item
  const partTotals: Totals = { opening: 0, received: 0, issued: 0 };
  const partRows = parts.flatMap((part) => {
    const events = partEvents(part);
    const opening = stockAt(part, events, dayBefore(period.from));
    const moves = events.filter(inPeriod);
    addUp(partTotals, opening, moves);
    if (moves.length === 0) return [];
    const name = [part.sku, part.name].filter(Boolean).join(" ");
    return movementRows(name, opening, moves.map((event) => ({ event })), () => [], buddhist);
  });

  const footnotes = ["แสดงเฉพาะรายการที่มีรับหรือจ่ายในช่วงนี้ ส่วนยอดยกมาและคงเหลือทั้งหมดนับทุกรายการในสต็อก"];
  const sheets: Sheet[] = [
    {
      title: `${title}: ${BIKES}`,
      tab: BIKES,
      period: covered,
      orientation: "landscape",
      columns: [
        { label: "วันที่", width: 22 },
        { label: "รายการ", width: 24 },
        { label: "เลขที่เอกสาร", width: 40 },
        { label: "สี", width: 30 },
        { label: "เลขเครื่อง", width: 40 },
        { label: "เลขตัวถัง", width: 45 },
        ...quantityColumns,
      ],
      rows: bikeRows,
      empty: "ไม่มีรถรับเข้าหรือจ่ายออกในช่วงนี้",
      summary: movementSummary(bikeTotals, "คัน"),
      footnotes,
    },
    {
      title: `${title}: ${PARTS}`,
      tab: PARTS,
      period: covered,
      orientation: "portrait",
      columns: [
        { label: "วันที่", width: 24 },
        { label: "รายการ", width: 28 },
        { label: "เลขที่เอกสาร / ผู้ปรับ", width: 60 },
        ...quantityColumns,
      ],
      rows: partRows,
      empty: "ไม่มีอะไหล่หรืออุปกรณ์รับเข้าหรือจ่ายออกในช่วงนี้",
      summary: movementSummary(partTotals, "ชิ้น"),
      footnotes,
    },
  ];

  if (since && period.from < since) {
    checks.push(
      `การปรับยอดอะไหล่ด้วยมือเริ่มเก็บประวัติเมื่อ ${longDate(since, buddhist)} ยอดที่ปรับก่อนหน้านั้นรวมอยู่ในยอดยกมาแล้ว แต่ไม่แสดงเป็นรายการ`
    );
  }
  return { key: "stock_movement", title, sheets, checks };
}

// ─── Stock on hand ────────────────────────────────────────────────────────────

interface BikeOnReport {
  bike: StockBike;
  /** Set when it left stock during the month */
  sale: ReturnType<typeof liveSaleOf>;
}

/** The sale price split as on a tax invoice: it includes VAT. */
const salePrice = (sale: NonNullable<BikeOnReport["sale"]>) =>
  calculateVat((satang(sale.totalPrice) - satang(sale.discountAmount)) / 100, "included");

/** Nobody has entered a cost yet: null, or the 0 that older records were given. */
const hasCost = (bike: StockBike) => bike.costPrice != null && Number(bike.costPrice) > 0;

function bikesOnHand(bikes: StockBike[], { period, buddhist, seesCost }: ReportContext): { sheet: Sheet; checks: string[] } {
  const { to } = period;
  const month = monthOf(to);
  const listed: BikeOnReport[] = [];
  for (const bike of bikes) {
    const balance = totalOf(bikeEvents(bike).filter((e) => e.day <= to));
    const sale = liveSaleOf(bike);
    if (balance > 0) listed.push({ bike, sale: null });
    else if (sale && sale.saleDate >= month.start && sale.saleDate <= to) listed.push({ bike, sale });
  }
  listed.sort(
    (a, b) =>
      modelKey(a.bike).localeCompare(modelKey(b.bike)) ||
      receiptOf(a.bike).day.getTime() - receiptOf(b.bike).day.getTime()
  );
  const inStock = listed.filter((l) => !l.sale);
  const sold = listed.filter((l) => l.sale);

  const costCells = (rows: BikeOnReport[]) =>
    seesCost ? [money(sumOf(rows, (r) => r.bike.costPrice)), money(sumOf(rows, (r) => r.bike.costVat))] : [];

  const rows = listed.map(({ bike, sale }, i): Row => {
    const receipt = receiptOf(bike);
    const price = sale && salePrice(sale);
    return {
      kind: "line",
      cells: [
        count(i + 1),
        shortDate(receipt.day, buddhist),
        receipt.supplierInvoice ?? "-",
        modelKey(bike),
        bike.color,
        bike.engineNumber ?? "-",
        bike.chassisNumber,
        ...(seesCost ? [hasCost(bike) ? money(bike.costPrice) : "-", money(bike.costVat)] : []),
        sale ? shortDate(sale.saleDate, buddhist) : "",
        sale ? bikeInvoices(sale).join(", ") || "-" : "",
        price ? money(price.amountBeforeTax) : "",
        price ? money(price.vatAmount) : "",
      ],
    };
  });
  if (listed.length > 0) {
    rows.push(
      { kind: "total", label: `คงเหลือ ${count(inStock.length)} คัน`, cells: [...costCells(inStock), "", "", "", ""] },
      {
        kind: "total",
        label: `ขายในเดือนนี้ ${count(sold.length)} คัน`,
        cells: [
          ...costCells(sold),
          "",
          "",
          money(sumOf(sold, (r) => salePrice(r.sale!).amountBeforeTax)),
          money(sumOf(sold, (r) => salePrice(r.sale!).vatAmount)),
        ],
      }
    );
  }

  const checks: string[] = [];
  const without = (missing: (bike: StockBike) => boolean) => listed.filter((l) => missing(l.bike)).length;
  const noCost = without((b) => !hasCost(b));
  if (seesCost && noCost > 0) checks.push(`รถ ${count(noCost)} คันยังไม่มีราคาทุน ยอดรวมราคาซื้อจึงต่ำกว่าจริง`);
  const noVat = without((b) => hasCost(b) && b.costVat == null);
  if (seesCost && noVat > 0) checks.push(`รถ ${count(noVat)} คันไม่ได้บันทึกภาษีซื้อไว้ แสดงเป็น - และไม่รวมในยอด`);

  return {
    sheet: {
      title: `รายงานสต็อกคงเหลือ: ${BIKES}`,
      tab: BIKES,
      period: `ณ วันที่ ${longDate(to, buddhist)}`,
      orientation: "landscape",
      columns: visible([
        { label: "ลำดับ", width: 11, align: "right" },
        { label: "วันที่รับเข้า", width: 19 },
        { label: "ใบกำกับภาษีซื้อ", width: 27 },
        { label: "รถรุ่น", width: 18 },
        { label: "สีรถ", width: 21 },
        { label: "เลขเครื่อง", width: 27 },
        { label: "เลขตัวถัง", width: 35 },
        seesCost && { label: "ราคาซื้อ", width: 19, align: "right" },
        seesCost && { label: "ภาษีซื้อ", width: 17, align: "right" },
        { label: "วันที่ขาย", width: 19 },
        { label: "ใบกำกับภาษีขาย", width: 32 },
        { label: "ราคาขาย", width: 19, align: "right" },
        { label: "ภาษีขาย", width: 17, align: "right" },
      ]),
      rows,
      empty: "ไม่มีรถในสต็อก ณ วันนี้",
      footnotes: [
        `รถที่อยู่ในสต็อก ณ วันที่ของรายงาน และรถที่ขายไปในเดือนเดียวกัน ${seesCost ? "ราคาซื้อและราคาขาย" : "ราคาขาย"}เป็นราคาก่อน VAT`,
      ],
    },
    checks,
  };
}

export async function stockOnHand(context: ReportContext): Promise<Report> {
  const { period, buddhist, seesCost } = context;
  const [bikes, parts, waiting] = await Promise.all([
    bikesInStockSince(monthOf(period.to).start),
    stockedParts(),
    deliveryChecks(period.to),
  ]);
  const { sheet: bikeSheet, checks } = bikesOnHand(bikes, context);

  const held = parts
    .map((part) => ({ part, pieces: stockAt(part, partEvents(part), period.to) }))
    .filter(({ pieces }) => pieces !== 0);
  const value = ({ part, pieces }: (typeof held)[number]) => (satang(part.costPrice) * pieces) / 100;
  const partRows = held.map(
    (row, i): Row => ({
      kind: "line",
      cells: [
        count(i + 1),
        row.part.sku ?? "-",
        row.part.name,
        count(row.pieces),
        ...(seesCost ? [money(row.part.costPrice), money(value(row))] : []),
      ],
    })
  );
  if (held.length > 0) {
    partRows.push({
      kind: "total",
      label: `รวม ${count(held.length)} รายการ`,
      cells: [count(held.reduce((n, r) => n + r.pieces, 0)), ...(seesCost ? ["", money(sumOf(held, value))] : [])],
    });
  }

  const title = "รายงานสต็อกคงเหลือ";
  return {
    key: "stock_on_hand",
    title,
    sheets: [
      bikeSheet,
      {
        title: `${title}: ${PARTS}`,
        tab: PARTS,
        period: `ณ วันที่ ${longDate(period.to, buddhist)}`,
        orientation: "portrait",
        columns: visible([
          { label: "ลำดับ", width: 12, align: "right" },
          { label: "รหัสสินค้า", width: 36 },
          { label: "ชื่อสินค้า", width: 70 },
          { label: "คงเหลือ", width: 18, align: "right" },
          seesCost && { label: "ทุนต่อหน่วย", width: 24, align: "right" },
          seesCost && { label: "มูลค่าทุน", width: 28, align: "right" },
        ]),
        rows: partRows,
        empty: "ไม่มีอะไหล่หรืออุปกรณ์ในสต็อก ณ วันนี้",
        footnotes: seesCost ? ["ทุนต่อหน่วยเป็นราคาซื้อครั้งล่าสุดก่อน VAT"] : undefined,
      },
    ],
    checks: [...waiting, ...checks],
  };
}
