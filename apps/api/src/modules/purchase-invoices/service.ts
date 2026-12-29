import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";
import { retryOnDeadlock } from "../../lib/locks.js";
import { formatFile } from "../../lib/receiving-files.js";
import { kindsInStock, readDocumentFile, settleRead, TX_OPTIONS } from "../grn/index.js";
import { priceDocument } from "../../lib/document-math.js";
import { matchMisread } from "../bike-receiving/index.js";
import { fillFromCards, UNKNOWN_COLOR, UNKNOWN_MODEL } from "../bike-cards/index.js";
import type { ListPurchaseInvoicesInput, SavePurchaseInvoiceInput } from "./schemas.js";

/**
 * Purchase tax invoices for motorcycles. The supplier sends one after the bikes
 * were received. It need not match a delivery note: it can cover part of one or
 * several. The manager picks its bikes from those received, types the prices as
 * printed (before VAT), and on confirming, the VAT at the bottom of the paper is
 * divided over the bikes to the satang and every bike gets its cost.
 */

type Tx = Prisma.TransactionClient;

const num = (v: Prisma.Decimal | null | undefined) => (v == null ? null : v.toNumber());
const person = { select: { id: true, name: true } };

// ─── Output format ────────────────────────────────────────────────────────────

const bikeSelect = {
  id: true,
  chassisNumber: true,
  engineNumber: true,
  model: true,
  modelVersion: true,
  modelCode: true,
  color: true,
  year: true,
  status: true,
  deliveryNoteBike: {
    select: {
      conditionNote: true,
      sortOrder: true,
      scanMethod: true,
      deliveryNote: { select: { id: true, noteNumber: true, supplierDocNumber: true } },
    },
  },
} satisfies Prisma.MotorcycleSelect;

type StockBike = Prisma.MotorcycleGetPayload<{ select: typeof bikeSelect }>;

function formatBike(m: StockBike) {
  const note = m.deliveryNoteBike?.deliveryNote;
  return {
    id: m.id,
    chassis_number: m.chassisNumber,
    engine_number: m.engineNumber,
    model: m.model === UNKNOWN_MODEL ? null : m.model,
    model_version: m.modelVersion,
    model_code: m.modelCode,
    color: m.color === UNKNOWN_COLOR ? null : m.color,
    year: m.year,
    status: m.status,
    note: note ? { id: note.id, note_number: note.noteNumber, supplier_doc_number: note.supplierDocNumber } : null,
    /** False: its numbers were taken over from the delivery note */
    compared: m.deliveryNoteBike?.scanMethod !== "document",
  };
}

const detailInclude = {
  createdBy: person,
  confirmedBy: person,
  files: { orderBy: { createdAt: "asc" } },
  items: { orderBy: { sortOrder: "asc" }, include: { motorcycle: { select: bikeSelect } } },
} satisfies Prisma.PurchaseInvoiceInclude;

function formatHeader(p: Prisma.PurchaseInvoiceGetPayload<object>) {
  return {
    id: p.id,
    invoice_number: p.invoiceNumber,
    supplier_name: p.supplierName,
    supplier_tax_id: p.supplierTaxId,
    supplier_branch: p.supplierBranch,
    invoice_date: p.invoiceDate,
    due_date: p.dueDate,
    order_number: p.orderNumber,
    notes: p.notes,
    vat_rate: p.vatRate.toNumber(),
    prices_include_vat: p.pricesIncludeVat,
    document_subtotal: num(p.documentSubtotal),
    document_vat: num(p.documentVat),
    document_total: num(p.documentTotal),
    subtotal: p.subtotal.toNumber(),
    vat_amount: p.vatAmount.toNumber(),
    grand_total: p.grandTotal.toNumber(),
    difference_reason: p.differenceReason,
    status: p.status,
    confirmed_at: p.confirmedAt,
    created_at: p.createdAt,
    updated_at: p.updatedAt,
  };
}

export async function getPurchaseInvoice(id: string) {
  const invoice = await prisma.purchaseInvoice.findUnique({ where: { id }, include: detailInclude });
  if (!invoice) throw httpError(404, "ไม่พบใบกำกับภาษีซื้อ");
  return {
    ...formatHeader(invoice),
    created_by: invoice.createdBy,
    confirmed_by: invoice.confirmedBy,
    files: invoice.files.map(formatFile),
    items: invoice.items.map((it) => ({
      price: num(it.price),
      // Not named cost_*: those are hidden from users without the right to see
      // stock costs, while this screen has its own right
      before_vat: num(it.costPrice),
      vat_share: num(it.costVat),
      bike: formatBike(it.motorcycle),
    })),
  };
}

export async function listPurchaseInvoices({ page, limit, status, search }: ListPurchaseInvoicesInput) {
  const where: Prisma.PurchaseInvoiceWhereInput = {
    ...(status && { status }),
    ...(search && {
      OR: [
        { invoiceNumber: { contains: search } },
        { supplierName: { contains: search } },
        { items: { some: { motorcycle: { chassisNumber: { contains: search } } } } },
        {
          items: {
            some: {
              motorcycle: {
                deliveryNoteBike: {
                  deliveryNote: {
                    OR: [{ noteNumber: { contains: search } }, { supplierDocNumber: { contains: search } }],
                  },
                },
              },
            },
          },
        },
      ],
    }),
  };
  const [rows, total, waiting] = await Promise.all([
    prisma.purchaseInvoice.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      include: {
        items: {
          select: {
            motorcycle: { select: { deliveryNoteBike: { select: { deliveryNote: { select: { noteNumber: true } } } } } },
          },
        },
      },
    }),
    prisma.purchaseInvoice.count({ where }),
    prisma.motorcycle.count({ where: waitingForInvoice }),
  ]);
  return {
    data: rows.map(({ items, ...invoice }) => ({
      ...formatHeader(invoice),
      bike_count: items.length,
      note_numbers: [
        ...new Set(items.flatMap((it) => it.motorcycle.deliveryNoteBike?.deliveryNote.noteNumber ?? [])),
      ].sort(),
    })),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
    /** Received bikes that are on no invoice yet */
    waiting_bikes: waiting,
  };
}

// ─── Bikes to choose from ─────────────────────────────────────────────────────

/** Bikes received by scanning that are on no invoice */
const waitingForInvoice = {
  deliveryNoteBike: { isNot: null },
  purchaseInvoiceItems: { none: { activeMotorcycleId: { not: null } } },
} satisfies Prisma.MotorcycleWhereInput;

/** Delivery notes with bikes that wait for an invoice, newest first, and the last price of each SKU. */
export async function availableBikes(invoiceId?: string) {
  const bikes = await prisma.motorcycle.findMany({
    where: {
      OR: [
        waitingForInvoice,
        ...(invoiceId
          ? [{ purchaseInvoiceItems: { some: { purchaseInvoiceId: invoiceId, activeMotorcycleId: { not: null } } } }]
          : []),
      ],
    },
    select: bikeSelect,
    take: 2000,
  });
  const noteIds = [...new Set(bikes.flatMap((b) => b.deliveryNoteBike?.deliveryNote.id ?? []))];
  const versions = [...new Set(bikes.flatMap((b) => b.modelVersion ?? []))];
  const [notes, inStock, lastPrices, suppliers] = await Promise.all([
    prisma.deliveryNote.findMany({
      where: { id: { in: noteIds } },
      orderBy: [{ receivedDate: "desc" }, { createdAt: "desc" }],
      select: {
        id: true,
        noteNumber: true,
        supplierName: true,
        supplierDocNumber: true,
        receivedDate: true,
      },
    }),
    prisma.deliveryNoteBike.groupBy({
      by: ["deliveryNoteId"],
      where: { deliveryNoteId: { in: noteIds }, motorcycleId: { not: null } },
      _count: true,
    }),
    prisma.purchaseInvoiceItem.findMany({
      where: {
        price: { not: null },
        motorcycle: { modelVersion: { in: versions } },
        purchaseInvoice: { status: "confirmed", ...(invoiceId && { id: { not: invoiceId } }) },
      },
      orderBy: { purchaseInvoice: { confirmedAt: "desc" } },
      take: 500,
      select: {
        price: true,
        motorcycle: { select: { modelVersion: true } },
        purchaseInvoice: { select: { pricesIncludeVat: true } },
      },
    }),
    // The newest invoice of each supplier has their tax details, which VAT reports need
    prisma.purchaseInvoice.findMany({
      where: { status: { not: "cancelled" }, supplierTaxId: { not: null } },
      distinct: ["supplierName"],
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { supplierName: true, supplierTaxId: true, supplierBranch: true },
    }),
  ]);

  const last = new Map<string, { price: number; includes_vat: boolean }>();
  for (const it of lastPrices) {
    const sku = it.motorcycle.modelVersion!;
    if (!last.has(sku)) {
      last.set(sku, { price: it.price!.toNumber(), includes_vat: it.purchaseInvoice.pricesIncludeVat });
    }
  }
  return {
    notes: notes.map((n) => ({
      id: n.id,
      note_number: n.noteNumber,
      supplier_name: n.supplierName,
      supplier_doc_number: n.supplierDocNumber,
      received_date: n.receivedDate,
      /** Every bike of the note that entered stock, also those already on an invoice */
      total_bikes: inStock.find((g) => g.deliveryNoteId === n.id)?._count ?? 0,
      bikes: bikes
        .filter((b) => b.deliveryNoteBike?.deliveryNote.id === n.id)
        .sort((a, b) => a.deliveryNoteBike!.sortOrder - b.deliveryNoteBike!.sortOrder)
        .map(formatBike),
    })),
    last_prices: [...last].map(([model_version, l]) => ({ model_version, ...l })),
    suppliers: suppliers.map((s) => ({
      supplier_name: s.supplierName,
      supplier_tax_id: s.supplierTaxId,
      supplier_branch: s.supplierBranch,
    })),
  };
}

// ─── Reading the paper ────────────────────────────────────────────────────────

/**
 * Read an invoice (photo or PDF) and find its bikes among those received. A
 * number that is slightly different is matched to the one bike it can be, and is
 * told: the frame number of a bike that was scanned is right, but one that was
 * taken over from the delivery note may itself have been read wrongly. Saves
 * nothing.
 */
export async function readPurchaseInvoice(file: Buffer) {
  const doc = await readDocumentFile(file);
  if (doc.bikes.length === 0) {
    throw httpError(422, "อ่านรายการรถในเอกสารไม่ได้ ลองถ่ายใหม่ให้ตรง เต็มใบ และมีแสงพอ หรือเลือกรถเองจากรายการ");
  }

  const cards = await prisma.bikeCard.findMany({ select: { modelVersion: true } });
  doc.bikes = settleRead(doc.bikes, await kindsInStock(prisma), cards.map((c) => c.modelVersion));

  const read = doc.bikes.map((b) => b.chassis_number);
  const [exact, waiting, listed] = await Promise.all([
    prisma.motorcycle.findMany({
      where: { chassisNumber: { in: read } },
      select: {
        ...bikeSelect,
        purchaseInvoiceItems: {
          where: { activeMotorcycleId: { not: null } },
          select: { purchaseInvoice: { select: { id: true, invoiceNumber: true } } },
        },
      },
    }),
    prisma.motorcycle.findMany({ where: waitingForInvoice, select: bikeSelect, take: 2000 }),
    prisma.deliveryNoteBike.findMany({
      where: { chassisNumber: { in: read }, deliveryNote: { status: "pending" } },
      select: { chassisNumber: true, deliveryNote: { select: { noteNumber: true } } },
    }),
  ]);
  const known = new Set([...exact, ...listed].map((m) => m.chassisNumber));
  const misread = matchMisread(
    read.filter((c) => !known.has(c)),
    waiting.map((m) => m.chassisNumber).filter((c) => !known.has(c))
  );

  const bikes = doc.bikes.map((b) => {
    const line = {
      chassis_number: b.chassis_number,
      engine_number: b.engine_number || null,
      model: b.description || null,
      model_version: b.model_version,
      model_code: b.model_code,
      color: b.color,
      price: b.unit_cost,
      check: b.check,
    };
    const found = exact.find((m) => m.chassisNumber === b.chassis_number);
    if (found) {
      const invoice = found.purchaseInvoiceItems[0]?.purchaseInvoice;
      if (invoice) return { ...line, state: "on_invoice" as const, invoice, bike: formatBike(found) };
      return {
        ...line,
        state: found.deliveryNoteBike ? ("matched" as const) : ("other_stock" as const),
        bike: formatBike(found),
      };
    }
    const real = waiting.find((m) => m.chassisNumber === misread.get(b.chassis_number));
    if (real) return { ...line, state: "matched" as const, misread: true, bike: formatBike(real) };
    const note = listed.find((l) => l.chassisNumber === b.chassis_number)?.deliveryNote.noteNumber;
    return { ...line, state: "not_received" as const, waiting_note: note ?? null, bike: null };
  });

  const existing = doc.supplier_doc_number
    ? await findDuplicate(prisma, doc.supplier_doc_number, doc.supplier_name)
    : null;
  return {
    invoice_number: doc.supplier_doc_number,
    supplier_name: doc.supplier_name,
    supplier_tax_id: doc.supplier_tax_id,
    supplier_branch: doc.supplier_branch,
    invoice_date: doc.document_date,
    due_date: doc.due_date,
    order_number: doc.order_number,
    vat_rate: doc.vat_rate,
    document_subtotal: doc.document_subtotal,
    document_vat: doc.document_vat,
    document_total: doc.document_total,
    /** Header fields the readings disagreed on */
    check: doc.check.map((c) => ({ supplier_doc_number: "invoice_number", document_date: "invoice_date" })[c] ?? c),
    bikes,
    existing_invoice: existing ? { id: existing.id, invoice_number: existing.invoiceNumber } : null,
  };
}

// ─── Saving ───────────────────────────────────────────────────────────────────

/** An invoice (not cancelled) with this number, of this supplier when it is known. */
function findDuplicate(db: Tx, invoiceNumber: string, supplierName: string | null, excludeId?: string) {
  return db.purchaseInvoice.findFirst({
    where: {
      invoiceNumber,
      status: { not: "cancelled" },
      ...(supplierName && { supplierName }),
      ...(excludeId && { id: { not: excludeId } }),
    },
    select: { id: true, invoiceNumber: true },
  });
}

const baht = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function priceInvoice(input: SavePurchaseInvoiceInput) {
  return priceDocument({
    lines: input.items.map((it) => ({ price: it.price ?? 0, quantity: 1 })),
    vatRate: input.vat_rate,
    includesVat: input.prices_include_vat,
    paper: {
      subtotal: input.document_subtotal,
      vat: input.document_vat,
      total: input.document_total,
    },
  });
}

/** What stops an invoice from giving bikes their costs. */
function assertComplete(input: SavePurchaseInvoiceInput, priced: ReturnType<typeof priceInvoice>) {
  if (input.items.length === 0) throw httpError(400, "ยังไม่ได้เลือกรถเข้าใบกำกับ");
  if (!input.invoice_date) throw httpError(400, "กรุณากรอกวันที่ในใบกำกับภาษี");
  const unpriced = input.items.filter((it) => !it.price).length;
  if (unpriced > 0) throw httpError(400, `ยังไม่ได้ใส่ราคาของรถ ${unpriced} คัน`);
  if (input.document_subtotal == null && input.document_vat == null && input.document_total == null) {
    throw httpError(400, "กรุณากรอกยอดจากใบกำกับอย่างน้อยหนึ่งช่อง เพื่อตรวจว่ารถและราคาครบ");
  }
  const { totals, calculated } = priced;
  if (priced.inconsistent) {
    throw httpError(
      400,
      `ยอดจากใบกำกับไม่ลงตัว: ก่อน VAT ${baht(totals.subtotal)} บวก VAT ${baht(totals.vat)} ไม่เท่ากับยอดรวม ${baht(totals.total)}`
    );
  }
  if (totals.subtotal < 0 || totals.vat < 0) throw httpError(400, "ยอดจากใบกำกับติดลบ กรุณาตรวจอีกครั้ง");
  if (priced.differs && !input.difference_reason) {
    throw httpError(
      409,
      `ยอดของรถที่เลือก ${baht(calculated.total)} ไม่ตรงกับใบกำกับ ${baht(totals.total)} (รวม VAT)`
    );
  }
}

/** The bikes of an invoice, locked in id order so that two invoices never wait for each other. */
async function lockBikes(tx: Tx, ids: string[], invoiceId: string | null) {
  if (new Set(ids).size !== ids.length) throw httpError(400, "มีรถซ้ำกันในใบกำกับ");
  if (ids.length === 0) return [];
  await tx.$queryRaw`SELECT id FROM motorcycles WHERE id IN (${Prisma.join([...ids].sort())}) ORDER BY id FOR UPDATE`;
  const bikes = await tx.motorcycle.findMany({
    where: { id: { in: ids } },
    include: {
      deliveryNoteBike: { select: { id: true } },
      purchaseInvoiceItems: {
        where: { activeMotorcycleId: { not: null } },
        select: { purchaseInvoiceId: true, purchaseInvoice: { select: { invoiceNumber: true } } },
      },
      _count: { select: { sales: { where: { status: { not: "cancelled" } } } } },
    },
  });
  if (bikes.length !== ids.length) throw httpError(404, "ไม่พบรถบางคัน กรุณาเลือกใหม่");
  for (const bike of bikes) {
    if (!bike.deliveryNoteBike) throw httpError(409, `รถ ${bike.chassisNumber} ไม่ได้รับเข้าผ่านใบรับรถ`);
    const other = bike.purchaseInvoiceItems.find((it) => it.purchaseInvoiceId !== invoiceId);
    if (other) {
      throw httpError(409, `รถ ${bike.chassisNumber} อยู่ในใบกำกับ ${other.purchaseInvoice.invoiceNumber} แล้ว`);
    }
  }
  return bikes;
}

/** Complete the bikes with what only the invoice says about them. */
async function writeDetails(
  tx: Tx,
  bikes: Awaited<ReturnType<typeof lockBikes>>,
  items: SavePurchaseInvoiceInput["items"]
) {
  for (const item of items) {
    const bike = bikes.find((b) => b.id === item.motorcycle_id)!;
    const engine = item.engine_number;
    if (engine && engine !== bike.engineNumber) {
      if (bike.engineNumber && bike._count.sales > 0) {
        throw httpError(
          409,
          `รถ ${bike.chassisNumber} ขายไปแล้วด้วยเลขเครื่อง ${bike.engineNumber} ซึ่งไม่ตรงกับใบกำกับ (${engine}) กรุณาตรวจกับตัวรถ`
        );
      }
      const owner = await tx.motorcycle.findUnique({ where: { engineNumber: engine }, select: { chassisNumber: true } });
      if (owner) throw httpError(409, `เลขเครื่องยนต์ ${engine} เป็นของรถ ${owner.chassisNumber} อยู่แล้ว`);
    }
    const color = item.color && bike.color === UNKNOWN_COLOR ? item.color : undefined;
    const model = item.model && bike.model === UNKNOWN_MODEL ? item.model : undefined;
    if (!engine && !item.model_version && !item.model_code && !color && !model) continue;
    await tx.motorcycle.update({
      where: { id: bike.id },
      data: { engineNumber: engine, modelVersion: item.model_version, modelCode: item.model_code, color, model },
    });
  }
  // With the codes of the invoice a bike may have an item card now
  await fillFromCards(tx, items.map((item) => item.model_version ?? bikes.find((b) => b.id === item.motorcycle_id)!.modelVersion));
}

/** Create an invoice, or replace the contents of one. A confirmed one stays confirmed. */
export async function savePurchaseInvoice(id: string | null, input: SavePurchaseInvoiceInput, userId: string) {
  const priced = priceInvoice(input);
  const savedId = await retryOnDeadlock(() => prisma.$transaction(async (tx) => {
    let wasConfirmed = false;
    if (id) {
      await tx.$queryRaw`SELECT id FROM purchase_invoices WHERE id = ${id} FOR UPDATE`;
      const stored = await tx.purchaseInvoice.findUnique({ where: { id } });
      if (!stored) throw httpError(404, "ไม่พบใบกำกับภาษีซื้อ");
      if (stored.status === "cancelled") throw httpError(409, "ใบกำกับนี้ถูกยกเลิกแล้ว");
      if (input.expected_updated_at && stored.updatedAt.getTime() !== new Date(input.expected_updated_at).getTime()) {
        throw httpError(409, "ใบกำกับนี้ถูกแก้ไขหลังจากที่คุณเปิด กรุณาเปิดใหม่แล้วตรวจอีกครั้ง");
      }
      wasConfirmed = stored.status === "confirmed";
    }
    const confirmed = input.confirm || wasConfirmed;
    if (confirmed) assertComplete(input, priced);

    const duplicate = await findDuplicate(tx, input.invoice_number, input.supplier_name, id ?? undefined);
    if (duplicate) throw httpError(409, `มีใบกำกับเลขที่ ${input.invoice_number} ของผู้จำหน่ายนี้อยู่แล้ว`);

    const bikes = await lockBikes(tx, input.items.map((it) => it.motorcycle_id), id);
    await writeDetails(tx, bikes, input.items);
    if (confirmed) {
      const noEngine = await tx.motorcycle.findFirst({
        where: { id: { in: bikes.map((b) => b.id) }, engineNumber: null },
        select: { chassisNumber: true },
      });
      if (noEngine) throw httpError(400, `ยังไม่ได้ใส่เลขเครื่องยนต์ของรถ ${noEngine.chassisNumber}`);
    }

    const date = (d: string | null | undefined) => (d ? new Date(d) : null);
    const header = {
      invoiceNumber: input.invoice_number,
      supplierName: input.supplier_name,
      supplierTaxId: input.supplier_tax_id ?? null,
      supplierBranch: input.supplier_branch ?? null,
      invoiceDate: date(input.invoice_date),
      dueDate: date(input.due_date),
      orderNumber: input.order_number ?? null,
      notes: input.notes ?? null,
      vatRate: input.vat_rate,
      pricesIncludeVat: input.prices_include_vat,
      documentSubtotal: input.document_subtotal ?? null,
      documentVat: input.document_vat ?? null,
      documentTotal: input.document_total ?? null,
      subtotal: priced.totals.subtotal,
      vatAmount: priced.totals.vat,
      grandTotal: priced.totals.total,
      differenceReason: priced.differs ? (input.difference_reason ?? null) : null,
      ...(confirmed && {
        status: "confirmed" as const,
        ...(!wasConfirmed && { confirmedByUserId: userId, confirmedAt: new Date() }),
      }),
    };
    const invoice = id
      ? await tx.purchaseInvoice.update({ where: { id }, data: { ...header, updatedAt: new Date() } })
      : await tx.purchaseInvoice.create({ data: { ...header, createdByUserId: userId } });

    if (id && wasConfirmed) await releaseBikes(tx, id);
    await tx.purchaseInvoiceItem.deleteMany({ where: { purchaseInvoiceId: invoice.id } });
    await tx.purchaseInvoiceItem.createMany({
      data: input.items.map((it, i) => ({
        purchaseInvoiceId: invoice.id,
        motorcycleId: it.motorcycle_id,
        activeMotorcycleId: it.motorcycle_id,
        price: it.price ?? null,
        costPrice: it.price ? priced.lines[i]!.unitCost : null,
        costVat: it.price ? priced.lines[i]!.vat : null,
        sortOrder: i,
      })),
    });
    if (confirmed) {
      for (const [i, it] of input.items.entries()) {
        await tx.motorcycle.update({
          where: { id: it.motorcycle_id },
          data: { costPrice: priced.lines[i]!.unitCost, costVat: priced.lines[i]!.vat },
        });
      }
    }
    return invoice.id;
  }, TX_OPTIONS));
  return getPurchaseInvoice(savedId);
}

/** Bikes of an invoice lose the cost it gave them: they wait for an invoice again. */
async function releaseBikes(tx: Tx, invoiceId: string) {
  await tx.motorcycle.updateMany({
    where: { purchaseInvoiceItems: { some: { purchaseInvoiceId: invoiceId, activeMotorcycleId: { not: null } } } },
    data: { costPrice: null, costVat: null },
  });
}

export async function cancelPurchaseInvoice(id: string) {
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM purchase_invoices WHERE id = ${id} FOR UPDATE`;
    const stored = await tx.purchaseInvoice.findUnique({ where: { id }, select: { status: true } });
    if (!stored) throw httpError(404, "ไม่พบใบกำกับภาษีซื้อ");
    if (stored.status === "cancelled") throw httpError(409, "ใบกำกับนี้ถูกยกเลิกไปแล้ว");
    if (stored.status === "confirmed") await releaseBikes(tx, id);
    await tx.purchaseInvoiceItem.updateMany({ where: { purchaseInvoiceId: id }, data: { activeMotorcycleId: null } });
    await tx.purchaseInvoice.update({ where: { id }, data: { status: "cancelled" } });
  }, TX_OPTIONS);
  return getPurchaseInvoice(id);
}
