import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { getVatRate } from "../../lib/vat.js";
import { httpError } from "../../lib/http-error.js";
import {
  discountedUnitCost,
  normalizeCode,
  priceDocument,
  shareVat,
  toBaht,
  toSatang,
  type PricedDocument,
} from "../../lib/document-math.js";
import { fillFromCards } from "../bike-cards/index.js";
import { parseDocumentText, type ReadBike } from "./document-parser.js";
import { readDocumentPhoto } from "./document-reader.js";
import type {
  CreateDeliveryNoteInput,
  ReplaceDeliveryNoteInput,
  DeliveryNoteItemInput,
  ListDeliveryNotesInput,
  UpdateDeliveryNoteInput,
} from "./delivery-notes.schemas.js";

type Tx = Prisma.TransactionClient;

interface Unit {
  chassis_number: string;
  engine_number: string;
}

const num = (v: Prisma.Decimal | null | undefined) => (v == null ? null : v.toNumber());

/** New parts are priced at cost including VAT + 25% (selling prices include VAT) unless a price is given. */
const NEW_PART_MARKUP = 1.25;

// ─── Output format ────────────────────────────────────────────────────────────

const detailInclude = {
  receivedBy: { select: { id: true, name: true, email: true } },
  verifiedBy: { select: { id: true, name: true, email: true } },
  items: {
    include: {
      motorcycles: {
        select: {
          id: true,
          brand: true,
          model: true,
          year: true,
          chassisNumber: true,
          engineNumber: true,
          color: true,
          status: true,
        },
      },
    },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  },
} satisfies Prisma.DeliveryNoteInclude;

type NoteRow = Prisma.DeliveryNoteGetPayload<object>;
type ItemRow = Prisma.DeliveryNoteItemGetPayload<{ include: { motorcycles: true } }>;
type DetailItemRow = Prisma.DeliveryNoteGetPayload<{ include: typeof detailInclude }>["items"][number];

function unitsOf(item: { units: Prisma.JsonValue | null }): Unit[] {
  return Array.isArray(item.units) ? (item.units as unknown as Unit[]) : [];
}

/**
 * Amount before VAT and VAT of every line. Lines saved before these were stored
 * get their share of the note's VAT; without a note VAT it stays unknown.
 */
function lineFigures(
  note: { vatAmount: Prisma.Decimal | null },
  items: Array<{ unitCost: Prisma.Decimal; quantity: number; amount: Prisma.Decimal | null; vatAmount: Prisma.Decimal | null }>
) {
  const amounts = items.map((it) => num(it.amount) ?? toBaht(toSatang(it.unitCost.toNumber()) * it.quantity));
  const shares = note.vatAmount ? shareVat(note.vatAmount.toNumber(), amounts) : null;
  return items.map((it, i) => ({
    amount: amounts[i]!,
    vat: num(it.vatAmount) ?? shares?.[i] ?? null,
  }));
}

const plus = (a: number, b: number | null) => (b === null ? null : toBaht(toSatang(a) + toSatang(b)));

function formatItem(item: DetailItemRow, { amount, vat }: { amount: number; vat: number | null }) {
  const unitCost = item.unitCost.toNumber();
  return {
    id: item.id,
    delivery_note_id: item.deliveryNoteId,
    item_type: item.itemType,
    description: item.description,
    quantity: item.quantity,
    unit_cost: unitCost,
    // Whole line: before VAT, VAT, including VAT
    amount,
    vat_amount: vat,
    total: plus(amount, vat),
    selling_price: num(item.sellingPrice),
    part_number: item.partNumber,
    list_price: num(item.listPrice),
    discount_percent: num(item.discountPercent),
    addon_id: item.addonId,
    model_version: item.modelVersion,
    model_code: item.modelCode,
    color: item.color,
    year: item.year,
    units: unitsOf(item),
    created_at: item.createdAt,
    motorcycles: item.motorcycles,
  };
}

function formatNote(dn: NoteRow) {
  return {
    id: dn.id,
    note_number: dn.noteNumber,
    supplier_name: dn.supplierName,
    received_date: dn.receivedDate,
    received_by_user_id: dn.receivedByUserId,
    notes: dn.notes,
    status: dn.status,
    document_type: dn.documentType,
    supplier_doc_number: dn.supplierDocNumber,
    document_date: dn.documentDate,
    due_date: dn.dueDate,
    payment_terms: dn.paymentTerms,
    supplier_tax_id: dn.supplierTaxId,
    supplier_branch: dn.supplierBranch,
    supplier_account_code: dn.supplierAccountCode,
    order_number: dn.orderNumber,
    order_date: dn.orderDate,
    picking_slip_number: dn.pickingSlipNumber,
    carrier: dn.carrier,
    vat_rate: num(dn.vatRate),
    prices_include_vat: dn.pricesIncludeVat,
    subtotal: num(dn.subtotal),
    vat_amount: num(dn.vatAmount),
    grand_total: num(dn.grandTotal),
    document_total: num(dn.documentTotal),
    stock_posted: dn.stockPosted,
    bike_scan: dn.bikeScan,
    submitted_at: dn.submittedAt,
    expected_count: dn.expectedCount,
    verified_at: dn.verifiedAt,
    created_at: dn.createdAt,
    updated_at: dn.updatedAt,
  };
}

// ─── Validation and preparation ───────────────────────────────────────────────

/** Unit price after discount, as typed (with or without VAT). */
function typedPriceOf(item: DeliveryNoteItemInput): number {
  return item.list_price !== undefined
    ? discountedUnitCost(item.list_price, item.discount_percent ?? 0)
    : item.unit_cost!;
}

function priceNote(input: CreateDeliveryNoteInput, vatRate: number): PricedDocument {
  const priced = priceDocument({
    lines: input.items.map((it) => ({ price: typedPriceOf(it), quantity: it.quantity })),
    vatRate,
    includesVat: input.prices_include_vat ?? false,
    paper: {
      subtotal: input.document_subtotal,
      vat: input.document_vat,
      total: input.document_total,
    },
  });
  const { totals, calculated } = priced;
  if (priced.inconsistent) {
    throw httpError(
      400,
      `ราคาก่อน VAT ${totals.subtotal.toFixed(2)} บวก VAT ${totals.vat.toFixed(2)} ไม่เท่ากับยอดรวม VAT ${totals.total.toFixed(2)}`
    );
  }
  if (totals.subtotal < 0) throw httpError(400, "ยอด VAT มากกว่ายอดรวม");
  if (totals.vat < 0) {
    throw httpError(400, "ยอดรวม VAT น้อยกว่าราคาก่อน VAT (VAT ติดลบ) กรุณาตรวจยอดจากเอกสาร");
  }
  if (priced.differs && !input.accept_total_mismatch) {
    throw httpError(
      409,
      `ยอดจากรายการ (ก่อน VAT ${calculated.subtotal.toFixed(2)} VAT ${calculated.vat.toFixed(2)} รวม ${calculated.total.toFixed(2)}) ` +
        `ไม่ตรงกับเอกสาร (ก่อน VAT ${totals.subtotal.toFixed(2)} VAT ${totals.vat.toFixed(2)} รวม ${totals.total.toFixed(2)})`
    );
  }
  return priced;
}

/** Item rows to store, with frame/engine numbers paired up and normalised. */
function prepareItems(input: CreateDeliveryNoteInput, priced: PricedDocument) {
  return input.items.map((item, index) => {
    const isBike = item.item_type === "motorcycle";
    let units: Unit[] | undefined;

    if (isBike) {
      const chassis = item.chassis_numbers ?? [];
      const engines = item.engine_numbers ?? [];
      if (chassis.length !== item.quantity || engines.length !== item.quantity) {
        throw httpError(
          400,
          `รถ "${item.description}" ต้องมีเลขตัวถังและเลขเครื่องยนต์อย่างละ ${item.quantity} รายการ`
        );
      }
      units = chassis.map((c, i) => ({
        chassis_number: normalizeCode(c),
        engine_number: normalizeCode(engines[i]!),
      }));
    }

    return {
      itemType: item.item_type,
      description: item.description,
      quantity: item.quantity,
      unitCost: priced.lines[index]!.unitCost,
      amount: priced.lines[index]!.amount,
      vatAmount: priced.lines[index]!.vat,
      sortOrder: index,
      sellingPrice: item.selling_price,
      partNumber: !isBike && item.part_number ? normalizeCode(item.part_number) : undefined,
      listPrice: item.list_price ?? item.unit_cost,
      discountPercent:
        item.list_price !== undefined ? (item.discount_percent ?? 0) : undefined,
      addonId: isBike ? undefined : item.addon_id,
      modelVersion: isBike && item.model_version ? normalizeCode(item.model_version) : undefined,
      modelCode: isBike && item.model_code ? normalizeCode(item.model_code) : undefined,
      color: isBike ? item.color : undefined,
      year: isBike ? item.year : undefined,
      units: units as unknown as Prisma.InputJsonValue | undefined,
    };
  });
}

function prepareHeader(input: CreateDeliveryNoteInput, vatRate: number, { totals }: PricedDocument) {
  const fromPaper =
    input.document_subtotal != null || input.document_vat != null || input.document_total != null;
  const date = (d: string | null | undefined) => (d ? new Date(d) : null);
  return {
    supplierName: input.supplier_name,
    receivedDate: new Date(input.received_date),
    notes: input.notes ?? null,
    documentType: input.document_type ?? null,
    supplierDocNumber: input.supplier_doc_number ?? null,
    documentDate: date(input.document_date),
    dueDate: date(input.due_date),
    paymentTerms: input.payment_terms ?? null,
    supplierTaxId: input.supplier_tax_id ?? null,
    supplierBranch: input.supplier_branch ?? null,
    supplierAccountCode: input.supplier_account_code ?? null,
    orderNumber: input.order_number ?? null,
    orderDate: date(input.order_date),
    pickingSlipNumber: input.picking_slip_number ?? null,
    carrier: input.carrier ?? null,
    vatRate,
    pricesIncludeVat: input.prices_include_vat ?? false,
    subtotal: totals.subtotal,
    vatAmount: totals.vat,
    grandTotal: totals.total,
    documentTotal: fromPaper ? totals.total : null,
  };
}

/** Everything to store for a note, checked and calculated. */
function prepareNote(input: CreateDeliveryNoteInput) {
  const vatRate = input.vat_rate ?? getVatRate();
  const priced = priceNote(input, vatRate);
  return { items: prepareItems(input, priced), header: prepareHeader(input, vatRate, priced) };
}

/** The note (not cancelled) that already holds this supplier document, if any. */
export async function findExistingDocument(
  doc: { number?: string | null; supplierName?: string | null; supplierTaxId?: string | null },
  excludeId?: string,
  db: Tx = prisma
) {
  if (!doc.number) return null;
  const sameSupplier = [
    ...(doc.supplierName ? [{ supplierName: doc.supplierName }] : []),
    ...(doc.supplierTaxId ? [{ supplierTaxId: doc.supplierTaxId }] : []),
  ];
  if (sameSupplier.length === 0) return null;
  return db.deliveryNote.findFirst({
    where: {
      supplierDocNumber: doc.number,
      status: { not: "cancelled" },
      OR: sameSupplier,
      ...(excludeId && { id: { not: excludeId } }),
    },
    select: { id: true, noteNumber: true, status: true },
  });
}

async function assertNotReceivedBefore(
  tx: Tx,
  input: CreateDeliveryNoteInput,
  items: ReturnType<typeof prepareItems>,
  excludeId?: string
) {
  const existing = await findExistingDocument(
    {
      number: input.supplier_doc_number,
      supplierName: input.supplier_name,
      supplierTaxId: input.supplier_tax_id,
    },
    excludeId,
    tx
  );
  if (existing) {
    throw httpError(
      409,
      `เอกสารเลขที่ ${input.supplier_doc_number} รับเข้าไว้แล้วในใบรับ ${existing.noteNumber}`
    );
  }

  const units = items.flatMap((it) => unitsOf({ units: (it.units ?? null) as Prisma.JsonValue }));
  if (units.length === 0) return;

  const seen = new Set<string>();
  for (const u of units) {
    for (const [label, value] of [
      ["เลขตัวถัง", u.chassis_number],
      ["เลขเครื่องยนต์", u.engine_number],
    ] as const) {
      const key = `${label}:${value}`;
      if (seen.has(key)) throw httpError(400, `${label} ${value} ซ้ำกันในใบเดียวกัน`);
      seen.add(key);
    }
  }

  await assertUnitsNotInStock(tx, units);
  const scanning = await tx.deliveryNoteBike.findFirst({
    where: {
      chassisNumber: { in: units.map((u) => u.chassis_number) },
      deliveryNote: { status: "pending" },
    },
    select: { chassisNumber: true, deliveryNote: { select: { noteNumber: true } } },
  });
  if (scanning) {
    throw httpError(
      409,
      `รถเลขตัวถัง ${scanning.chassisNumber} อยู่ในใบรับ ${scanning.deliveryNote.noteNumber} ที่กำลังรับอยู่`
    );
  }

  // Bikes on other notes that are still waiting to be verified
  const waiting = await tx.deliveryNoteItem.findMany({
    where: {
      itemType: "motorcycle",
      deliveryNote: {
        status: "pending",
        stockPosted: false,
        ...(excludeId && { id: { not: excludeId } }),
      },
    },
    select: { units: true, deliveryNote: { select: { noteNumber: true } } },
  });
  for (const row of waiting) {
    for (const u of unitsOf(row)) {
      if (seen.has(`เลขตัวถัง:${u.chassis_number}`) || seen.has(`เลขเครื่องยนต์:${u.engine_number}`)) {
        throw httpError(
          409,
          `รถเลขตัวถัง ${u.chassis_number} อยู่ในใบรับ ${row.deliveryNote.noteNumber} ที่รอตรวจรับแล้ว`
        );
      }
    }
  }
}

async function assertUnitsNotInStock(tx: Tx, units: Unit[]) {
  const existing = await tx.motorcycle.findFirst({
    where: {
      OR: [
        { chassisNumber: { in: units.map((u) => u.chassis_number) } },
        { engineNumber: { in: units.map((u) => u.engine_number) } },
      ],
    },
    select: { chassisNumber: true, engineNumber: true },
  });
  if (existing) {
    throw httpError(
      409,
      `มีรถเลขตัวถัง ${existing.chassisNumber} / เลขเครื่องยนต์ ${existing.engineNumber} อยู่ในระบบแล้ว`
    );
  }
}

// ─── Stock ────────────────────────────────────────────────────────────────────

/**
 * Stock item a received part belongs to, or null when it is new. Part numbers
 * decide; names are only used for items without one, because different parts
 * often share a name. A part and an accessory of the same name are the same item:
 * the type on a note is easily left at its default.
 */
async function findStockItem(
  tx: Tx,
  item: { addonId?: string | null; partNumber?: string | null; description: string }
) {
  if (item.addonId) {
    const chosen = await tx.addon.findUnique({ where: { id: item.addonId } });
    if (!chosen || chosen.type === "service") {
      throw httpError(409, `ไม่พบรายการสต็อกที่เลือกไว้สำหรับ "${item.description}"`);
    }
    if (item.partNumber && chosen.sku && normalizeCode(chosen.sku) !== item.partNumber) {
      throw httpError(
        409,
        `"${item.description}" รหัส ${item.partNumber} ไม่ตรงกับรายการสต็อกที่เลือกไว้ (${chosen.sku})`
      );
    }
    if (item.partNumber && !chosen.sku) {
      // The number will be written onto this item, so nothing else may have it
      const taken = await tx.addon.findUnique({ where: { sku: item.partNumber } });
      if (taken) {
        throw httpError(409, `รหัส ${item.partNumber} มีอยู่แล้วในสต็อกที่รายการ "${taken.name}"`);
      }
    }
    return chosen;
  }

  if (item.partNumber) {
    const bySku = await tx.addon.findUnique({ where: { sku: item.partNumber } });
    if (bySku?.type === "service") {
      throw httpError(409, `รหัส ${item.partNumber} ถูกใช้กับรายการบริการ "${bySku.name}" อยู่`);
    }
    return bySku;
  }

  const byName = await tx.addon.findMany({
    where: { name: item.description, type: { not: "service" } },
  });
  const withoutCode = byName.filter((a) => !a.sku);
  const candidates = withoutCode.length > 0 ? withoutCode : byName;
  if (candidates.length > 1) {
    throw httpError(
      409,
      `มีสินค้าชื่อ "${item.description}" มากกว่าหนึ่งรายการในสต็อก กรุณาเลือกรายการที่จะรวม หรือระบุรหัสอะไหล่`
    );
  }
  return candidates[0] ?? null;
}

/** Put the goods of a note into stock: add up the parts, create the motorcycles. */
async function postStock(tx: Tx, note: { vatAmount: Prisma.Decimal | null }, items: ItemRow[]) {
  const figures = lineFigures(note, items);
  const lines = items.map((item, i) => {
    const lineVat = figures[i]!.vat;
    return { item, costVat: lineVat === null ? null : toBaht(Math.round(toSatang(lineVat) / item.quantity)) };
  });
  const bikes = lines.filter(({ item }) => item.itemType === "motorcycle");
  const parts = lines.filter(({ item }) => item.itemType !== "motorcycle");

  const units = items.flatMap(unitsOf);
  if (units.length > 0) await assertUnitsNotInStock(tx, units);

  // Stock items are locked in id order, as sales do, so the two never wait for each other
  const known = await Promise.all(parts.map(({ item }) => findStockItem(tx, item)));
  const ids = [...new Set(known.flatMap((a) => a?.id ?? []))].sort();
  if (ids.length > 0) {
    await tx.$queryRaw`SELECT id FROM addons WHERE id IN (${Prisma.join(ids)}) ORDER BY id FOR UPDATE`;
  }

  // Free goods last: when the same new part is also bought on this note, its
  // price comes from the line that has one
  parts.sort((a, b) => Number(a.item.unitCost.isZero()) - Number(b.item.unitCost.isZero()));
  for (const { item, costVat } of parts) {
    const isFree = item.unitCost.isZero();
    // Looked up again: an earlier line may have created it
    const existing = await findStockItem(tx, item);
    if (!existing && isFree && !item.sellingPrice) {
      throw httpError(409, `กรุณาใส่ราคาขายของ "${item.description}" (ของแถมไม่มีราคาทุนให้คิดราคาขาย)`);
    }
    const stockItem = existing
      ? await tx.addon.update({
          where: { id: existing.id },
          data: {
            stockQty: { increment: item.quantity },
            // Free pieces don't make the ones already bought free
            ...(!isFree && { costPrice: item.unitCost, costVat }),
            ...(item.sellingPrice && { price: item.sellingPrice }),
            ...(!existing.sku && item.partNumber && { sku: item.partNumber }),
          },
        })
      : await tx.addon.create({
          data: {
            name: item.description.slice(0, 255),
            type: item.itemType === "accessory" ? "accessory" : "part",
            sku: item.partNumber,
            costPrice: item.unitCost,
            costVat,
            price:
              item.sellingPrice ??
              item.unitCost.add(costVat ?? 0).mul(NEW_PART_MARKUP).toDecimalPlaces(2),
            stockQty: item.quantity,
          },
        });
    await tx.deliveryNoteItem.update({
      where: { id: item.id },
      data: { addonId: stockItem.id },
    });
  }

  for (const { item, costVat } of bikes) {
    await tx.motorcycle.createMany({
      data: unitsOf(item).map((u) => ({
        brand: "Yamaha",
        model: item.description,
        year: item.year ?? new Date().getFullYear(),
        chassisNumber: u.chassis_number,
        engineNumber: u.engine_number,
        color: item.color ?? "ไม่ระบุ",
        modelVersion: item.modelVersion,
        modelCode: item.modelCode,
        costPrice: item.unitCost,
        costVat,
        // Without one the owner sets it for each bike in stock
        sellingPrice: item.sellingPrice,
        status: "in_stock" as const,
        deliveryNoteItemId: item.id,
      })),
    });
  }
  await fillFromCards(tx, bikes.map(({ item }) => item.modelVersion));
}

/**
 * Move a pending note on. Only one of two simultaneous requests can succeed, and
 * with `expectedUpdatedAt` only while the note is still as the user saw it.
 */
async function claimPendingNote(
  tx: Tx,
  id: string,
  data: Prisma.DeliveryNoteUncheckedUpdateManyInput,
  expectedUpdatedAt?: string
) {
  const claimed = await tx.deliveryNote.updateMany({
    where: {
      id,
      status: "pending",
      ...(expectedUpdatedAt && { updatedAt: new Date(expectedUpdatedAt) }),
    },
    data,
  });
  if (claimed.count === 1) return;
  const note = await tx.deliveryNote.findUnique({ where: { id }, select: { status: true } });
  throw httpError(
    409,
    note?.status === "pending"
      ? "ใบรับสินค้านี้ถูกแก้ไขหลังจากที่คุณเปิด กรุณาตรวจรายการใหม่"
      : "ใบรับนี้ไม่ได้อยู่ในสถานะรอตรวจรับแล้ว"
  );
}

/** Verify a pending note and put its goods into stock. */
async function verifyNote(
  tx: Tx,
  id: string,
  userId: string,
  { notes, expected_updated_at }: Partial<UpdateDeliveryNoteInput> = {}
) {
  await claimPendingNote(
    tx,
    id,
    {
      status: "verified",
      verifiedByUserId: userId,
      verifiedAt: new Date(),
      ...(notes !== undefined && { notes }),
    },
    expected_updated_at
  );

  const note = await tx.deliveryNote.findUniqueOrThrow({
    where: { id },
    include: { items: { include: { motorcycles: true }, orderBy: { sortOrder: "asc" } } },
  });
  if (note.stockPosted) return; // made before stock was tied to verification

  await postStock(tx, note, note.items);
  await tx.deliveryNote.update({ where: { id }, data: { stockPosted: true } });
}

// ─── Create / edit ────────────────────────────────────────────────────────────

/** Next free GRN-YYYYMMDD-001 of the day. Two notes at one moment can get the same: retry on the unique index. */
export async function nextNoteNumber(tx: Tx, receivedDate: string): Promise<string> {
  const prefix = `GRN-${receivedDate.replaceAll("-", "")}-`;
  const rows = await tx.deliveryNote.findMany({
    where: { noteNumber: { startsWith: prefix } },
    select: { noteNumber: true },
  });
  const last = Math.max(0, ...rows.map((r) => Number(r.noteNumber.slice(prefix.length)) || 0));
  return `${prefix}${String(last + 1).padStart(3, "0")}`;
}

export const isUniqueViolation = (err: unknown, field: string) =>
  err instanceof Prisma.PrismaClientKnownRequestError &&
  err.code === "P2002" &&
  String(err.meta?.["target"] ?? "").includes(field);

export const TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 };

export async function createDeliveryNote(input: CreateDeliveryNoteInput, userId: string) {
  const { items, header } = prepareNote(input);

  const create = () =>
    prisma.$transaction(async (tx) => {
      await assertNotReceivedBefore(tx, input, items);
      for (const item of items) {
        // Surface an unknown or ambiguous stock item now, not at verification
        if (item.itemType !== "motorcycle") await findStockItem(tx, item);
      }

      const note = await tx.deliveryNote.create({
        data: {
          ...header,
          noteNumber: input.note_number ?? (await nextNoteNumber(tx, input.received_date)),
          receivedByUserId: userId,
          status: "pending",
          stockPosted: false,
        },
      });
      await tx.deliveryNoteItem.createMany({
        data: items.map((it) => ({ ...it, deliveryNoteId: note.id })),
      });
      if (input.verify_now) await verifyNote(tx, note.id, userId);
      return note.id;
    }, TX_OPTIONS);

  for (let attempt = 1; ; attempt++) {
    try {
      return await getDeliveryNote(await create());
    } catch (err) {
      if (isUniqueViolation(err, "note_number")) {
        if (input.note_number) {
          throw httpError(409, `มีเลขที่ใบรับ ${input.note_number} อยู่แล้ว`);
        }
        // Someone else took the generated number at the same moment
        if (attempt < 4) continue;
      }
      throw err;
    }
  }
}

const NOT_THIS_SCREEN = "ใบนี้เป็นใบรับรถแบบสแกน กรุณาทำรายการในหน้ารับรถ";

/** Replace the contents of a note that has not been verified yet. */
export async function replaceDeliveryNote(id: string, input: ReplaceDeliveryNoteInput, userId: string) {
  const { items, header } = prepareNote(input);

  await prisma.$transaction(async (tx) => {
    // Updating first takes the row lock, so a verify at the same time waits
    const claimed = await tx.deliveryNote.updateMany({
      where: {
        id,
        status: "pending",
        stockPosted: false,
        bikeScan: false,
        ...(input.expected_updated_at && { updatedAt: new Date(input.expected_updated_at) }),
      },
      data: {
        ...header,
        ...(input.note_number && { noteNumber: input.note_number }),
        // Also when only the items change: a verify checks it
        updatedAt: new Date(),
      },
    });
    if (claimed.count !== 1) {
      const note = await tx.deliveryNote.findUnique({ where: { id } });
      if (!note) throw httpError(404, "ไม่พบใบรับสินค้า");
      if (note.bikeScan) throw httpError(409, NOT_THIS_SCREEN);
      throw httpError(
        409,
        note.status === "pending" && !note.stockPosted
          ? "ใบรับสินค้านี้ถูกแก้ไขหลังจากที่คุณเปิด กรุณาเปิดใหม่แล้วตรวจอีกครั้ง"
          : "แก้ไขได้เฉพาะใบรับที่ยังไม่ได้รับของเข้าสต็อก"
      );
    }

    await assertNotReceivedBefore(tx, input, items, id);
    for (const item of items) {
      if (item.itemType !== "motorcycle") await findStockItem(tx, item);
    }

    await tx.deliveryNoteItem.deleteMany({ where: { deliveryNoteId: id } });
    await tx.deliveryNoteItem.createMany({
      data: items.map((it) => ({ ...it, deliveryNoteId: id })),
    });
    if (input.verify_now) await verifyNote(tx, id, userId);
  }, TX_OPTIONS).catch((err: unknown) => {
    if (isUniqueViolation(err, "note_number")) {
      throw httpError(409, `มีเลขที่ใบรับ ${input.note_number} อยู่แล้ว`);
    }
    throw err;
  });

  return getDeliveryNote(id);
}

// ─── Read ─────────────────────────────────────────────────────────────────────

export async function listDeliveryNotes(input: ListDeliveryNotesInput) {
  const { page, limit, status, goods, stage, supplier, search, date_from, date_to } = input;
  const skip = (page - 1) * limit;

  const where: Prisma.DeliveryNoteWhereInput = {};
  if (status) where.status = status;
  if (goods) {
    const withBikes: Prisma.DeliveryNoteWhereInput = {
      OR: [{ bikeScan: true }, { documentType: "motorcycle" }, { items: { some: { itemType: "motorcycle" } } }],
    };
    where.AND = [goods === "motorcycle" ? withBikes : { NOT: withBikes }];
  }
  if (stage) {
    where.status = "pending";
    where.NOT = { bikeScan: true, submittedAt: stage === "receiving" ? { not: null } : null };
    if (stage === "receiving") where.bikeScan = true;
  }
  if (supplier) where.supplierName = { contains: supplier };
  if (search) {
    where.OR = [
      { supplierName: { contains: search } },
      { noteNumber: { contains: search } },
      { supplierDocNumber: { contains: search } },
      { items: { some: { partNumber: { contains: search } } } },
      { items: { some: { motorcycles: { some: { chassisNumber: { contains: search } } } } } },
      { bikes: { some: { chassisNumber: { contains: search } } } },
    ];
  }
  if (date_from || date_to) {
    where.receivedDate = {
      ...(date_from && { gte: new Date(date_from) }),
      ...(date_to && { lte: new Date(date_to) }),
    };
  }

  const [notes, total] = await Promise.all([
    prisma.deliveryNote.findMany({
      where,
      skip,
      take: limit,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      include: {
        receivedBy: { select: { id: true, name: true, email: true } },
        _count: { select: { items: true } },
      },
    }),
    prisma.deliveryNote.count({ where }),
  ]);
  const [progress, bikeCounts] = await Promise.all([
    bikeProgress(notes.filter((n) => n.bikeScan).map((n) => n.id)),
    countBikes(notes.filter((n) => !n.bikeScan).map((n) => n.id)),
  ]);

  return {
    data: notes.map((n) => ({
      ...formatNote(n),
      received_by: n.receivedBy,
      item_count: n._count.items,
      ...(!n.bikeScan && { bike_count: bikeCounts.get(n.id) ?? 0 }),
      ...(n.bikeScan && { bike_progress: progress.get(n.id) ?? EMPTY_PROGRESS }),
    })),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

/** Per note received on the old form: its motorcycles. One line can hold several of a model. */
async function countBikes(noteIds: string[]) {
  if (noteIds.length === 0) return new Map<string, number>();
  const lines = await prisma.deliveryNoteItem.groupBy({
    by: ["deliveryNoteId"],
    where: { deliveryNoteId: { in: noteIds }, itemType: "motorcycle" },
    _sum: { quantity: true },
  });
  return new Map(lines.map((l) => [l.deliveryNoteId, l._sum.quantity ?? 0]));
}

const EMPTY_PROGRESS = { listed: 0, received: 0, invoiced: 0 };

/** Per scanned note: bikes on the paper, bikes ticked off, and bikes on a confirmed purchase tax invoice. */
async function bikeProgress(noteIds: string[]) {
  const progress = new Map<string, typeof EMPTY_PROGRESS>();
  if (noteIds.length === 0) return progress;
  const bikes = await prisma.deliveryNoteBike.findMany({
    where: { deliveryNoteId: { in: noteIds } },
    select: {
      deliveryNoteId: true,
      onDocument: true,
      receivedAt: true,
      motorcycle: {
        select: {
          _count: {
            select: {
              purchaseInvoiceItems: {
                where: { activeMotorcycleId: { not: null }, purchaseInvoice: { status: "confirmed" } },
              },
            },
          },
        },
      },
    },
  });
  for (const bike of bikes) {
    const p = progress.get(bike.deliveryNoteId) ?? { ...EMPTY_PROGRESS };
    if (bike.onDocument) p.listed++;
    if (bike.receivedAt) p.received++;
    if (bike.motorcycle && bike.motorcycle._count.purchaseInvoiceItems > 0) p.invoiced++;
    progress.set(bike.deliveryNoteId, p);
  }
  return progress;
}

export async function getDeliveryNote(id: string) {
  const note = await prisma.deliveryNote.findUnique({ where: { id }, include: detailInclude });
  if (!note) throw httpError(404, "ไม่พบใบรับสินค้า");
  const figures = lineFigures(note, note.items);

  return {
    data: {
      ...formatNote(note),
      received_by: note.receivedBy,
      verified_by: note.verifiedBy,
      items: note.items.map((item, i) => formatItem(item, figures[i]!)),
    },
  };
}

/**
 * What the shop already knows about each supplier, from its latest note, so
 * staff don't retype it. Kept per document type because a supplier can bill
 * bikes and parts from different branches.
 */
export async function listSuppliers() {
  const notes = await prisma.deliveryNote.findMany({
    where: { status: { not: "cancelled" } },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    take: 300,
    select: {
      supplierName: true,
      documentType: true,
      supplierTaxId: true,
      supplierBranch: true,
      supplierAccountCode: true,
      paymentTerms: true,
      carrier: true,
      vatRate: true,
      pricesIncludeVat: true,
    },
  });

  const latest = new Map<string, (typeof notes)[number]>();
  for (const n of notes) {
    const key = `${n.supplierName}|${n.documentType ?? ""}`;
    if (!latest.has(key)) latest.set(key, n);
  }
  return {
    data: [...latest.values()].map((n) => ({
      supplier_name: n.supplierName,
      document_type: n.documentType,
      supplier_tax_id: n.supplierTaxId,
      supplier_branch: n.supplierBranch,
      supplier_account_code: n.supplierAccountCode,
      payment_terms: n.paymentTerms,
      carrier: n.carrier,
      vat_rate: num(n.vatRate),
      prices_include_vat: n.pricesIncludeVat,
    })),
  };
}

/** Known details of parts and bike versions, to fill in the form. */
export async function lookupItems(query: {
  part_numbers: string[];
  part_names: string[];
  model_versions: string[];
}) {
  const partNumbers = [...new Set(query.part_numbers.map(normalizeCode))];
  const versions = [...new Set(query.model_versions.map(normalizeCode))];

  const [stockItems, sameName, lastPurchases, bikes] = await Promise.all([
    prisma.addon.findMany({ where: { sku: { in: partNumbers }, type: { not: "service" } } }),
    prisma.addon.findMany({
      where: { name: { in: query.part_names }, type: { not: "service" } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { id: true, name: true, type: true, sku: true, price: true, stockQty: true },
    }),
    prisma.deliveryNoteItem.findMany({
      where: { partNumber: { in: partNumbers }, deliveryNote: { status: { not: "cancelled" } } },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: 1000,
      select: { partNumber: true, description: true, listPrice: true, discountPercent: true, deliveryNote: { select: { pricesIncludeVat: true } } },
    }),
    prisma.motorcycle.findMany({
      where: { modelVersion: { in: versions }, costPrice: { not: null } },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      take: 1000,
      select: {
        modelVersion: true,
        modelCode: true,
        model: true,
        color: true,
        costPrice: true,
        costVat: true,
        sellingPrice: true,
      },
    }),
  ]);

  return {
    parts: partNumbers.map((partNumber) => {
      const stock = stockItems.find((a) => normalizeCode(a.sku!) === partNumber);
      const last = lastPurchases.find((p) => p.partNumber === partNumber);
      return {
        part_number: partNumber,
        in_stock: !!stock,
        name: stock?.name ?? last?.description ?? null,
        item_type: stock?.type ?? null,
        stock_qty: stock?.stockQty ?? null,
        active: stock?.active ?? null,
        selling_price: stock ? stock.price.toNumber() : null,
        last_list_price: num(last?.listPrice),
        last_price_includes_vat: last?.deliveryNote.pricesIncludeVat ?? false,
        last_discount_percent: num(last?.discountPercent),
      };
    }),
    // Stock with the same name. Without a part number the goods go to one of
    // these; with one, staff may put them on an item that has no number yet.
    same_name: sameName.map((a) => ({
      id: a.id,
      name: a.name,
      item_type: a.type,
      part_number: a.sku,
      selling_price: a.price.toNumber(),
      stock_qty: a.stockQty,
    })),
    bikes: versions.flatMap((version) => {
      const same = bikes.filter((b) => b.modelVersion === version);
      if (same.length === 0) return [];
      const colors = new Map<string, string>();
      for (const b of same) {
        if (b.modelCode && !colors.has(b.modelCode)) colors.set(b.modelCode, b.color);
      }
      return [
        {
          model_version: version,
          model: same[0]!.model,
          last_unit_cost: same[0]!.costPrice!.toNumber(),
          last_unit_vat: num(same[0]!.costVat),
          selling_price: num(same.find((b) => b.sellingPrice)?.sellingPrice),
          colors: [...colors].map(([model_code, color]) => ({ model_code, color })),
        },
      ];
    }),
  };
}

/**
 * Read a supplier's document from a photo or from pasted text, and add what the
 * shop already knows about its parts and bikes. Nothing is saved.
 */
export async function readDocument(source: { photo: Buffer } | { text: string }) {
  const fromPhoto = "photo" in source;
  // This form has no place for the picture of the table
  const { sheets: _sheets, ...doc } = fromPhoto
    ? await readDocumentPhoto(source.photo)
    : { ...parseDocumentText(source.text), check: [] as string[], sheets: [] };

  if (doc.parts.length === 0 && doc.bikes.length === 0) {
    throw httpError(
      422,
      fromPhoto
        ? "อ่านรายการในรูปไม่ได้ ลองถ่ายใหม่ให้ตรง เต็มใบ และมีแสงพอ หรือกรอกเอง"
        : "ไม่พบรายการสินค้าในข้อความที่วาง"
    );
  }

  const known = await lookupItems({
    part_numbers: doc.parts.map((p) => p.part_number),
    part_names: doc.parts.map((p) => p.description),
    model_versions: doc.bikes.flatMap((b) => b.model_version ?? []),
  });
  const existing = await findExistingDocument({
    number: doc.supplier_doc_number,
    supplierName: doc.supplier_name,
    supplierTaxId: doc.supplier_tax_id,
  });

  return {
    data: {
      ...doc,
      parts: doc.parts.map((p) => {
        const match = known.parts.find((k) => k.part_number === p.part_number);
        if (match?.name) {
          return {
            ...p,
            description: match.name,
            check: p.check.filter((c) => c !== "part_number" && c !== "description"),
          };
        }
        // Not seen before: either a new part or a misread number
        return fromPhoto ? { ...p, check: [...new Set([...p.check, "part_number"])] } : p;
      }),
      bikes: doc.bikes.map(({ seen: _seen, place: _place, ...b }: ReadBike) => {
        if (!fromPhoto) {
          // Pasted characters are exact; only missing values need attention
          return { ...b, check: b.check.filter((c) => !b[c as keyof typeof b]) };
        }
        const match = known.bikes.find((k) => k.model_version === b.model_version);
        const color = match?.colors.find((c) => c.model_code === b.model_code);
        const sure = [...(match ? ["model_version", "description"] : []), ...(color ? ["model_code", "color"] : [])];
        return {
          ...b,
          description: match?.model ?? b.description,
          color: color?.color ?? b.color,
          check: b.check.filter((c) => !sure.includes(c)),
        };
      }),
      known,
      existing_note: existing ? { id: existing.id, note_number: existing.noteNumber } : null,
    },
  };
}

// ─── Verify / cancel ──────────────────────────────────────────────────────────

export async function updateDeliveryNote(
  id: string,
  input: UpdateDeliveryNoteInput,
  userId: string
) {
  const note = await prisma.deliveryNote.findUnique({
    where: { id },
    include: { items: { include: { motorcycles: true } } },
  });

  if (!note) throw httpError(404, "ไม่พบใบรับสินค้า");

  if (note.bikeScan) throw httpError(409, NOT_THIS_SCREEN);
  if (note.status !== "pending") {
    throw httpError(
      422,
      note.status === "verified" ? "ใบรับสินค้านี้ตรวจรับไปแล้ว" : "ใบรับสินค้านี้ถูกยกเลิกไปแล้ว"
    );
  }

  if (input.status === "verified") {
    await prisma.$transaction((tx) => verifyNote(tx, id, userId, input), TX_OPTIONS);
    return getDeliveryNote(id);
  }

  await prisma.$transaction(async (tx) => {
    await claimPendingNote(
      tx,
      id,
      { status: "cancelled", ...(input.notes !== undefined && { notes: input.notes }) },
      input.expected_updated_at
    );
    if (note.stockPosted) await takeBackStock(tx, note.items);
  }, TX_OPTIONS);

  return getDeliveryNote(id);
}

/**
 * Older pending notes put their goods in stock on creation, so cancelling one
 * has to take them out again.
 */
async function takeBackStock(tx: Tx, items: ItemRow[]) {
  for (const item of items) {
    for (const m of item.motorcycles) {
      if (m.status !== "in_stock") {
        throw httpError(
          409,
          `รถเลขตัวถัง ${m.chassisNumber} จากใบนี้ขายหรือจองไปแล้ว ต้องยกเลิกการขายหรือการจองก่อน`
        );
      }
      const sales = await tx.sale.count({ where: { motorcycleId: m.id } });
      if (sales > 0) {
        // A cancelled sale still references the bike, so it can't be deleted
        throw httpError(
          409,
          `รถเลขตัวถัง ${m.chassisNumber} จากใบนี้มีประวัติการขาย นำออกจากสต็อกอัตโนมัติไม่ได้`
        );
      }
      await tx.motorcycle.delete({ where: { id: m.id } });
    }

    if (item.itemType === "part" || item.itemType === "accessory") {
      const addon = await tx.addon.findFirst({
        where: { name: item.description, type: item.itemType },
      });
      if (addon) {
        const taken = await tx.addon.updateMany({
          where: { id: addon.id, stockQty: { gte: item.quantity } },
          data: { stockQty: { decrement: item.quantity } },
        });
        if (taken.count !== 1) {
          throw httpError(
            409,
            `"${item.description}" เหลือในสต็อก ${addon.stockQty} ชิ้น บางส่วนจากใบนี้ถูกใช้ไปแล้ว`
          );
        }
      }
    }
  }
}
