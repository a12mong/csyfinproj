import { randomUUID } from "crypto";
import { Prisma, type CashCount, type CashEntry } from "@prisma/client";
import { bangkokMonthRange, formatThaiDate, todayInBangkok } from "../../lib/dates.js";
import { httpError } from "../../lib/http-error.js";
import { FRESH_READS, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { BILL_AND_DEPOSIT, documentOf, payerNameOf } from "../../lib/payment-owner.js";
import { prisma } from "../../lib/prisma.js";
import { effectivePurpose, type PaymentPurpose } from "../../lib/sale-receivables.js";
import { settleDeposits } from "../deposits/ledger.js";
import { satang, sumOf } from "../finance/money.js";
import { CASH_CATEGORIES, PARTS_SALES, categoryOf } from "./categories.js";
import type {
  CreateEntriesInput,
  DecideCountInput,
  DecideEntriesInput,
  EntryLine,
  StartInput,
  SubmitCountInput,
} from "./cash-drawer.schemas.js";
import { buildStatement, isInDrawer, type Statement } from "./statement.js";

type Db = typeof prisma | Tx;

export interface DrawerUser {
  id: string;
  canApprove: boolean;
  /** May also approve what they recorded or counted themselves */
  approvesOwn: boolean;
}

const DAY_MS = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const dayOf = (s: string) => new Date(`${s}T00:00:00.000Z`);
const person = { select: { id: true, name: true } } as const;

// ─── One change at a time ─────────────────────────────────────────────────────

// Not in SETTING_KEYS, so no screen lists it. Document numbers, the chain of
// counts and what belongs to which count are all decided while holding this row.
const LOCK_KEY = "lock.cash_drawer";
let lockRowReady: Promise<unknown> | null = null;

function ensureLockRow(): Promise<unknown> {
  lockRowReady ??= prisma.$executeRaw`
    INSERT IGNORE INTO system_settings (\`key\`, value, updated_at) VALUES (${LOCK_KEY}, '1', NOW(3))
  `.catch((err) => {
    lockRowReady = null;
    throw err;
  });
  return lockRowReady;
}

/** Run a change while no other change of the drawer runs. Reads in it are current. */
export async function changeDrawer<T>(
  run: (tx: Tx) => Promise<T>,
  options: { isolationLevel?: Prisma.TransactionIsolationLevel } = {}
): Promise<T> {
  await ensureLockRow();
  return retryOnDeadlock(() =>
    prisma.$transaction(
      async (tx) => {
        const locked: unknown[] = await tx.$queryRaw`SELECT \`key\` FROM system_settings WHERE \`key\` = ${LOCK_KEY} FOR UPDATE`;
        // Someone emptied the settings table while the server was running
        if (locked.length === 0) {
          lockRowReady = null;
          throw httpError(503, "ระบบกำลังทำงานหนัก กรุณาลองใหม่");
        }
        return run(tx);
      },
      { maxWait: 10_000, timeout: 60_000, ...options }
    )
  );
}

// ─── Customers' cash ──────────────────────────────────────────────────────────

const paymentFields = {
  id: true,
  amount: true,
  paymentDate: true,
  createdAt: true,
  verified: true,
  rejectedAt: true,
  purpose: true,
  isLateFee: true,
  addonId: true,
  installmentId: true,
  batchId: true,
  recordedBy: person,
  addon: { select: { name: true } },
  contract: { select: { contractNumber: true, customer: { select: { name: true } } } },
  installment: {
    select: {
      installmentNumber: true,
      contract: { select: { contractNumber: true, customer: { select: { name: true } } } },
      sale: { select: { customer: { select: { name: true } } } },
    },
  },
  sale: {
    select: {
      paymentMethod: true,
      downPayment: true,
      commissionAmount: true,
      customer: { select: { name: true } },
      buyerCustomer: { select: { name: true } },
    },
  },
  ...BILL_AND_DEPOSIT,
} satisfies Prisma.PaymentSelect;

type PaymentRow = Prisma.PaymentGetPayload<{ select: typeof paymentFields }>;

function describePayment(p: PaymentRow) {
  const contract = p.contract ?? p.installment?.contract;
  const purpose = effectivePurpose(p, p.sale);
  return {
    id: p.id,
    amount: Number(p.amount),
    payment_date: iso(p.paymentDate),
    created_at: p.createdAt,
    verified: p.verified,
    purpose,
    item: purpose === "addon" ? p.addon?.name ?? null : null,
    installment_number: p.installment?.installmentNumber ?? null,
    contract_number: contract?.contractNumber ?? null,
    /** The number of its contract, wholesale bill or deposit */
    document: documentOf(p),
    customer_name: payerNameOf(p),
    recorded_by: p.recordedBy,
  };
}

/** Cash payments no count has dealt with yet, up to a day. */
const UNCOUNTED = {
  paymentChannel: "cash",
  rejectedAt: null,
  amount: { gt: 0 },
  cashCountItems: { none: { kind: { in: ["received", "left_out"] } } },
  // History typed in from the paper cards: that cash came in long ago
  // (paymentRow in contract-import/service.ts, the only one that records nobody)
  OR: [
    { verified: false },
    { recordedByUserId: { not: null } },
    { notes: null },
    { NOT: { notes: { startsWith: "นำเข้าจากกระดาษ" } } },
  ],
} satisfies Prisma.PaymentWhereInput;

// ─── The open round: everything since the last count ──────────────────────────

const ACTIVE = { in: ["submitted", "approved"] } satisfies Prisma.EnumCashCountStatusFilter;
/** Newest first. A count on the start day comes after the start. */
const NEWEST = [
  { businessDate: "desc" },
  { isStart: "asc" },
  { createdAt: "desc" },
] satisfies Prisma.CashCountOrderByWithRelationInput[];

const lastCount = (db: Db) => db.cashCount.findFirst({ where: { status: ACTIVE }, orderBy: NEWEST });

/** Changes whenever more of the customers' cash is approved. The start takes all of it as counted. */
async function approvedMark(db: Db): Promise<string> {
  const { _count, _sum } = await db.payment.aggregate({
    where: { ...UNCOUNTED, verified: true },
    _count: true,
    _sum: { amount: true },
  });
  return `${_count}:${Number(_sum.amount ?? 0)}`;
}

const entryPeople = { recordedBy: person, decidedBy: person } as const;
type EntryRow = Prisma.CashEntryGetPayload<{ include: typeof entryPeople }>;

async function openRound(db: Db, last: CashCount | null, date: Date) {
  // Payments can be entered for up to a year back
  const counts = await db.cashCount.findMany({
    where: { status: ACTIVE },
    select: { businessDate: true, countedAt: true },
    orderBy: NEWEST,
    take: 400,
  });
  const payments = await db.payment.findMany({
    where: { ...UNCOUNTED, paymentDate: { lte: date }, ...(!last && { verified: false }) },
    select: paymentFields,
    orderBy: [{ paymentDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  const handedBack = await db.payment.findMany({
    where: {
      rejectedAt: { not: null, lt: new Date(date.getTime() + DAY_MS - 7 * 3_600_000) },
      AND: [
        { cashCountItems: { some: { kind: "received", count: { status: "approved" } } } },
        { cashCountItems: { none: { kind: "returned" } } },
      ],
    },
    select: paymentFields,
    orderBy: [{ rejectedAt: "asc" }, { id: "asc" }],
  });
  const entries = await db.cashEntry.findMany({
    where: { countId: null, businessDate: { lte: date } },
    include: entryPeople,
    orderBy: [{ businessDate: "asc" }, { createdAt: "asc" }, { docNumber: "asc" }, { lineNumber: "asc" }],
  });
  return {
    payments: payments.map((row) => ({
      row,
      // The receive-payment form, or a cash sale: its price is taken on the spot
      ...isInDrawer(
        { ...row, received: row.batchId !== null || effectivePurpose(row, row.sale) === "motorcycle" },
        counts
      ),
    })),
    handedBack,
    entries,
  };
}

const movement = (p: PaymentRow) => ({
  purpose: effectivePurpose(p, p.sale) as PaymentPurpose,
  amount: p.amount,
  verified: p.verified,
});

// ─── A count and its figures ──────────────────────────────────────────────────

const countRelations = {
  countedBy: person,
  decidedBy: person,
  entries: { include: entryPeople, orderBy: [{ businessDate: "asc" }, { createdAt: "asc" }, { docNumber: "asc" }, { lineNumber: "asc" }] },
  items: { include: { payment: { select: paymentFields } } },
} satisfies Prisma.CashCountInclude;
type FullCount = Prisma.CashCountGetPayload<{ include: typeof countRelations }>;

/**
 * Until a count is approved, a payment or entry rejected meanwhile stops counting
 * in it, except the payments the manager says were in the drawer (`kept`).
 * Approval turns the others into left_out, so later on every `received` item counts.
 */
const countsIn = (
  count: { status: string },
  item: { kind: string; paymentId: string; payment: { rejectedAt: Date | null } },
  kept: ReadonlySet<string> = new Set()
) => item.kind === "received" && (count.status !== "submitted" || !item.payment.rejectedAt || kept.has(item.paymentId));

function statementOf(count: FullCount, kept?: ReadonlySet<string>): Statement {
  return buildStatement(count.openingAmount, {
    received: count.items.filter((i) => countsIn(count, i, kept)).map((i) => movement(i.payment)),
    handedBack: count.items.filter((i) => i.kind === "returned"),
    entries: count.entries,
  });
}

function describeEntry(e: EntryRow) {
  return {
    id: e.id,
    doc_number: e.docNumber,
    line_number: e.lineNumber,
    date: iso(e.businessDate),
    direction: e.direction,
    category: e.category,
    category_label: categoryOf(e.category)?.label ?? e.category,
    description: e.description,
    reference: e.reference,
    amount: Number(e.amount),
    transfer_amount: Number(e.transferAmount ?? 0),
    status: e.status,
    reject_reason: e.rejectReason,
    recorded_by: e.recordedBy,
    decided_by: e.decidedBy,
    created_at: e.createdAt,
    updated_at: e.updatedAt,
  };
}

function describeCount(count: FullCount) {
  const live = count.status === "submitted" ? statementOf(count) : null;
  const expected = live?.expected ?? Number(count.expectedAmount);
  const counted = Number(count.countedAmount);
  return {
    id: count.id,
    date: iso(count.businessDate),
    is_start: count.isStart,
    status: count.status,
    opening: Number(count.openingAmount),
    total_in: live?.total_in ?? Number(count.totalIn),
    total_out: live?.total_out ?? Number(count.totalOut),
    expected,
    counted,
    /** Above 0 = more cash than expected */
    difference: sumOf([counted, -expected], (n) => n),
    denominations: count.denominations,
    notes: count.notes,
    counted_by: count.countedBy,
    counted_at: count.countedAt,
    decided_by: count.decidedBy,
    decided_at: count.decidedAt,
    decision_note: count.decisionNote,
    pending_entries: count.entries.filter((e) => e.status === "pending").length,
    left_out_count: count.items.filter((i) => i.kind === "left_out" && Number(i.amount) > 0).length,
  };
}

function detailOf(count: FullCount) {
  return {
    ...describeCount(count),
    // The rows of a returned count went back to the open round
    statement: count.isStart || count.status === "returned" ? null : statementOf(count),
    entries: count.entries.map(describeEntry),
    // The start leaves out every payment approved before it, with amount 0: not worth listing
    payments: count.items
      .filter((i) => Number(i.amount) > 0)
      .map((i) => ({
        ...describePayment(i.payment),
        amount: Number(i.amount),
        kind: i.kind,
        note: i.note,
        rejected: i.payment.rejectedAt !== null,
      })),
  };
}

const loadCount = (db: Db, id: string) => db.cashCount.findUnique({ where: { id }, include: countRelations });

async function requireCount(db: Db, id: string): Promise<FullCount> {
  const count = await loadCount(db, id);
  if (!count) throw httpError(404, "ไม่พบยอดนับเงิน");
  return count;
}

// ─── Reading ──────────────────────────────────────────────────────────────────

/** The drawer now: what should be in it since the last count, and what waits for the manager. */
export async function getDrawer(dateInput?: string) {
  const last = await lastCount(prisma);
  const today = todayInBangkok();
  const date = dateInput ? dayOf(dateInput) : today;
  const [round, mark, waiting, returned] = await Promise.all([
    openRound(prisma, last, date),
    last ? null : approvedMark(prisma),
    prisma.cashCount.findMany({ where: { status: "submitted" }, include: countRelations, orderBy: { businessDate: "asc" } }),
    // Only while nobody has counted again
    prisma.cashCount.findFirst({
      where: { status: "returned", ...(last && { decidedAt: { gt: last.countedAt } }) },
      include: countRelations,
      orderBy: { decidedAt: "desc" },
    }),
  ]);

  return {
    data: {
      today: iso(today),
      started: last !== null,
      approved_before: mark,
      categories: CASH_CATEGORIES.filter((c) => !c.fromDeposits).map(({ key, label, direction, needsDescription = false, transferOnly = false }) => ({
        key,
        label,
        direction,
        needs_description: needsDescription,
        transfer_only: transferOnly,
      })),
      last: last && {
        id: last.id,
        date: iso(last.businessDate),
        is_start: last.isStart,
        status: last.status,
        counted: Number(last.countedAmount),
        counted_at: last.countedAt,
      },
      round: {
        date: iso(date),
        statement: buildStatement(last?.countedAmount ?? 0, {
          received: round.payments.filter((p) => p.included).map((p) => movement(p.row)),
          handedBack: round.handedBack,
          entries: round.entries,
        }),
        payments: round.payments.map((p) => ({ ...describePayment(p.row), included: p.included, backdated: p.backdated })),
        handed_back: round.handedBack.map(describePayment),
        entries: round.entries.map(describeEntry),
      },
      waiting: waiting.map(detailOf),
      returned: returned && describeCount(returned),
    },
  };
}

export async function getCount(id: string) {
  return { data: detailOf(await requireCount(prisma, id)) };
}

/** The counts of a month, newest first, and what the month adds up to per category. */
export async function listCounts(month?: string) {
  const [year, number] = (month ?? iso(todayInBangkok()).slice(0, 7)).split("-").map(Number) as [number, number];
  const range = bangkokMonthRange(year, number);
  const [counts, entries] = await Promise.all([
    prisma.cashCount.findMany({
      where: { businessDate: { gte: range.start, lt: range.end } },
      include: countRelations,
      orderBy: NEWEST,
    }),
    prisma.cashEntry.findMany({
      where: { businessDate: { gte: range.start, lt: range.end }, status: { not: "rejected" } },
    }),
  ]);
  const { money_in, money_out, total_in, total_out, parts_transfer } = buildStatement(0, {
    received: [],
    handedBack: [],
    entries,
  });
  const rows = counts.map(describeCount);
  return {
    data: {
      month: iso(range.start).slice(0, 7),
      counts: rows,
      difference: sumOf(rows.filter((c) => c.status !== "returned"), (c) => c.difference),
      entries: { money_in, money_out, total_in, total_out, parts_transfer },
    },
  };
}

export interface DrawerDay {
  date: string;
  /** open = not counted yet; the figures are then those so far */
  status: "open" | "submitted" | "approved";
  /** Day of the count before this one: everything after it is in these figures */
  since: string;
  statement: Statement;
  counted: number | null;
  difference: number | null;
  /** The rows behind the figures, rejected ones left out */
  entries: Array<ReturnType<typeof describeEntry>>;
  payments: Array<ReturnType<typeof describePayment>>;
}

/**
 * One day of the drawer, for reports. Null when the drawer was not in use yet, or
 * when nobody counted that day and a later count took it in.
 */
export async function getDrawerDay(date: Date): Promise<DrawerDay | null> {
  const count = await prisma.cashCount.findFirst({
    where: { businessDate: date, isStart: false, status: ACTIVE },
    include: countRelations,
  });
  if (count) {
    const before = await prisma.cashCount.findFirst({
      where: { status: ACTIVE, OR: [{ businessDate: { lt: date } }, { businessDate: date, isStart: true }] },
      orderBy: NEWEST,
    });
    const shown = describeCount(count);
    return {
      date: iso(date),
      status: count.status as "submitted" | "approved",
      since: iso(before?.businessDate ?? date),
      statement: statementOf(count),
      counted: shown.counted,
      difference: shown.difference,
      entries: count.entries.filter((e) => e.status !== "rejected").map(describeEntry),
      payments: count.items.filter((i) => countsIn(count, i)).map((i) => describePayment(i.payment)),
    };
  }

  const last = await lastCount(prisma);
  if (!last || date < last.businessDate || (!last.isStart && date <= last.businessDate)) return null;
  const round = await openRound(prisma, last, date);
  const received = round.payments.filter((p) => p.included).map((p) => p.row);
  const entries = round.entries.filter((e) => e.status !== "rejected");
  return {
    date: iso(date),
    status: "open",
    since: iso(last.businessDate),
    statement: buildStatement(last.countedAmount, { received: received.map(movement), handedBack: round.handedBack, entries }),
    counted: null,
    difference: null,
    entries: entries.map(describeEntry),
    payments: received.map(describePayment),
  };
}

// ─── Money in and out ─────────────────────────────────────────────────────────

/** The count a new row of that day belongs to; null = the open round. */
async function countFor(tx: Tx, date: Date, afterCount: boolean): Promise<string | null> {
  const start = await tx.cashCount.findFirst({ where: { isStart: true, status: ACTIVE } });
  if (!start) throw httpError(409, "ต้องตั้งยอดเงินเริ่มต้นในเก๊ะก่อน");
  if (date < start.businessDate) {
    throw httpError(409, `หน้ารายการเบ็ดเตล็ดเริ่มใช้วันที่ ${formatThaiDate(start.businessDate)} บันทึกก่อนวันนั้นไม่ได้`);
  }
  const [count, next] = await tx.cashCount.findMany({
    where: { isStart: false, status: ACTIVE, businessDate: { gte: date } },
    orderBy: { businessDate: "asc" },
    take: 2,
  });
  if (!count) return null;
  const sameDay = count.businessDate.getTime() === date.getTime();
  const target = sameDay && (afterCount || count.status === "approved") ? next : count;
  if (target?.status === "approved") {
    throw httpError(
      409,
      `ปิดยอดเงินในเก๊ะวันที่ ${formatThaiDate(target.businessDate)} แล้ว รายการที่ลืมบันทึกให้ลงเป็นวันที่ปัจจุบัน`
    );
  }
  return target?.id ?? null;
}

/**
 * The parts total is one figure a day. Once that day's drawer was counted, parts
 * sold after it can come as a second one; the answer then is a warning, as it may
 * also be the same figure typed twice.
 */
async function checkOnePartsTotal(tx: Tx, date: Date, lines: EntryLine[], countId: string | null): Promise<string[]> {
  const parts = lines.filter((l) => l.category === PARTS_SALES).length;
  if (parts === 0) return [];
  const day = `ยอดขายอะไหล่ของวันที่ ${formatThaiDate(date)}`;
  if (parts > 1) throw httpError(409, `${day} บันทึกได้รายการเดียว`);
  const existing = await tx.cashEntry.findMany({
    where: { category: PARTS_SALES, businessDate: date, status: { not: "rejected" } },
  });
  const same = existing.find((e) => e.countId === countId);
  if (same) {
    throw httpError(
      409,
      `${day} บันทึกแล้วในเอกสาร ${same.docNumber} ${
        same.status === "approved" ? "ให้ผู้จัดการปฏิเสธก่อน แล้วแก้ไขรายการเดิม" : "ให้แก้ไขรายการเดิม"
      }`
    );
  }
  return existing.map((e) => `${day} มีอยู่แล้วในเอกสาร ${e.docNumber} รายการใหม่นี้นับเป็นยอดเพิ่ม ถ้าเป็นยอดเดียวกันให้กดยกเลิก`);
}

/** Buddhist year and month, R = received or P = paid, and a running number: 6912P-0001 */
async function nextDocNumber(tx: Tx, date: Date, letter: "R" | "P"): Promise<string> {
  const prefix = `${String(date.getUTCFullYear() + 543).slice(2)}${iso(date).slice(5, 7)}${letter}-`;
  const [last] = await tx.$queryRaw<Array<{ doc_number: string }>>`
    SELECT doc_number FROM cash_entries WHERE doc_number LIKE ${`${prefix}%`}
    ORDER BY CHAR_LENGTH(doc_number) DESC, doc_number DESC LIMIT 1`;
  const number = last ? parseInt(last.doc_number.slice(prefix.length), 10) : 0;
  return `${prefix}${String(number + 1).padStart(4, "0")}`;
}

const lineColumns = (line: EntryLine) => ({
  category: line.category,
  description: line.description || null,
  reference: line.reference || null,
  amount: line.amount,
  transferAmount: line.category === PARTS_SALES ? line.transfer_amount : null,
});

export async function createEntries(input: CreateEntriesInput, userId: string) {
  const date = dayOf(input.date);
  const { direction } = categoryOf(input.lines[0]!.category)!;
  return changeDrawer(async (tx) => {
    const countId = await countFor(tx, date, input.after_count);
    const warnings = await checkOnePartsTotal(tx, date, input.lines, countId);
    const docNumber = await nextDocNumber(tx, date, direction === "cash_in" ? "R" : "P");
    await tx.cashEntry.createMany({
      data: input.lines.map((line, i) => ({
        docNumber,
        lineNumber: i + 1,
        businessDate: date,
        direction,
        countId,
        recordedByUserId: userId,
        ...lineColumns(line),
      })),
    });
    const rows = await tx.cashEntry.findMany({ where: { docNumber }, include: entryPeople, orderBy: { lineNumber: "asc" } });
    return { data: { doc_number: docNumber, entries: rows.map(describeEntry) }, ...(warnings.length > 0 && { warnings }) };
  });
}

/** Whether the shop counts its drawer in the system yet. */
export const drawerStarted = async (): Promise<boolean> =>
  (await prisma.cashCount.count({ where: { isStart: true, status: ACTIVE } })) > 0;

/**
 * Cash of a customer's deposit going out, as a row of its own document. Only
 * inside changeDrawer; the deposits module keeps the link to it.
 */
export async function addDepositEntry(
  tx: Tx,
  entry: { date: Date; category: string; description: string; reference: string; amount: number; userId: string }
): Promise<CashEntry> {
  return tx.cashEntry.create({
    data: {
      docNumber: await nextDocNumber(tx, entry.date, "P"),
      lineNumber: 1,
      businessDate: entry.date,
      direction: "cash_out",
      category: entry.category,
      description: entry.description,
      reference: entry.reference,
      amount: entry.amount,
      countId: await countFor(tx, entry.date, true),
      recordedByUserId: entry.userId,
    },
  });
}

/** Rows of an approved count no longer change: its difference was signed off with them. */
async function changeableEntries(tx: Tx, ids: string[]): Promise<CashEntry[]> {
  const unique = [...new Set(ids)];
  const rows = await tx.cashEntry.findMany({ where: { id: { in: unique } }, include: { count: true } });
  if (rows.length !== unique.length) throw httpError(404, "ไม่พบรายการเงินเข้าออก");
  const closed = rows.find((r) => r.count?.status === "approved");
  if (closed) throw httpError(409, `ปิดยอดเงินในเก๊ะวันที่ ${formatThaiDate(closed.count!.businessDate)} แล้ว เปลี่ยนรายการนี้ไม่ได้`);
  return rows;
}

/** Correct a row. It waits for approval again, also when it was rejected. */
export async function updateEntry(id: string, line: EntryLine, userId: string) {
  return changeDrawer(async (tx) => {
    const [entry] = await changeableEntries(tx, [id]);
    if (entry!.recordedByUserId !== userId) throw httpError(403, "แก้ไขได้เฉพาะผู้บันทึกรายการนี้");
    if (entry!.status === "approved") throw httpError(409, "รายการนี้อนุมัติแล้ว แก้ไขไม่ได้");
    if (categoryOf(entry!.category)?.fromDeposits) {
      throw httpError(409, "รายการนี้มาจากเงินฝากลูกค้า ให้ยกเลิกแล้วบันทึกใหม่ที่หน้ามัดจำและเงินฝาก");
    }
    if (categoryOf(line.category)!.direction !== entry!.direction) {
      throw httpError(400, "เปลี่ยนเงินเข้าเป็นเงินออก หรือเงินออกเป็นเงินเข้าไม่ได้ ให้ยกเลิกแล้วบันทึกใหม่");
    }
    if (line.category !== entry!.category || entry!.status === "rejected") {
      await checkOnePartsTotal(tx, entry!.businessDate, [line], entry!.countId);
    }
    const updated = await tx.cashEntry.update({
      where: { id },
      data: { ...lineColumns(line), status: "pending", decidedByUserId: null, decidedAt: null, rejectReason: null },
      include: entryPeople,
    });
    return { data: describeEntry(updated) };
  });
}

const NOT_OWN = "คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นที่มีสิทธิ์เป็นผู้อนุมัติ";
const ROW_CHANGED = "มีรายการถูกแก้ไขระหว่างที่เปิดดู กรุณาตรวจอีกครั้ง";

/** Whether these are exactly the rows the approver had on screen, unchanged since. */
function sameRows(rows: CashEntry[], seen: Array<{ id: string; updated_at: string }>): boolean {
  const versions = new Map(seen.map((e) => [e.id, new Date(e.updated_at).getTime()]));
  return rows.length === versions.size && rows.every((r) => versions.get(r.id) === r.updatedAt.getTime());
}

export async function decideEntries(input: DecideEntriesInput, user: DrawerUser) {
  return changeDrawer(async (tx) => {
    const rows = await changeableEntries(tx, input.entries.map((e) => e.id));
    const mine = rows.filter((r) => r.recordedByUserId === user.id);
    const decided = { decidedByUserId: user.id, decidedAt: new Date() };
    const ids = rows.map((r) => r.id);

    if (input.approved) {
      if (!user.canApprove) throw httpError(403, "ไม่มีสิทธิ์อนุมัติรายการเบ็ดเตล็ด");
      if (mine.length > 0 && !user.approvesOwn) throw httpError(403, NOT_OWN);
      if (rows.some((r) => r.status !== "pending")) throw httpError(409, "มีรายการที่อนุมัติหรือปฏิเสธไปแล้ว กรุณารีเฟรช");
      if (!sameRows(rows, input.entries)) throw httpError(409, ROW_CHANGED);
      await tx.cashEntry.updateMany({ where: { id: { in: ids } }, data: { ...decided, status: "approved" } });
    } else {
      if (rows.some((r) => r.status === "rejected")) throw httpError(409, "รายการนี้ถูกปฏิเสธไปแล้ว กรุณารีเฟรช");
      // Taking back one's own row needs no right to approve, as long as nobody has approved it
      const ownPending = rows.every((r) => r.recordedByUserId === user.id && r.status === "pending");
      if (!user.canApprove && !ownPending) throw httpError(403, "ไม่มีสิทธิ์ปฏิเสธรายการนี้");
      if (!ownPending && (input.reason ?? "").length < 3) {
        throw httpError(400, "กรุณาระบุเหตุผลที่ปฏิเสธ (อย่างน้อย 3 ตัวอักษร)");
      }
      await tx.cashEntry.updateMany({
        where: { id: { in: ids } },
        data: { ...decided, status: "rejected", rejectReason: input.reason || "ผู้บันทึกยกเลิกเอง" },
      });
      // The money is back in the deposits it came from
      const payouts = await tx.depositPayout.findMany({ where: { cashEntryId: { in: ids } }, select: { depositId: true } });
      await settleDeposits(tx, payouts.map((p) => p.depositId));
    }
    return { data: { ids, status: input.approved ? "approved" : "rejected" } };
  }, FRESH_READS);
}

// ─── Counting ─────────────────────────────────────────────────────────────────

const CHANGED = "มีรายการเปลี่ยนไประหว่างที่นับ ระบบโหลดยอดใหม่ให้แล้ว กรุณาตรวจอีกครั้งก่อนส่ง";

/** What the form listed must be what is there now; answers which payments were ticked. */
function checkListed(
  payments: Array<{ row: { id: string; verified: boolean } }>,
  listed: Array<{ id: string; verified: boolean; included: boolean }>
): Set<string> {
  const seen = new Map(listed.map((p) => [p.id, p.verified]));
  if (seen.size !== payments.length || payments.some((p) => seen.get(p.row.id) !== p.row.verified)) {
    throw httpError(409, CHANGED);
  }
  return new Set(listed.filter((p) => p.included).map((p) => p.id));
}

const itemsOf = (countId: string, kind: "received" | "left_out" | "returned", rows: PaymentRow[], note?: string) =>
  rows.map((p) => ({ id: randomUUID(), countId, paymentId: p.id, kind, amount: p.amount, note: note || null }));

/** Put the first amount into the drawer. What came in before is part of it. */
export async function startDrawer(input: StartInput, userId: string) {
  return changeDrawer(async (tx) => {
    if (await lastCount(tx)) throw httpError(409, "ตั้งยอดเงินเริ่มต้นไปแล้ว");
    const today = todayInBangkok();
    const { payments } = await openRound(tx, null, today);
    const ticked = checkListed(payments, input.payments);
    if ((await approvedMark(tx)) !== input.approved_before) {
      throw httpError(409, "มีเงินสดจากลูกค้าเข้ามาระหว่างที่นับ กรุณานับอีกครั้งให้รวมเงินก้อนนั้น");
    }
    const now = new Date();
    const count = await tx.cashCount.create({
      data: {
        businessDate: today,
        isStart: true,
        status: "approved",
        expectedAmount: input.counted,
        countedAmount: input.counted,
        denominations: input.denominations ?? Prisma.DbNull,
        notes: input.notes || null,
        countedByUserId: userId,
        countedAt: now,
        decidedByUserId: userId,
        decidedAt: now,
      },
    });
    await tx.cashCountItem.createMany({
      data: itemsOf(count.id, "received", payments.map((p) => p.row).filter((p) => ticked.has(p.id))),
    });
    // Every cash payment approved so far, which can be thousands of rows
    await tx.$executeRaw`
      INSERT IGNORE INTO cash_count_items (id, count_id, payment_id, kind, amount)
      SELECT UUID(), ${count.id}, p.id, 'left_out', 0 FROM payments p
      WHERE p.payment_channel = 'cash' AND p.verified = 1 AND p.rejected_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM cash_count_items i WHERE i.payment_id = p.id)`;
    return { data: describeCount(await requireCount(tx, count.id)) };
    // Read committed: copying from payments would otherwise hold every row of it
  }, { isolationLevel: "ReadCommitted" });
}

export async function submitCount(input: SubmitCountInput, userId: string) {
  const date = dayOf(input.date);
  return changeDrawer(async (tx) => {
    const last = await lastCount(tx);
    if (!last) throw httpError(409, "ต้องตั้งยอดเงินเริ่มต้นในเก๊ะก่อน");
    if (date < last.businessDate || (!last.isStart && date <= last.businessDate)) {
      throw httpError(409, `นับเงินของวันที่ ${formatThaiDate(last.businessDate)} ไปแล้ว เลือกวันที่หลังจากนั้น`);
    }

    const round = await openRound(tx, last, date);
    const ticked = checkListed(round.payments, input.payments);
    const received = round.payments.filter((p) => ticked.has(p.row.id)).map((p) => p.row);
    const { expected, total_in, total_out } = buildStatement(last.countedAmount, {
      received: received.map(movement),
      handedBack: round.handedBack,
      entries: round.entries,
    });
    if (satang(expected) !== satang(input.expected)) throw httpError(409, CHANGED);

    // Not ticked: approved money that never came into the drawer, or money of a day
    // already counted, is settled here. Any other waits: nobody has paid it yet
    const leftOut = round.payments.filter((p) => !ticked.has(p.row.id) && (p.row.verified || p.backdated));
    if (leftOut.some((p) => !p.backdated) && (input.left_out_reason ?? "").length < 3) {
      throw httpError(400, "กรุณาระบุเหตุผลที่เงินสดซึ่งอนุมัติแล้วไม่ได้อยู่ในเก๊ะ");
    }
    if (satang(input.counted) !== satang(expected) && (input.notes ?? "").length < 3) {
      throw httpError(400, "เงินขาดหรือเกิน กรุณาระบุเหตุผลในหมายเหตุ");
    }

    const count = await tx.cashCount.create({
      data: {
        businessDate: date,
        openingAmount: last.countedAmount,
        totalIn: total_in,
        totalOut: total_out,
        expectedAmount: expected,
        countedAmount: input.counted,
        denominations: input.denominations ?? Prisma.DbNull,
        notes: input.notes || null,
        countedByUserId: userId,
        countedAt: new Date(),
      },
    });
    await tx.cashCountItem.createMany({
      data: [
        ...itemsOf(count.id, "received", received),
        ...itemsOf(count.id, "returned", round.handedBack),
        ...leftOut.flatMap((p) =>
          itemsOf(count.id, "left_out", [p.row], p.backdated ? "บันทึกย้อนหลัง เงินถูกนับไปแล้วก่อนหน้านี้" : input.left_out_reason)
        ),
      ].sort((a, b) => a.paymentId.localeCompare(b.paymentId)),
    });
    await tx.cashEntry.updateMany({
      where: { id: { in: round.entries.map((e) => e.id) } },
      data: { countId: count.id },
    });
    return { data: describeCount(await requireCount(tx, count.id)) };
  });
}

export async function decideCount(id: string, input: DecideCountInput, user: DrawerUser) {
  return changeDrawer(async (tx) => {
    const count = await requireCount(tx, id);
    if (count.status === "returned") throw httpError(409, "ยอดนับนี้ถูกตีกลับไปแล้ว กรุณารีเฟรช");
    return input.approved ? approveCount(tx, count, input, user) : returnCount(tx, count, input.reason, user);
  });
}

async function approveCount(
  tx: Tx,
  count: FullCount,
  input: Extract<DecideCountInput, { approved: true }>,
  user: DrawerUser
) {
  if (!user.canApprove) throw httpError(403, "ไม่มีสิทธิ์อนุมัติรายการเบ็ดเตล็ด");
  if (count.status === "approved") throw httpError(409, "ยอดนับนี้อนุมัติแล้ว กรุณารีเฟรช");
  if (count.countedByUserId === user.id && !user.approvesOwn) {
    throw httpError(403, "คุณเป็นผู้นับเงินรอบนี้ ต้องให้ผู้อื่นที่มีสิทธิ์เป็นผู้อนุมัติ");
  }
  const earlier = await tx.cashCount.findFirst({
    where: { status: "submitted", businessDate: { lt: count.businessDate } },
    orderBy: { businessDate: "asc" },
  });
  if (earlier) throw httpError(409, `ต้องอนุมัติยอดของวันที่ ${formatThaiDate(earlier.businessDate)} ก่อน`);

  const pending = count.entries.filter((e) => e.status === "pending");
  if (pending.length > 0 && input.entries.length === 0) {
    throw httpError(409, `ยังมีรายการเงินเข้าออกรออนุมัติ ${pending.length} รายการ`);
  }
  if (!sameRows(pending, input.entries)) throw httpError(409, ROW_CHANGED);
  if (pending.some((e) => e.recordedByUserId === user.id) && !user.approvesOwn) throw httpError(403, NOT_OWN);

  const kept = new Set(input.kept_payment_ids);
  const { expected, total_in, total_out } = statementOf(count, kept);
  if (satang(expected) !== satang(input.expected)) {
    throw httpError(409, "ยอดที่ควรมีเปลี่ยนไประหว่างที่เปิดดู กรุณาตรวจอีกครั้ง");
  }

  const decided = { decidedByUserId: user.id, decidedAt: new Date() };
  await tx.cashEntry.updateMany({ where: { id: { in: pending.map((e) => e.id) } }, data: { ...decided, status: "approved" } });
  // Rejected since the count: they were not in the figures just approved, and must not come back later
  const rejected = count.items.filter((i) => i.kind === "received" && !countsIn(count, i, kept)).map((i) => i.id);
  await tx.cashCountItem.updateMany({
    where: { id: { in: rejected } },
    data: { kind: "left_out", note: "ปฏิเสธการรับชำระก่อนอนุมัติยอดนับ" },
  });
  await tx.cashCount.update({
    where: { id: count.id },
    data: { ...decided, status: "approved", totalIn: total_in, totalOut: total_out, expectedAmount: expected },
  });
  return { data: describeCount(await requireCount(tx, count.id)) };
}

/** Undo a count, so that the drawer is counted again. Only the newest one: later ones open with its amount. */
async function returnCount(tx: Tx, count: FullCount, reason: string, user: DrawerUser) {
  const ownWaiting = count.status === "submitted" && count.countedByUserId === user.id;
  if (!user.canApprove && !ownWaiting) throw httpError(403, "ไม่มีสิทธิ์ตีกลับยอดนับนี้");
  const last = await lastCount(tx);
  if (last?.id !== count.id) throw httpError(409, "มีการนับเงินหลังจากวันนี้แล้ว ต้องตีกลับยอดของวันที่ใหม่กว่าก่อน");
  // Money that moved since would vanish into a new start, with nothing to compare it to
  const since = count.isStart ? await openRound(tx, count, todayInBangkok()) : null;
  if (since && (since.payments.some((p) => p.included) || since.entries.some((e) => e.status !== "rejected"))) {
    throw httpError(409, "มีเงินเข้าออกหลังตั้งยอดเริ่มต้นแล้ว ตั้งใหม่ไม่ได้ ให้นับเงินตามจริงและใส่เหตุผลแทน");
  }

  const { total_in, total_out, expected } = describeCount(count);
  await tx.cashCountItem.deleteMany({ where: { countId: count.id } });
  await tx.cashEntry.updateMany({ where: { countId: count.id }, data: { countId: null } });
  await tx.cashCount.update({
    where: { id: count.id },
    data: {
      status: "returned",
      totalIn: total_in,
      totalOut: total_out,
      expectedAmount: expected,
      decidedByUserId: user.id,
      decidedAt: new Date(),
      decisionNote: reason,
    },
  });
  return { data: describeCount(await requireCount(tx, count.id)) };
}
