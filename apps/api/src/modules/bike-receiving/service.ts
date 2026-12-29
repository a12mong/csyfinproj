import { randomUUID } from "crypto";
import { readFile } from "fs/promises";
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";
import { bangkokNow } from "../../lib/dates.js";
import { discardFile, forgetLabelPhotos, formatFile, keepElsewhere, moveLabelPhotos, saveMadePicture, saveReceivingFile, shrinkPicture } from "../../lib/receiving-files.js";
import {
  findExistingDocument,
  isUniqueViolation,
  nextNoteNumber,
  readDocumentFile,
  TX_OPTIONS,
  FIELDS,
  kindsInStock,
  settleBikes,
  type Field,
  type Place,
  type SeenBike,
  type Settling,
} from "../grn/index.js";
import {
  addCard,
  type Card,
  formatCard,
  nearCard,
  UNKNOWN_COLOR,
  UNKNOWN_MODEL,
} from "../bike-cards/index.js";
import { FRAME_LENGTH, brandOf, codeFits, engineParts, frameModel, modelOf, parseBikeCode, type BikeCode } from "./bike-code.js";
import { matchMisread, nearlySame, readAgain } from "./misread.js";
import type {
  AddBikeInput,
  ApproveInput,
  BikeUpdate,
  CreateBikeNoteInput,
  ScanInput,
  SubmitInput,
  UpdateBikeNoteInput,
} from "./schemas.js";

/**
 * Receiving motorcycles the way the shop does it:
 *
 *   1. open a note and photograph the delivery note that came with the truck.
 *      The bikes, with model, colour, frame and engine number, are taken from
 *      it. This is the only step that is required
 *   2. compare bikes with the paper, as many as staff like: scan the barcode on
 *      a bike, or take a picture of it. Labels differ too much to ask for a scan
 *      of each. The scanned number is the right one: a bike that isn't on the
 *      list, usually because the photo was read wrongly, is received all the
 *      same and compared with the paper once, at the end. Some labels have no
 *      frame number in a barcode, only a short number or the engine number:
 *      those find a bike on the list, and staff choose when they fit none or
 *      more than one
 *   3. submit: every bike on the paper is received, but for those that staff
 *      said were not on the truck. A manager sees which ones nobody compared
 *      with the bike and approves, and only then do the bikes enter stock
 *
 * Brand and model come from the item card of the SKU on the paper
 * (modules/bike-cards); colour and colour code belong to the bike, and not every
 * bike has a code. A bike without a card enters stock all the same and is
 * completed when the card is made. Its selling price is set for each bike by the
 * owner, and its cost comes from the purchase tax invoice
 * (modules/purchase-invoices).
 */

type Tx = Prisma.TransactionClient;

const person = { select: { id: true, name: true } };
const detailInclude = {
  receivedBy: person,
  submittedBy: person,
  verifiedBy: person,
  // Of the paper. Pictures of labels stand with their bikes; those made from a page have madeFromId
  files: { where: { deliveryNoteBikeId: null }, orderBy: { createdAt: "asc" } },
  bikes: {
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: {
      receivedBy: person,
      labelPhotos: { orderBy: { createdAt: "asc" } },
      motorcycle: {
        select: {
          status: true,
          brand: true,
          model: true,
          color: true,
          modelVersion: true,
          modelCode: true,
          purchaseInvoiceItems: {
            where: { activeMotorcycleId: { not: null } },
            select: { purchaseInvoice: { select: { id: true, invoiceNumber: true, status: true } } },
          },
        },
      },
    },
  },
} satisfies Prisma.DeliveryNoteInclude;

type NoteDetail = Prisma.DeliveryNoteGetPayload<{ include: typeof detailInclude }>;
type BikeDetail = NoteDetail["bikes"][number];
type BikeRow = Prisma.DeliveryNoteBikeGetPayload<object>;

export type Stage = "receiving" | "submitted" | "approved" | "cancelled";

function stageOf(note: { status: string; submittedAt: Date | null }): Stage {
  if (note.status === "verified") return "approved";
  if (note.status === "cancelled") return "cancelled";
  return note.submittedAt ? "submitted" : "receiving";
}

/** Fields that were read from a photo and nobody has confirmed */
const unsureOf = (bike: { unsure: Prisma.JsonValue | null }): string[] =>
  Array.isArray(bike.unsure) ? (bike.unsure as string[]) : [];

/** Whether a number taken from the paper isn't as long as frame numbers are: a character was left out or added */
const isOdd = (bike: Pick<BikeRow, "chassisNumber" | "onDocument" | "receivedAt" | "scanMethod">) =>
  bike.chassisNumber.length !== FRAME_LENGTH && bike.onDocument && !compared(bike);

/**
 * Fields to look at: those of them that were not read clearly, and odd frame
 * numbers until someone says that they are right. Null on bikes typed by hand,
 * and on those read before it was kept.
 */
function doubtfulOf(bike: Pick<BikeRow, "unsure" | "doubtful" | "chassisNumber" | "onDocument" | "receivedAt" | "scanMethod">): string[] {
  if (Array.isArray(bike.doubtful)) return bike.doubtful as string[];
  return [...new Set([...(isOdd(bike) ? ["chassis_number"] : []), ...unsureOf(bike)])];
}

/** What was read of a bike from a photo, and where: `file` is the picture of the table that `place` is on */
interface Reading {
  /** What the readings came to, before the shop's own models corrected it */
  first: Record<Field, string | null>;
  seen: SeenBike[];
  file: string | null;
  ratio: number;
  place: Place | null;
}
/** With a picture of a table: its shape, and the lines whose frame number could not be read */
interface Unread {
  ratio: number;
  lines: Place[];
}
const readingOf = (bike: { reading: Prisma.JsonValue | null }) => bike.reading as unknown as Reading | null;

/** Lists of fields without those that are settled now */
const without = (bike: BikeRow, sure: { has: (field: string) => boolean }) => ({
  unsure: unsureOf(bike).filter((f) => !sure.has(f)),
  doubtful: doubtfulOf(bike).filter((f) => !sure.has(f)),
});

/** What can be told about a bike from its row alone */
type Counted = Pick<BikeRow, "chassisNumber" | "onDocument" | "receivedAt" | "scanMethod" | "missing">;

/** Whether someone held its numbers against the bike itself: by a scan, or by eye */
const compared = (bike: Pick<Counted, "receivedAt" | "scanMethod">) => !!bike.receivedAt && bike.scanMethod !== "document";

/** Scanned bikes that are probably on the paper under a number read wrongly (paper → scanned). */
function misreadOn(bikes: Counted[]): Map<string, string> {
  return matchMisread(
    bikes.filter((b) => b.onDocument && !b.receivedAt).map((b) => b.chassisNumber),
    bikes.filter((b) => !b.onDocument && b.receivedAt).map((b) => b.chassisNumber)
  );
}

/**
 * Bikes received, missing and too many, against the paper. While a note is `open`
 * the bikes on the paper are received too, unless staff said that one was not on
 * the truck. `misread`: rows of the paper that are a scanned bike as well.
 */
function countBikes(bikes: Counted[], expected: number | null, { open = false, misread = new Map<string, string>() } = {}) {
  const paper = bikes.filter((b) => b.onDocument);
  const received = bikes.filter((b) => b.receivedAt || (open && b.onDocument && !b.missing && !misread.has(b.chassisNumber)));
  const target = Math.max(paper.length, expected ?? 0);
  // Without a list only the number of bikes can be compared
  const found = paper.length > 0 ? received.filter((b) => b.onDocument).length + misread.size : Math.min(received.length, target);
  return {
    received: received.length,
    /** Those of them that someone compared with the bike itself */
    compared: bikes.filter(compared).length,
    on_paper: target,
    missing: target - found,
    extra: target > 0 ? received.length - found : 0,
  };
}

/** What a card settles, whatever was read from the photo */
const CARD_FIELDS = ["model", "model_version"];

/** The item card of a bike */
const cardOf = (cards: Card[], b: { modelVersion: string | null }) =>
  cards.find((c) => c.modelVersion === b.modelVersion) ?? null;

/** Codes, name and colour of a bike: from stock once it is there, before that the name is its item card's. */
function identify(b: Pick<BikeDetail, "chassisNumber" | "model" | "modelVersion" | "modelCode" | "color" | "motorcycle">, cards: Card[]) {
  const stock = b.motorcycle;
  if (stock) {
    return {
      brand: stock.brand,
      model: stock.model === UNKNOWN_MODEL ? null : stock.model,
      model_version: stock.modelVersion,
      model_code: stock.modelCode,
      color: stock.color === UNKNOWN_COLOR ? null : stock.color,
      card: null,
      near_card: null,
    };
  }
  const card = cardOf(cards, b);
  const near = card ? null : nearCard(cards, b.modelVersion);
  return {
    brand: card?.brand ?? brandOf(b.chassisNumber),
    model: card?.model ?? b.model,
    model_version: b.modelVersion,
    model_code: b.modelCode,
    color: b.color,
    card: card && formatCard(card),
    /** Without a card: one whose SKU is nearly the same, for staff to say yes to */
    near_card: near && formatCard(near),
  };
}

function formatBike(b: BikeDetail, cards: Card[]) {
  const invoice = b.motorcycle?.purchaseInvoiceItems[0]?.purchaseInvoice;
  const identity = identify(b, cards);
  const reading = readingOf(b);
  return {
    id: b.id,
    chassis_number: b.chassisNumber,
    engine_number: b.engineNumber,
    ...identity,
    year: b.year,
    on_document: b.onDocument,
    unsure: unsureOf(b).filter((f) => !(identity.card && CARD_FIELDS.includes(f))),
    doubtful: doubtfulOf(b),
    /** Where its cells are on the picture of the paper */
    printed: reading?.file && reading.place && !b.motorcycleId ? { file: reading.file, ratio: reading.ratio, place: reading.place } : null,
    condition_note: b.conditionNote,
    label_photos: b.labelPhotos.map(formatFile),
    /** On the paper, but not on the truck */
    missing: b.missing,
    received_at: b.receivedAt,
    received_by: b.receivedBy,
    scan_method: b.scanMethod,
    motorcycle_id: b.motorcycleId,
    motorcycle_status: b.motorcycle?.status ?? null,
    invoice: invoice ? { id: invoice.id, invoice_number: invoice.invoiceNumber, status: invoice.status } : null,
  };
}

const NOTHING = { model: null, modelVersion: null, modelCode: null, color: null };

function formatNote(n: NoteDetail, cards: Card[], elsewhere: Elsewhere[]) {
  const stage = stageOf(n);
  // Once submitted, staff have said which bikes are the same
  const open = stage === "receiving";
  const misread = open ? misreadOn(n.bikes) : new Map<string, string>();
  const expected = expectedHere(n.expectedCount, elsewhere);
  const counts = countBikes(n.bikes, expected, { open, misread });
  // Lines of the paper without a number that could be read, as long as bikes are missing on the list
  const unlisted = Math.max(0, (expected ?? 0) - n.bikes.filter((b) => b.onDocument).length);
  const unread = n.files.flatMap((f) => {
    const { ratio, lines } = (f.unread as unknown as Unread | null) ?? { ratio: 1, lines: [] };
    return lines.map((place) => ({ file: f.id, ratio, place }));
  });
  const pages = n.files.filter((f) => !f.madeFromId);
  const paperOf = new Map([...misread].map(([read, real]) => [real, n.bikes.find((b) => b.chassisNumber === read)!.id]));
  return {
    id: n.id,
    note_number: n.noteNumber,
    supplier_name: n.supplierName,
    supplier_doc_number: n.supplierDocNumber,
    received_date: n.receivedDate,
    notes: n.notes,
    stage,
    expected_count: n.expectedCount,
    counts,
    return_reason: n.returnReason,
    received_by: n.receivedBy,
    submitted_at: n.submittedAt,
    submitted_by: n.submittedBy,
    approved_at: n.verifiedAt,
    approved_by: n.verifiedBy,
    created_at: n.createdAt,
    updated_at: n.updatedAt,
    files: pages.map(formatFile),
    /** Whether it can't be submitted before the delivery note is photographed */
    needs_photo: pages.length === 0 && !n.photoOptional,
    unread: open ? unread.slice(0, unlisted) : [],
    /** On the paper too, but not on this list: `where` they are already, null when they could be received here now */
    elsewhere: elsewhere.map(({ row, place }) => ({
      chassis_number: row.chassisNumber,
      engine_number: row.engineNumber ?? null,
      ...identify({ ...NOTHING, ...row, motorcycle: null }, cards),
      where: place?.reason ?? null,
      note: place?.note ?? null,
    })),
    bikes: n.bikes.map((b) => ({ ...formatBike(b, cards), looks_like: paperOf.get(b.chassisNumber) ?? null })),
  };
}

export async function getBikeNote(id: string) {
  const note = await prisma.deliveryNote.findFirst({ where: { id, bikeScan: true }, include: detailInclude });
  if (!note) throw httpError(404, "ไม่พบใบรับรถ");
  // Only a note that is still open is compared with the cards
  const cards = stageOf(note) === "approved" ? [] : await prisma.bikeCard.findMany();
  return formatNote(note, cards, stageOf(note) === "cancelled" ? [] : await elsewhereOf(prisma, note));
}

// ─── Changing a note ──────────────────────────────────────────────────────────

const WRONG_STAGE: Record<Stage, string> = {
  receiving: "ใบรับรถนี้ยังไม่ได้ส่งให้ผู้จัดการ",
  submitted: "ใบรับรถนี้ส่งให้ผู้จัดการแล้ว ถ้าต้องแก้ให้ผู้จัดการส่งกลับมาก่อน",
  approved: "ใบรับรถนี้อนุมัติเข้าสต็อกแล้ว",
  cancelled: "ใบรับรถนี้ถูกยกเลิกแล้ว",
};

/**
 * Run a change on a note that is in one of the given stages, holding the note
 * so that two phones scanning at once take turns. Always marks the note as
 * changed: a manager approves only what they saw.
 */
async function changeNote<T>(
  id: string,
  stages: Stage[],
  change: (tx: Tx, note: Prisma.DeliveryNoteGetPayload<{ include: { bikes: true } }>) => Promise<T>,
  expectedUpdatedAt?: string
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM delivery_notes WHERE id = ${id} FOR UPDATE`;
    const note = await tx.deliveryNote.findFirst({
      where: { id, bikeScan: true },
      include: { bikes: { orderBy: { sortOrder: "asc" } } },
    });
    if (!note) throw httpError(404, "ไม่พบใบรับรถ");
    const stage = stageOf(note);
    if (!stages.includes(stage)) throw httpError(409, WRONG_STAGE[stage]);
    if (expectedUpdatedAt && note.updatedAt.getTime() !== new Date(expectedUpdatedAt).getTime()) {
      throw httpError(409, "ใบรับรถนี้ถูกแก้ไขหลังจากที่คุณเปิด กรุณาตรวจรายการอีกครั้ง");
    }
    const result = await change(tx, note);
    await tx.deliveryNote.update({ where: { id }, data: { updatedAt: new Date() } });
    return result;
  }, TX_OPTIONS);
}

async function assertNewDocument(
  doc: { number?: string | null; supplierName: string },
  excludeId?: string,
  db: Tx = prisma
) {
  const existing = await findExistingDocument(doc, excludeId, db);
  if (existing) throw httpError(409, `ใบส่งของเลขที่ ${doc.number} มีอยู่แล้วในใบรับ ${existing.noteNumber}`);
}

export async function createBikeNote(input: CreateBikeNoteInput, userId: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      const note = await prisma.$transaction(async (tx) => {
        await assertNewDocument({ number: input.supplier_doc_number, supplierName: input.supplier_name }, undefined, tx);
        return tx.deliveryNote.create({
          data: {
            noteNumber: await nextNoteNumber(tx, input.received_date),
            bikeScan: true,
            documentType: "motorcycle",
            supplierName: input.supplier_name,
            receivedDate: new Date(input.received_date),
            supplierDocNumber: input.supplier_doc_number ?? null,
            expectedCount: input.expected_count ?? null,
            receivedByUserId: userId,
            status: "pending",
            stockPosted: false,
          },
        });
      }, TX_OPTIONS);
      return await getBikeNote(note.id);
    } catch (err) {
      // Someone else took the number at the same moment
      if (isUniqueViolation(err, "note_number") && attempt < 4) continue;
      throw err;
    }
  }
}

export async function updateBikeNote(id: string, input: UpdateBikeNoteInput) {
  await changeNote(id, ["receiving", "submitted"], async (tx, note) => {
    await assertNewDocument(
      {
        number: input.supplier_doc_number === undefined ? note.supplierDocNumber : input.supplier_doc_number,
        supplierName: input.supplier_name ?? note.supplierName,
      },
      id,
      tx
    );
    await tx.deliveryNote.update({
      where: { id },
      data: {
        supplierName: input.supplier_name,
        receivedDate: input.received_date && new Date(input.received_date),
        supplierDocNumber: input.supplier_doc_number,
        expectedCount: input.expected_count,
        notes: input.notes,
      },
    });
  });
  return getBikeNote(id);
}

// ─── What the shop knows about a model ────────────────────────────────────────

interface KnownModel {
  model: string;
  modelVersion: string | null;
}

/** The shop's bikes by how their frame numbers start: the newest of each SKU, newest first. */
async function knownModels(tx: Tx, chassisNumbers: string[]): Promise<Map<string, KnownModel[]>> {
  const known = new Map<string, KnownModel[]>();
  for (const start of new Set(chassisNumbers.filter((c) => c.length === FRAME_LENGTH).map(frameModel))) {
    known.set(
      start,
      await tx.motorcycle.findMany({
        where: { chassisNumber: { startsWith: start }, model: { not: UNKNOWN_MODEL } },
        distinct: ["modelVersion"],
        orderBy: { createdAt: "desc" },
        select: { model: true, modelVersion: true },
      })
    );
  }
  return known;
}

/** Where a bike already is: in words, and the note it is being received on */
interface Whereabouts {
  reason: string;
  note: { id: string; note_number: string } | null;
}

/** Where a frame number already is, or null when the bike is new to the shop. */
async function whereIs(tx: Tx, chassis: string, noteId: string): Promise<Whereabouts | null> {
  const stock = await tx.motorcycle.findUnique({ where: { chassisNumber: chassis }, select: { status: true } });
  if (stock) return { reason: stock.status === "sold" ? "รถคันนี้อยู่ในระบบแล้ว และขายไปแล้ว" : "รถคันนี้อยู่ในสต็อกแล้ว", note: null };
  const other = await tx.deliveryNoteBike.findFirst({
    where: { chassisNumber: chassis, deliveryNoteId: { not: noteId }, deliveryNote: { status: "pending" } },
    select: { deliveryNote: { select: { id: true, noteNumber: true } } },
  });
  if (!other) return null;
  const { id, noteNumber } = other.deliveryNote;
  return { reason: `รถคันนี้อยู่ในใบรับ ${noteNumber} ที่กำลังรับอยู่`, note: { id, note_number: noteNumber } };
}

/** A bike that was read from a photo of this note, but is not on its list */
interface Elsewhere {
  row: NewBike;
  /** Null when it isn't there any more, e.g. since the other note was cancelled */
  place: Whereabouts | null;
}

/** Bikes on the paper that were left off the list since the shop had them already, and where they are now. */
async function elsewhereOf(tx: Tx, note: { id: string; bikes: Array<{ chassisNumber: string }> }): Promise<Elsewhere[]> {
  const pages = await tx.receivingFile.findMany({
    where: { deliveryNoteId: note.id, elsewhere: { not: Prisma.AnyNull } },
    orderBy: { createdAt: "asc" },
    select: { elsewhere: true },
  });
  const rows = new Map(pages.flatMap((p) => (p.elsewhere as unknown as NewBike[]).map((row) => [row.chassisNumber, row])));
  for (const b of note.bikes) rows.delete(b.chassisNumber);
  const found: Elsewhere[] = [];
  for (const row of rows.values()) found.push({ row, place: await whereIs(tx, row.chassisNumber, note.id) });
  return found;
}

/** How many of the bikes the paper says are for this note: the others are somewhere else already */
const expectedHere = (expected: number | null, elsewhere: Elsewhere[]): number | null =>
  expected && Math.max(0, expected - elsewhere.filter((e) => e.place).length);

// ─── The list ─────────────────────────────────────────────────────────────────

type NewBike = Omit<Prisma.DeliveryNoteBikeCreateManyInput, "deliveryNoteId" | "sortOrder">;

/** What the other bikes on the note with this start of frame number agree on. */
function likeOthers(bikes: BikeRow[], start: string): Partial<KnownModel> | undefined {
  const others = bikes.filter((b) => frameModel(b.chassisNumber) === start && b.model);
  const first = others[0];
  return first && others.every((b) => b.modelVersion === first.modelVersion)
    ? { model: first.model!, modelVersion: first.modelVersion }
    : undefined;
}

/** Add bikes to a note, completed with what the shop knows about their models. */
async function addRows(tx: Tx, note: { id: string; bikes: BikeRow[] }, rows: NewBike[]) {
  const known = await knownModels(tx, rows.map((r) => r.chassisNumber));
  const start = Math.max(0, ...note.bikes.map((b) => b.sortOrder + 1));
  await tx.deliveryNoteBike.createMany({
    data: rows.map((row, i) => {
      const kind = frameModel(row.chassisNumber);
      const same = known.get(kind) ?? [];
      const skus = same.filter((m) => m.modelVersion);
      // Bikes with the same start can be different SKUs: then only the paper can say which
      const model: Partial<KnownModel> | undefined = row.modelVersion
        ? (skus.find((m) => m.modelVersion === row.modelVersion) ?? same.find((m) => !m.modelVersion))
        : skus.length > 1
          ? { model: skus[0]!.model }
          : (skus[0] ?? same[0] ?? likeOthers(note.bikes, kind));
      const unsure = Array.isArray(row.unsure) ? (row.unsure as string[]) : [];
      return {
        ...row,
        // The shop's own name and SKU are surer than what was read from a photo
        model: model?.model ?? row.model,
        modelVersion: model?.modelVersion ?? row.modelVersion,
        // ... but what was seen on a photo decides which SKU it is, and that is settled already
        unsure: row.reading ? unsure : unsure.filter((f) => !(f === "model" && model) && !(f === "model_version" && model?.modelVersion)),
        deliveryNoteId: note.id,
        sortOrder: start + i,
      };
    }),
  });
}

/** Names of the parser's fields → names of a bike's fields */
const FIELD_OF: Record<string, string> = { description: "model" };

/** A bike on the list as the rules for photos want it: what is settled, and of the rest what was read */
function toSettle(bike: BikeRow): Settling {
  const reading = readingOf(bike);
  const settled = new Set(FIELDS.filter((f) => !unsureOf(bike).includes(f)));
  const now: Record<Field, string | null> = {
    chassis_number: bike.chassisNumber,
    engine_number: bike.engineNumber,
    model_version: bike.modelVersion,
    model_code: bike.modelCode,
    color: bike.color,
  };
  for (const field of FIELDS) if (reading && !settled.has(field)) now[field] = reading.first[field];
  return {
    ...now,
    chassis_number: now.chassis_number ?? bike.chassisNumber,
    seen: reading?.seen ?? [],
    engineCell: !!reading?.place?.engine_number,
    settled,
  };
}

/** Everything the shop knows about models: those of its bikes, and its item cards */
async function knownKinds(tx: Tx) {
  const [kinds, cards] = await Promise.all([kindsInStock(tx), tx.bikeCard.findMany({ select: { modelVersion: true } })]);
  return { kinds, cards: cards.map((c) => c.modelVersion) };
}

/**
 * Look again at what was read from the photo, now that a scan or a person has
 * settled something: a start of a frame number, an SKU or an engine that is
 * right for one bike is right for the others of its model.
 */
async function settleAgain(tx: Tx, noteId: string): Promise<void> {
  const bikes = await tx.deliveryNoteBike.findMany({ where: { deliveryNoteId: noteId }, orderBy: { sortOrder: "asc" } });
  // Bikes read before readings were kept stay as they are
  if (!bikes.some((b) => readingOf(b) && unsureOf(b).length > 0)) return;
  const { kinds, cards } = await knownKinds(tx);
  const listed = bikes.filter((b) => readingOf(b) || unsureOf(b).length === 0);
  const settled = settleBikes(listed.map(toSettle), kinds, cards);
  const numbers = new Set(bikes.map((b) => b.chassisNumber));
  for (const [i, bike] of listed.entries()) {
    if (!readingOf(bike) || unsureOf(bike).length === 0) continue;
    const { doubtful: unclear, ...values } = settled[i]!;
    // What someone typed is not read again, but may be asked about
    const doubtful = [...doubtfulOf(bike).filter((f) => !unsureOf(bike).includes(f)), ...unclear];
    const changed = FIELDS.filter((f) => (values[f] || null) !== bike[COLUMN[f] as keyof BikeRow]).filter(
      (f) => f !== "chassis_number" || !numbers.has(values.chassis_number)
    );
    if (changed.length === 0 && doubtful.join() === doubtfulOf(bike).join()) continue;
    if (changed.includes("chassis_number")) numbers.add(values.chassis_number);
    await tx.deliveryNoteBike.update({
      where: { id: bike.id },
      data: { ...Object.fromEntries(changed.map((f) => [COLUMN[f]!, values[f] || null])), doubtful },
    });
  }
}

/**
 * The number of bikes on the paper, with another page read. Pages of one paper
 * print the same total, and two papers on one truck have one each: the reading
 * that agrees with the list is right.
 */
function expectedWith(before: number | null, count: number | null, listed: number): number | null {
  if (count === null) return before;
  if (before === null) return count;
  return [before, before + count, count].find((n) => n === listed) ?? (listed > before ? before + count : before);
}

/**
 * Keep a photo or PDF of the delivery note and put the bikes on it in the list.
 * A document that can't be read is kept all the same: staff can type the numbers.
 */
export async function addDocument(id: string, file: Express.Multer.File, userId: string) {
  await changeNote(id, ["receiving"], async () => undefined); // refuse before the slow part
  const page = await saveReceivingFile(file, { deliveryNoteId: id }, userId);

  let doc: Awaited<ReturnType<typeof readDocumentFile>> | null = null;
  let problem: string | null = null;
  try {
    doc = await readDocumentFile(await readFile(file.path));
    if (doc.bikes.length === 0) problem = "อ่านรายการรถจากรูปไม่ได้ เก็บรูปไว้ให้แล้ว ถ่ายใหม่ให้ชัดและเต็มใบ หรือพิมพ์เลขตัวถังตามใบ";
  } catch (err) {
    const { statusCode, message } = err as { statusCode?: number; message?: string };
    if (!statusCode) console.error("[Receiving] could not read a delivery note:", err);
    problem = statusCode && message ? message : "อ่านรูปไม่สำเร็จ เก็บรูปไว้ให้แล้ว ถ่ายใหม่อีกครั้ง หรือพิมพ์เลขตัวถังตามใบ";
  }

  const skipped: Array<{ chassis_number: string; reason: string }> = [];
  let added = 0;
  let docNumber: string | null = null;
  if (doc && doc.bikes.length > 0) {
    const read = doc;
    const pictures = await Promise.all(
      read.sheets.map(({ picture, ratio, lost }) => {
        const unread: Unread | null = lost.length > 0 ? { ratio, lines: lost } : null;
        return picture && saveMadePicture(picture, page, unread as unknown as Prisma.InputJsonValue, userId);
      })
    );
    await changeNote(id, ["receiving"], async (tx, note) => {
      const known = await knownKinds(tx);
      const photographed = read.bikes.filter((b) => b.seen);
      const settled = settleBikes(
        [
          ...note.bikes.filter((b) => readingOf(b) || unsureOf(b).length === 0).map(toSettle),
          ...photographed.map((b) => ({
            chassis_number: b.chassis_number,
            engine_number: b.engine_number || null,
            model_version: b.model_version,
            model_code: b.model_code,
            color: b.color,
            seen: b.seen!,
            engineCell: !!b.place?.engine_number,
            settled: new Set<Field>(),
          })),
        ],
        known.kinds,
        known.cards
      ).slice(-photographed.length);
      const bikes = read.bikes.map((b) => {
        const at = photographed.indexOf(b);
        const { chassis_number, engine_number, model_version, model_code, color } = b;
        const first = { chassis_number, engine_number: engine_number || null, model_version, model_code, color };
        return at < 0 ? { ...b, first, doubtful: null } : { ...b, ...settled[at]!, first };
      });

      const rows: NewBike[] = [];
      const left: NewBike[] = []; // bikes the shop has already
      let found = 0; // bikes that were scanned before
      const again = readAgain(
        bikes.map((b) => b.chassis_number),
        note.bikes.filter((b) => b.onDocument).map((b) => b.chassisNumber)
      );
      for (const b of bikes) {
        const chassis = b.chassis_number;
        if (again.has(chassis) || rows.some((r) => r.chassisNumber === chassis)) continue;
        const listed = note.bikes.find((n) => n.chassisNumber === chassis);
        if (listed) {
          // Scanned before the photo was taken, or on two photos
          if (!listed.onDocument) {
            await tx.deliveryNoteBike.update({ where: { id: listed.id }, data: { onDocument: true } });
            found++;
          }
          continue;
        }
        const sheet = b.sheet ?? 0;
        const reading: Reading = {
          first: b.first,
          seen: b.seen ?? [],
          file: pictures[sheet]?.id ?? null,
          ratio: read.sheets[sheet]?.ratio ?? 1,
          place: b.place ?? null,
        };
        const row: NewBike = {
          chassisNumber: chassis,
          engineNumber: b.engine_number || null,
          model: b.description.slice(0, 255) || null,
          modelVersion: b.model_version,
          modelCode: b.model_code,
          color: b.color?.slice(0, 50) ?? null,
          onDocument: true,
          // A scan of the frame number confirms it, or someone who compares it
          ...(b.doubtful
            ? { unsure: [...FIELDS], doubtful: b.doubtful, reading: reading as unknown as Prisma.InputJsonValue }
            : { unsure: b.check.filter((c) => c !== "unit_cost" && b[c as keyof typeof b]).map((c) => FIELD_OF[c] ?? c) }),
        };
        const place = await whereIs(tx, chassis, id);
        if (place) {
          skipped.push({ chassis_number: chassis, reason: place.reason });
          left.push(row);
        } else rows.push(row);
      }
      await addRows(tx, note, rows);
      added = rows.length;
      if (left.length > 0) await keepElsewhere(tx, page.id, left as unknown as Prisma.InputJsonValue);

      const free =
        read.supplier_doc_number &&
        !note.supplierDocNumber &&
        !(await findExistingDocument({ number: read.supplier_doc_number, supplierName: note.supplierName }, id, tx));
      if (free) docNumber = read.supplier_doc_number;
      const elsewhere = (await elsewhereOf(tx, { id, bikes: [...note.bikes, ...rows] })).length;
      const listed = note.bikes.filter((b) => b.onDocument).length + added + found + elsewhere;
      const lost = read.sheets.reduce((sum, s) => sum + s.lost.length, 0);
      const printed = read.sheets.flatMap((s) => s.count ?? []);
      const onPage = added + found + left.length;
      const count = onPage === 0 ? null : printed.length > 0 ? Math.max(...printed) : lost > 0 ? onPage + lost : null;
      await tx.deliveryNote.update({
        where: { id },
        data: { ...(docNumber && { supplierDocNumber: docNumber }), expectedCount: expectedWith(note.expectedCount, count, listed + lost) },
      });
    });
  }
  return {
    note: await getBikeNote(id),
    read: { added, skipped, problem, supplier_doc_number: docNumber, supplier_name: doc?.supplier_name ?? null },
  };
}

export async function addBike(id: string, input: AddBikeInput) {
  await changeNote(id, ["receiving"], async (tx, note) => {
    const listed = note.bikes.find((b) => b.chassisNumber === input.chassis_number);
    if (listed && !listed.onDocument) {
      // Scanned before: typing it here says that it is on the paper
      await settlePaper(tx, note.bikes, [{ id: listed.id, paper_id: null }]);
      return;
    }
    if (listed) throw httpError(409, `เลขตัวถัง ${input.chassis_number} อยู่ในรายการแล้ว`);
    const place = await whereIs(tx, input.chassis_number, id);
    if (place) throw httpError(409, place.reason);
    // It was left out when the paper was read, and is free now: what was read then still holds
    const read = Object.keys(input).length === 1 && (await elsewhereOf(tx, note)).find((e) => e.row.chassisNumber === input.chassis_number);
    if (read) {
      await addRows(tx, note, [read.row]);
      await settleAgain(tx, id);
      return;
    }
    await addRows(tx, note, [
      {
        chassisNumber: input.chassis_number,
        engineNumber: input.engine_number,
        model: input.model,
        modelVersion: input.model_version,
        modelCode: input.model_code,
        color: input.color,
        year: input.year,
        conditionNote: input.condition_note,
        onDocument: true,
        unsure: [],
      },
    ]);
  });
  return getBikeNote(id);
}

const COLUMN: Record<string, keyof Prisma.DeliveryNoteBikeUncheckedUpdateInput> = {
  chassis_number: "chassisNumber",
  engine_number: "engineNumber",
  model: "model",
  model_version: "modelVersion",
  model_code: "modelCode",
  color: "color",
  year: "year",
  condition_note: "conditionNote",
};

/** Write corrections. A field someone typed is no longer unsure. */
async function applyUpdates(tx: Tx, note: { id: string; bikes: BikeRow[] }, updates: BikeUpdate[]) {
  for (const { id: rowId, ...changes } of updates) {
    let bike = note.bikes.find((b) => b.id === rowId);
    if (!bike) throw httpError(404, "ไม่พบรถคันนี้ในใบรับ");
    const fields = Object.entries(changes).filter(([, value]) => value !== undefined);
    if (fields.length === 0) continue;

    const chassis = changes.chassis_number;
    if (chassis && chassis !== bike.chassisNumber) {
      if (compared(bike) && !unsureOf(bike).includes("chassis_number")) {
        throw httpError(409, "เลขตัวถังของรถคันนี้เทียบกับตัวรถแล้ว แก้ไม่ได้ ให้ยกเลิกการสแกนคันนี้ก่อน");
      }
      const twin = note.bikes.find((b) => b.chassisNumber === chassis);
      if (twin && !twin.onDocument && bike.onDocument && !bike.receivedAt) {
        // The number was read wrongly, and the bike with the right one was scanned already
        [bike] = await settlePaper(tx, [twin, bike], [{ id: twin.id, paper_id: bike.id }]);
      } else if (twin) {
        throw httpError(409, `เลขตัวถัง ${chassis} อยู่ในรายการแล้ว`);
      } else {
        const place = await whereIs(tx, chassis, note.id);
        if (place) throw httpError(409, place.reason);
      }
    }
    const typed = new Set(fields.map(([key]) => key));
    const settled = without(bike!, typed);
    if (chassis && chassis !== bike!.chassisNumber && isOdd({ ...bike!, chassisNumber: chassis })) settled.doubtful.unshift("chassis_number");
    await tx.deliveryNoteBike.update({
      where: { id: bike!.id },
      data: {
        ...Object.fromEntries(fields.map(([key, value]) => [COLUMN[key]!, value])),
        ...settled,
      },
    });
  }
}

export async function updateBikes(id: string, updates: BikeUpdate[], mayApprove: boolean) {
  await changeNote(id, mayApprove ? ["receiving", "submitted"] : ["receiving"], async (tx, note) => {
    await applyUpdates(tx, note, updates);
    await settleAgain(tx, id);
  });
  return getBikeNote(id);
}

export async function removeBike(id: string, bikeId: string) {
  const photos = await changeNote(id, ["receiving"], async (tx, note) => {
    if (!note.bikes.some((b) => b.id === bikeId)) throw httpError(404, "ไม่พบรถคันนี้ในใบรับ");
    const gone = await forgetLabelPhotos(tx, { deliveryNoteId: id, deliveryNoteBikeId: bikeId });
    await tx.deliveryNoteBike.delete({ where: { id: bikeId } });
    return gone;
  });
  await Promise.all(photos.map(discardFile));
  return getBikeNote(id);
}

// ─── Pictures of the bike ─────────────────────────────────────────────────────

/** A label has two barcodes at most, and a picture may be taken again */
const MAX_LABEL_PHOTOS = 4;

/**
 * Keep a picture of a bike or its label. It may come with a scan or without one,
 * late or never: nothing waits for it, and it doesn't count as a change of the
 * note, so that a manager who is approving isn't sent back.
 */
export async function addLabelPhoto(id: string, bikeId: string, file: Express.Multer.File, userId: string) {
  const bike = await prisma.deliveryNoteBike.findFirst({
    where: { id: bikeId, deliveryNoteId: id, deliveryNote: { bikeScan: true } },
    include: { deliveryNote: true, _count: { select: { labelPhotos: true } } },
  });
  if (!bike) throw httpError(404, "ไม่พบรถคันนี้ในใบรับ");
  if (stageOf(bike.deliveryNote) === "cancelled") throw httpError(409, WRONG_STAGE.cancelled);
  if (bike._count.labelPhotos >= MAX_LABEL_PHOTOS) {
    throw httpError(409, `เก็บรูปได้คันละ ${MAX_LABEL_PHOTOS} รูป ลบรูปเก่าก่อน`);
  }
  await shrinkPicture(file);
  return formatFile(await saveReceivingFile(file, { deliveryNoteId: id, deliveryNoteBikeId: bikeId }, userId));
}

/** Delete a picture that is unclear or of another bike. */
export async function removeLabelPhoto(id: string, bikeId: string, fileId: string, mayApprove: boolean) {
  const fileName = await changeNote(id, mayApprove ? ["receiving", "submitted"] : ["receiving"], async (tx) => {
    const [gone] = await forgetLabelPhotos(tx, { deliveryNoteId: id, deliveryNoteBikeId: bikeId, id: fileId });
    if (!gone) throw httpError(404, "ไม่พบรูปนี้");
    return gone;
  });
  await discardFile(fileName);
  return getBikeNote(id);
}

// ─── Scanning ─────────────────────────────────────────────────────────────────

export type ScanResult =
  /** Ticked off the list */
  | { result: "received"; bike_id: string }
  /** Received, though its number is not on the list */
  | { result: "added"; bike_id: string }
  /** Ticked off before */
  | { result: "already"; bike_id: string }
  /**
   * Staff have to say which bike it is: the number on the label fits several
   * bikes, or none and it isn't a frame number to add a bike with. They answer
   * with the same scan and `bike_id` or `chassis_number`.
   */
  | {
      result: "choose";
      /** The number on the label, and whose it is */
      field: "chassis_number" | "engine_number";
      number: string;
      /** Whether the bikes in `likely` have this very number */
      exact: boolean;
      /** Bikes it could be, the numbers read wrongly from the photo included */
      likely: string[];
      /** What the frame number probably is, going by other bikes of the model */
      chassis_number: string | null;
    };

/** Whether a text can be told apart from any other barcode on the box */
const UNKNOWN_BARCODE = "บาร์โค้ดนี้ไม่ใช่เลขตัวถังหรือเลขเครื่องของรถคันไหนในใบ ลองบาร์โค้ดอื่นบนป้าย หรือเลือกคันจากรายการ";

const numbersOf = (bike: BikeRow) => ({ chassis_number: bike.chassisNumber, engine_number: bike.engineNumber });

type ShortCode = Extract<BikeCode, { kind: "short" }>;
const isEngine = (code: ShortCode) => code.prefix.endsWith("E");

/** The frame number of a bike with this short label, if the rest is as on another one of its model. */
const frameLike = (code: ShortCode, other: string) =>
  other.slice(0, 3) + code.prefix + other.slice(8, 11) + code.serial.slice(-6);

/** An engine number as papers print it; the label always has seven digits, papers sometimes six. */
function engineNumber(code: ShortCode, before?: string | null): string {
  const digits = before && /\d+$/.exec(before)?.[0].length;
  return `${code.prefix}-${digits === 6 && code.serial.startsWith("0") ? code.serial.slice(1) : code.serial}`;
}

/** The likely frame number of a bike that is not on the list, from others of its model. */
async function guessFrame(tx: Tx, bikes: BikeRow[], code: ShortCode): Promise<string | null> {
  if (isEngine(code)) return null;
  const listed = bikes.find((b) => modelOf(b.chassisNumber) === code.prefix);
  if (listed) return frameLike(code, listed.chassisNumber);
  const inStock = await tx.motorcycle.findMany({
    where: { chassisNumber: { contains: code.prefix } },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { chassisNumber: true },
  });
  const same = inStock.find((m) => modelOf(m.chassisNumber) === code.prefix);
  return same ? frameLike(code, same.chassisNumber) : null;
}

/** The question to staff when a scan doesn't settle which bike it is. `fits`: the bikes with the number on it. */
async function askWhich(tx: Tx, bikes: BikeRow[], code: BikeCode | null, fits: BikeRow[]): Promise<ScanResult> {
  const asked = { result: "choose" as const, exact: fits.length > 0, likely: fits.map((b) => b.id) };
  if (code?.kind !== "short") {
    return { ...asked, field: "chassis_number", number: code?.chassis ?? "", chassis_number: code?.chassis ?? null };
  }
  const engine = isEngine(code);
  const near = bikes.filter((b) => {
    if (b.receivedAt) return false;
    if (!engine) return nearlySame(modelOf(b.chassisNumber) + b.chassisNumber.slice(-6), code.prefix + code.serial.slice(-6));
    const read = engineParts(b.engineNumber);
    // An engine number that couldn't be read could be any
    return !read || nearlySame(read.prefix + read.serial, code.prefix + code.serial);
  });
  return {
    ...asked,
    field: engine ? "engine_number" : "chassis_number",
    number: engine ? engineNumber(code) : `${code.prefix}…${code.serial.slice(-6)}`,
    likely: fits.length > 0 ? asked.likely : near.map((b) => b.id),
    chassis_number: await guessFrame(tx, bikes, code),
  };
}

/**
 * What a scanned label says about the bike it is on. The label is right, so its
 * number replaces one that was read from the photo, and is no longer unsure.
 */
async function learnFrom(tx: Tx, bikes: BikeRow[], bike: BikeRow, code: BikeCode | null, by: ReturnType<typeof codeFits>) {
  const sure = new Set<string>();
  const data: { chassisNumber?: string; engineNumber?: string } = {};
  const short = code?.kind === "short" ? code : null;
  const kind = by ?? (code?.kind === "frame" ? "frame" : short && isEngine(short) ? "engine" : "label");
  if (kind === "frame") {
    if (code?.kind === "frame") data.chassisNumber = code.chassis;
    sure.add("chassis_number");
  } else if (kind === "engine") {
    // The label has seven digits; the papers of some models leave the first zero out
    const alike = bikes.find((b) => b.id !== bike.id && engineParts(b.engineNumber)?.prefix === short?.prefix);
    if (short && !by) data.engineNumber = engineNumber(short, bike.engineNumber ?? alike?.engineNumber);
    sure.add("engine_number");
  } else {
    if (short && !by) data.chassisNumber = frameLike(short, bike.chassisNumber);
    // The other characters are the same on every bike of a model: right when another bike has them too
    const start = (data.chassisNumber ?? bike.chassisNumber).slice(0, 11);
    const known =
      bikes.some((b) => b.id !== bike.id && b.chassisNumber.startsWith(start) && !unsureOf(b).includes("chassis_number")) ||
      (await tx.motorcycle.count({ where: { chassisNumber: { startsWith: start } } })) > 0;
    if (known) sure.add("chassis_number");
  }
  return { data, sure };
}

export async function scanBike(id: string, input: ScanInput, userId: string) {
  const code = parseBikeCode(input.code);
  const typed = input.chassis_number;
  if (typed && code?.kind === "short" && !isEngine(code) && !codeFits(input.code, { chassis_number: typed, engine_number: null })) {
    throw httpError(422, `เลขตัวถังนี้ไม่ตรงกับบาร์โค้ด ต้องลงท้ายด้วย ${code.serial.slice(-6)}`);
  }

  const outcome = await changeNote(id, ["receiving"], async (tx, note): Promise<ScanResult> => {
    const receive = { receivedAt: new Date(), receivedByUserId: userId, scanMethod: input.method };
    const tick = async (bike: BikeRow): Promise<ScanResult> => {
      const { data, sure } = await learnFrom(tx, note.bikes, bike, code, codeFits(input.code, numbersOf(bike)));
      // Someone at the bike read out its frame number
      if (typed) sure.add("chassis_number");
      const chassis = data.chassisNumber;
      if (chassis && chassis !== bike.chassisNumber) {
        if (note.bikes.some((b) => b.chassisNumber === chassis)) throw httpError(409, `เลขตัวถัง ${chassis} อยู่ในรายการแล้ว`);
        const place = await whereIs(tx, chassis, id);
        if (place) throw httpError(409, `${place.reason} (${chassis})`);
      }
      await tx.deliveryNoteBike.update({
        where: { id: bike.id },
        data: { ...data, ...(!bike.receivedAt && receive), missing: false, ...without(bike, sure) },
      });
      await settleAgain(tx, id);
      return { result: "received", bike_id: bike.id };
    };

    if (input.bike_id) {
      const chosen = note.bikes.find((b) => b.id === input.bike_id);
      if (!chosen) throw httpError(404, "ไม่พบรถคันนี้ในใบรับ");
      return tick(chosen);
    }

    if (!typed) {
      const fits = note.bikes.filter((b) => codeFits(input.code, numbersOf(b)));
      const open = fits.filter((b) => !b.receivedAt);
      if (fits.length > 1 && open.length > 0) return askWhich(tx, note.bikes, code, open);
      if (open[0]) return tick(open[0]);
      if (fits[0]) {
        // The other barcode of a bike that was received can still confirm its numbers
        if (fits.length === 1) await tick(fits[0]);
        return { result: "already", bike_id: fits[0].id };
      }
      if (code?.kind === "frame") {
        // A bike received by its engine number, whose frame number was read wrongly from the photo?
        const same = note.bikes.filter(
          (b) => b.receivedAt && unsureOf(b).includes("chassis_number") && nearlySame(b.chassisNumber, code.chassis)
        );
        if (same.length > 0) return { ...(await askWhich(tx, note.bikes, code, same)), exact: false } as ScanResult;
      }
    }

    if (!code) throw httpError(422, UNKNOWN_BARCODE);
    const chassis = typed ?? (code.kind === "frame" ? code.chassis : null);
    if (!chassis) return askWhich(tx, note.bikes, code, []);

    const listed = note.bikes.find((b) => b.chassisNumber === chassis);
    if (listed?.receivedAt) return { result: "already", bike_id: listed.id };
    if (listed) return tick(listed);
    const place = await whereIs(tx, chassis, id);
    if (place) throw httpError(409, `${place.reason} (${chassis})`);

    const bikeId = randomUUID();
    const engine = code.kind === "short" && isEngine(code) ? engineNumber(code) : null;
    await addRows(tx, note, [
      { ...receive, id: bikeId, chassisNumber: chassis, engineNumber: engine, onDocument: false, unsure: [] },
    ]);
    return { result: "added", bike_id: bikeId };
  });
  return { scan: outcome, note: await getBikeNote(id) };
}

/**
 * Say that a bike was compared with its numbers by eye (its barcode can't be
 * read), or take that or a scan back. A bike that only a scan put on the list
 * leaves it again.
 */
export async function setReceived(id: string, bikeId: string, received: boolean, userId: string) {
  const photos = await changeNote(id, ["receiving"], async (tx, note) => {
    const bike = note.bikes.find((b) => b.id === bikeId);
    if (!bike) throw httpError(404, "ไม่พบรถคันนี้ในใบรับ");
    if (!!bike.receivedAt === received) return [];
    // The label that was photographed is then not this bike's
    const gone = received ? [] : await forgetLabelPhotos(tx, { deliveryNoteId: id, deliveryNoteBikeId: bikeId });
    if (!received && !bike.onDocument) {
      await tx.deliveryNoteBike.delete({ where: { id: bikeId } });
      return gone;
    }
    await tx.deliveryNoteBike.update({
      where: { id: bikeId },
      data: received
        ? {
            receivedAt: new Date(),
            receivedByUserId: userId,
            scanMethod: "manual",
            missing: false,
            // They were asked to compare the frame number with the bike
            ...without(bike, new Set(["chassis_number"])),
          }
        : NOT_RECEIVED,
    });
    return gone;
  });
  await Promise.all(photos.map(discardFile));
  return getBikeNote(id);
}

const NOT_RECEIVED = { receivedAt: null, receivedByUserId: null, scanMethod: null };
/** Taken over from the paper as it is there */
const fromPaper = (userId: string) => ({ receivedAt: new Date(), receivedByUserId: userId, scanMethod: "document" as const });

/**
 * Say that a bike on the paper was not on the truck, or that it was after all.
 * Once the note is submitted this is the manager's to say.
 */
export async function setMissing(id: string, bikeId: string, missing: boolean, userId: string, mayApprove: boolean) {
  await changeNote(id, mayApprove ? ["receiving", "submitted"] : ["receiving"], async (tx, note) => {
    const bike = note.bikes.find((b) => b.id === bikeId);
    if (!bike) throw httpError(404, "ไม่พบรถคันนี้ในใบรับ");
    if (missing && compared(bike)) throw httpError(409, "รถคันนี้เทียบกับตัวรถแล้ว ถ้าไม่ได้มาจริง ให้ยกเลิกการสแกนคันนี้ก่อน");
    if (!missing && bike.receivedAt) return;
    await tx.deliveryNoteBike.update({
      where: { id: bikeId },
      data: { missing, ...(missing ? NOT_RECEIVED : note.submittedAt && fromPaper(userId)) },
    });
  });
  return getBikeNote(id);
}

// ─── Submitting and approving ─────────────────────────────────────────────────

/**
 * Write down which scanned bikes are on the paper after all. A row that was read
 * wrongly goes away; what only the paper knows (SKU, colour) moves to the bike.
 */
async function settlePaper(tx: Tx, bikes: BikeRow[], answers: NonNullable<SubmitInput["on_paper"]>) {
  const left = new Map(bikes.map((b) => [b.id, b]));
  const take = (id: string, fits: (b: BikeRow) => boolean) => {
    const bike = left.get(id);
    if (!bike || !fits(bike)) throw httpError(409, "รายการเปลี่ยนไปแล้ว กรุณาเทียบกับใบส่งของอีกครั้ง");
    left.delete(id);
    return bike;
  };
  const settled: BikeRow[] = [];
  for (const { id, paper_id } of answers) {
    const bike = take(id, (b) => !b.onDocument && !!b.receivedAt);
    const paper = paper_id === null ? null : take(paper_id, (b) => b.onDocument && !b.receivedAt);
    if (paper) {
      await moveLabelPhotos(tx, paper.id, id);
      await tx.deliveryNoteBike.delete({ where: { id: paper.id } });
    }
    // The SKU on the paper wins, and with it the name that belongs to it
    const kind = paper?.modelVersion && paper.modelVersion !== bike.modelVersion ? paper : bike;
    const data = {
      onDocument: true,
      ...(paper && {
        sortOrder: paper.sortOrder,
        model: kind.model ?? paper.model,
        modelVersion: kind.modelVersion,
        modelCode: bike.modelCode ?? paper.modelCode,
        color: bike.color ?? paper.color,
        year: bike.year ?? paper.year,
        engineNumber: bike.engineNumber ?? paper.engineNumber,
        conditionNote: bike.conditionNote ?? paper.conditionNote,
      }),
    };
    // What came from the paper is as sure as it was there
    const own = paper && FIELDS.filter((f) => (data as Record<string, unknown>)[COLUMN[f]!] !== paper[COLUMN[f] as keyof BikeRow]);
    const read = paper && { ...without(paper, new Set<string>(own)), reading: paper.reading ?? Prisma.DbNull };
    settled.push(await tx.deliveryNoteBike.update({ where: { id }, data: { ...data, ...read } }));
  }
  return [...left.values(), ...settled];
}

export async function submitNote(id: string, input: SubmitInput, userId: string) {
  await changeNote(
    id,
    ["receiving"],
    async (tx, note) => {
      if (!note.photoOptional && (await tx.receivingFile.count({ where: { deliveryNoteId: id, deliveryNoteBikeId: null } })) === 0) {
        throw httpError(409, "ถ่ายรูปใบส่งของก่อน แล้วค่อยส่งให้ผู้จัดการ");
      }
      const bikes = await settlePaper(tx, note.bikes, input.on_paper ?? []);
      // A scanned bike that is also on the paper, under a number read wrongly, would enter stock twice
      const listed = bikes.some((b) => b.onDocument);
      const unanswered = bikes.filter((b) => listed && !b.onDocument && !input.not_on_paper?.includes(b.id)).length;
      if (unanswered > 0) {
        throw httpError(409, `รถที่สแกน ${unanswered} คันเลขไม่ตรงกับใบส่งของ บอกก่อนว่าเป็นคันไหนในใบ`);
      }
      const { received, missing } = countBikes(bikes, expectedHere(note.expectedCount, await elsewhereOf(tx, note)), { open: true });
      if (received === 0) throw httpError(409, "ยังไม่มีรถให้รับในใบนี้ ถ่ายใบส่งของใหม่ให้ชัด หรือพิมพ์เลขตัวถังตามใบ");
      if (missing > 0 && !input.accept_missing) {
        throw httpError(409, `ยังขาดรถอีก ${missing} คันจากใบส่งของ`);
      }
      await tx.deliveryNoteBike.updateMany({
        where: { deliveryNoteId: id, onDocument: true, receivedAt: null, missing: false },
        data: fromPaper(userId),
      });
      await tx.deliveryNote.update({
        where: { id },
        data: { submittedAt: new Date(), submittedByUserId: userId, returnReason: null },
      });
    },
    input.expected_updated_at
  );
  return getBikeNote(id);
}

/** Send a submitted note back to be corrected. What was compared with a bike stays so. */
export async function returnNote(id: string, reason: string) {
  await changeNote(id, ["submitted"], async (tx) => {
    // Bikes that were left out stay left out, also on a note submitted when each had to be scanned
    await tx.deliveryNoteBike.updateMany({
      where: { deliveryNoteId: id, onDocument: true, receivedAt: null },
      data: { missing: true },
    });
    await tx.deliveryNoteBike.updateMany({ where: { deliveryNoteId: id, scanMethod: "document" }, data: NOT_RECEIVED });
    await tx.deliveryNote.update({
      where: { id },
      data: { submittedAt: null, submittedByUserId: null, returnReason: reason },
    });
  });
  return getBikeNote(id);
}

export async function cancelNote(id: string) {
  await changeNote(id, ["receiving", "submitted"], async (tx) => {
    await tx.deliveryNote.update({ where: { id }, data: { status: "cancelled" } });
  });
  return getBikeNote(id);
}

/**
 * The engine number that goes into stock. It ends up on contracts and the
 * registration, so one that was not read clearly from the photo stays out: the
 * purchase tax invoice or someone at the bike fills it in. The invoice also
 * corrects one that is wrong.
 */
const engineOf = (bike: BikeRow) => (doubtfulOf(bike).includes("engine_number") ? null : bike.engineNumber);

/**
 * The manager's approval: the received bikes enter stock, without a cost or a
 * selling price. A frame number that nobody compared with the bike doesn't hold
 * one up: the manager saw it beside the piece of paper it was read from. Nor does
 * anything about a model: what is not known yet is completed later through the
 * item card.
 */
export async function approveNote(id: string, input: ApproveInput, userId: string) {
  await changeNote(
    id,
    ["submitted"],
    async (tx, note) => {
      // The note keeps no brand; it goes straight to the motorcycles
      const brands = new Map(input.bikes?.map((b) => [b.id, b.brand]));
      if (input.bikes) await applyUpdates(tx, note, input.bikes.map(({ brand: _brand, ...rest }) => rest));
      const bikes = await tx.deliveryNoteBike.findMany({
        where: { deliveryNoteId: id, receivedAt: { not: null } },
        orderBy: { sortOrder: "asc" },
      });
      if (bikes.length === 0) throw httpError(409, "ไม่มีรถที่จะเข้าสต็อก ส่งกลับให้ตรวจใหม่ หรือยกเลิกใบรับ");

      const engines = bikes.flatMap((b) => engineOf(b) ?? []);
      const twice = engines.find((e, i) => engines.indexOf(e) !== i);
      if (twice) throw httpError(409, `เลขเครื่องยนต์ ${twice} ซ้ำกันในใบนี้`);
      const existing = await tx.motorcycle.findFirst({
        where: {
          OR: [
            { chassisNumber: { in: bikes.map((b) => b.chassisNumber) } },
            ...(engines.length > 0 ? [{ engineNumber: { in: engines } }] : []),
          ],
        },
        select: { chassisNumber: true, engineNumber: true },
      });
      if (existing) {
        throw httpError(
          409,
          bikes.some((b) => b.chassisNumber === existing.chassisNumber)
            ? `รถเลขตัวถัง ${existing.chassisNumber} อยู่ในสต็อกแล้ว`
            : `เลขเครื่องยนต์ ${existing.engineNumber} เป็นของรถเลขตัวถัง ${existing.chassisNumber} อยู่แล้ว`
        );
      }

      for (const card of input.cards ?? []) await addCard(tx, card);
      const cards = await tx.bikeCard.findMany();
      const stock = bikes.map((bike) => ({ bike, motorcycleId: randomUUID(), card: cardOf(cards, bike) }));
      await tx.motorcycle.createMany({
        data: stock.map(({ bike, motorcycleId, card }) => ({
          id: motorcycleId,
          brand: card?.brand ?? brands.get(bike.id) ?? brandOf(bike.chassisNumber),
          model: card?.model ?? bike.model ?? UNKNOWN_MODEL,
          year: bike.year ?? bangkokNow().getUTCFullYear(),
          chassisNumber: bike.chassisNumber,
          engineNumber: engineOf(bike),
          color: bike.color ?? UNKNOWN_COLOR,
          modelVersion: bike.modelVersion,
          modelCode: bike.modelCode,
          sellingPrice: null,
          status: "in_stock" as const,
        })),
      });
      for (const { bike, motorcycleId } of stock) {
        await tx.deliveryNoteBike.update({ where: { id: bike.id }, data: { motorcycleId } });
      }
      await tx.deliveryNote.update({
        where: { id },
        data: { status: "verified", stockPosted: true, verifiedByUserId: userId, verifiedAt: new Date() },
      });
    },
    input.expected_updated_at
  );
  return getBikeNote(id);
}
