import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { dayAfter, dayOf, startOf } from "./format.js";

// Stock on any past day is worked out from the documents that moved it: receiving
// notes, sales, cancelled sales and changes by hand. Nothing keeps a daily balance.

export interface StockEvent {
  /** Date-only */
  day: Date;
  /** When it was recorded: puts the events of one day in order */
  at: Date;
  what: string;
  document: string;
  /** Pieces into stock, or out of it when negative */
  change: number;
}

export const inOrder = (a: StockEvent, b: StockEvent) =>
  a.day.getTime() - b.day.getTime() || a.at.getTime() - b.at.getTime();

export const totalOf = (events: readonly StockEvent[]): number => events.reduce((sum, e) => sum + e.change, 0);

export const WHOLESALE_DOCUMENTS = {
  select: { billNumber: true, taxInvoices: { select: { invoiceNumber: true }, orderBy: { issuedAt: "asc" } } },
} satisfies { select: Prisma.WholesaleBillSelect };

const saleDocuments = {
  taxInvoices: {
    select: { invoiceNumber: true, type: true },
    orderBy: [{ issuedAt: "asc" }, { invoiceNumber: "asc" }],
  },
  contractSales: { select: { contract: { select: { contractNumber: true } } } },
  wholesaleBill: WHOLESALE_DOCUMENTS,
} satisfies Prisma.SaleInclude;

interface SaleDocuments {
  taxInvoices: Array<{ invoiceNumber: string; type: string }>;
  contractSales: Array<{ contract: { contractNumber: string } }>;
  wholesaleBill: { billNumber: string; taxInvoices: Array<{ invoiceNumber: string }> } | null;
}

/**
 * Invoices for the motorcycle itself. One sold on installments has only the down
 * payment's; one sold wholesale shares the invoice of its bill.
 */
export function bikeInvoices({ taxInvoices, wholesaleBill }: Pick<SaleDocuments, "taxInvoices" | "wholesaleBill">): string[] {
  if (wholesaleBill) return wholesaleBill.taxInvoices.map((i) => i.invoiceNumber);
  const numbers = (type: string) => taxInvoices.filter((i) => i.type === type).map((i) => i.invoiceNumber);
  const whole = numbers("motorcycle");
  return whole.length > 0 ? whole : numbers("down_payment");
}

/** A sale has no number of its own: staff know it by its invoice, contract or wholesale bill. */
const saleDocument = (sale: SaleDocuments) =>
  bikeInvoices(sale)[0] ?? sale.contractSales[0]?.contract.contractNumber ?? sale.wholesaleBill?.billNumber ?? "-";

/** updatedAt: sales cancelled before cancelledAt existed were given it then, so this is only a safeguard */
const cancelledAt = (sale: { cancelledAt: Date | null; updatedAt: Date }) => sale.cancelledAt ?? sale.updatedAt;

const earliest = (...days: Date[]) => new Date(Math.min(...days.map((d) => d.getTime())));

// ─── Motorcycles ──────────────────────────────────────────────────────────────

const bikeInclude = {
  // A bike came in on one of these two kinds of line: typed in from the
  // supplier's invoice, or scanned, with the invoice following later
  deliveryNoteItem: { select: { deliveryNote: true } },
  deliveryNoteBike: { select: { deliveryNote: true } },
  purchaseInvoiceItems: {
    where: { activeMotorcycleId: { not: null }, purchaseInvoice: { status: "confirmed" } },
    select: { purchaseInvoice: { select: { invoiceNumber: true } } },
  },
  sales: { orderBy: { createdAt: "asc" }, include: saleDocuments },
} satisfies Prisma.MotorcycleInclude;

export type StockBike = Prisma.MotorcycleGetPayload<{ include: typeof bikeInclude }>;

/** Every motorcycle that was in stock at some moment from that day on. */
export function bikesInStockSince(day: Date): Promise<StockBike[]> {
  return prisma.motorcycle.findMany({
    where: { NOT: { sales: { some: { status: { not: "cancelled" }, saleDate: { lt: day } } } } },
    include: bikeInclude,
    orderBy: [{ modelVersion: "asc" }, { model: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
}

/** What the shop calls the model: the supplier's version code, or the name when there is none. */
export const modelKey = (bike: StockBike): string => bike.modelVersion ?? bike.model;

export function receiptOf(bike: StockBike) {
  const typedIn = bike.deliveryNoteItem?.deliveryNote;
  const note = typedIn ?? bike.deliveryNoteBike?.deliveryNote;
  // Contracts brought in from paper add motorcycles that were sold long before
  const known = note?.receivedDate ?? dayOf(bike.createdAt);
  return {
    day: earliest(known, ...bike.sales.map((s) => s.saleDate)),
    at: earliest(note?.verifiedAt ?? bike.createdAt, ...bike.sales.map((s) => s.createdAt)),
    note: note?.noteNumber ?? null,
    // On a scanned note, the supplier's number is that of the delivery note
    supplierInvoice: bike.purchaseInvoiceItems[0]?.purchaseInvoice.invoiceNumber ?? typedIn?.supplierDocNumber ?? null,
  };
}

/** The sale that took the motorcycle away for good, if any. */
export const liveSaleOf = (bike: StockBike) => bike.sales.find((s) => s.status !== "cancelled") ?? null;

export function bikeEvents(bike: StockBike): StockEvent[] {
  const receipt = receiptOf(bike);
  const events: StockEvent[] = [
    {
      day: receipt.day,
      at: receipt.at,
      what: receipt.note ? "รับเข้า" : "เพิ่มรถเอง",
      document: receipt.note ?? "-",
      change: 1,
    },
  ];
  for (const sale of bike.sales) {
    const document = saleDocument(sale);
    events.push({ day: sale.saleDate, at: sale.createdAt, what: "ขาย", document, change: -1 });
    if (sale.status === "cancelled") {
      const at = cancelledAt(sale);
      events.push({ day: dayOf(at), at, what: "ยกเลิกขาย", document, change: 1 });
    }
  }
  return events;
}

/** Deliveries up to that day nobody has approved yet: what they brought is not in stock. */
export const waitingDeliveries = (day: Date) =>
  prisma.deliveryNote.count({ where: { status: "pending", receivedDate: { lte: day } } });

// ─── Parts and accessories ────────────────────────────────────────────────────

/** With what moved a part after that day. A sale of long ago counts when it was cancelled since. */
const partInclude = (since: Date) => {
  const moment = { gte: startOf(dayAfter(since)) };
  return {
    stockAdjustments: { where: { createdAt: moment }, include: { user: { select: { name: true } } } },
    saleAddons: {
      where: {
        sale: {
          OR: [
            { saleDate: { gt: since } },
            { status: "cancelled", cancelledAt: moment },
            { status: "cancelled", cancelledAt: null },
          ],
        },
      },
      include: { sale: { include: saleDocuments } },
    },
    deliveryNoteItems: {
      where: { deliveryNote: { stockPosted: true, status: { not: "cancelled" }, receivedDate: { gt: since } } },
      include: { deliveryNote: { select: { noteNumber: true, receivedDate: true, verifiedAt: true, createdAt: true } } },
    },
  } satisfies Prisma.AddonInclude;
};

export type StockPart = Prisma.AddonGetPayload<{ include: ReturnType<typeof partInclude> }>;

/**
 * Parts and accessories, with their movements after that day. The balance is counted
 * back from today's stock (see stockAt), so older ones are never needed.
 */
export function stockedParts(since: Date): Promise<StockPart[]> {
  return prisma.addon.findMany({
    where: { type: { not: "service" } },
    include: partInclude(since),
    orderBy: [{ sku: "asc" }, { name: "asc" }, { id: "asc" }],
  });
}

/** The movements that came with the part, oldest first. */
export function partEvents(part: StockPart): StockEvent[] {
  const events: StockEvent[] = part.deliveryNoteItems.map(({ deliveryNote, quantity }) => ({
    day: deliveryNote.receivedDate,
    at: deliveryNote.verifiedAt ?? deliveryNote.createdAt,
    what: "รับเข้า",
    document: deliveryNote.noteNumber,
    change: quantity,
  }));
  for (const { sale } of part.saleAddons) {
    const document = saleDocument(sale);
    events.push({ day: sale.saleDate, at: sale.createdAt, what: "ขาย", document, change: -1 });
    if (sale.status === "cancelled") {
      const at = cancelledAt(sale);
      events.push({ day: dayOf(at), at, what: "ยกเลิกขาย", document, change: 1 });
    }
  }
  for (const { change, createdAt, user } of part.stockAdjustments) {
    events.push({ day: dayOf(createdAt), at: createdAt, what: "ปรับยอด", document: user?.name ?? "-", change });
  }
  return events.sort(inOrder);
}

/**
 * Pieces at the end of that day, counted back from today's stock: `events` must hold
 * every movement after it. Changes made before they were recorded are therefore part
 * of the balance, not missing from it.
 */
export function stockAt(part: { stockQty: number }, events: readonly StockEvent[], day: Date): number {
  return part.stockQty - totalOf(events.filter((e) => e.day > day));
}
