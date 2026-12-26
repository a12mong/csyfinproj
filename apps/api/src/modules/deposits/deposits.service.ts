import type { CustomerDeposit, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../../lib/dates.js";
import { nextDepositNumber } from "../../lib/doc-number.js";
import { NEEDS_SLIP } from "../../lib/form.js";
import { httpError, type Paging } from "../../lib/http-error.js";
import { FRESH_READS, lockDeposits, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { addDepositEntry, changeDrawer, drawerStarted } from "../cash-drawer/index.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/index.js";
import { releaseBike, reserveBike } from "../inventory/index.js";
import type {
  CreateDepositInput,
  DecidePayoutInput,
  ListDepositsInput,
  PayoutInput,
  UpdateDepositInput,
} from "./deposits.schemas.js";
import {
  DEPOSIT_LABELS,
  DEPOSIT_PURPOSE,
  depositFigures,
  depositFiguresOf,
  payoutStatus,
  settleDeposit,
} from "../balances/index.js";

const person = { select: { id: true, name: true } } as const;
const bikeFields = { select: { id: true, brand: true, model: true, color: true, chassisNumber: true, status: true } } as const;

const depositInclude = {
  customer: { select: { id: true, name: true, phone: true } },
  motorcycle: bikeFields,
  sale: { select: { id: true, saleDate: true, motorcycle: bikeFields } },
  createdBy: person,
  payments: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      recordedBy: person,
      verifiedBy: person,
      sale: { select: { id: true, motorcycle: bikeFields } },
      wholesaleBill: { select: { id: true, billNumber: true } },
      ...RECEIPT_OF_PAYMENT,
    },
  },
  payouts: {
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      cashEntry: { select: { status: true, docNumber: true, rejectReason: true } },
      recordedBy: person,
      decidedBy: person,
    },
  },
} satisfies Prisma.CustomerDepositInclude;
type FullDeposit = Prisma.CustomerDepositGetPayload<{ include: typeof depositInclude }>;

const bikeOf = (m: { id: string; brand: string; model: string; color: string; chassisNumber: string; status: string } | null) =>
  m && { id: m.id, name: `${m.brand} ${m.model}`, color: m.color, chassis_number: m.chassisNumber, status: m.status };

const iso = (d: Date) => d.toISOString().slice(0, 10);
const stateOf = (p: { verified: boolean; rejectedAt: Date | null }) =>
  p.rejectedAt ? "rejected" : p.verified ? "approved" : "pending";

function describe(d: FullDeposit) {
  const movements = [
    ...d.payments.map((p) => {
      const isUse = p.paymentChannel === "deposit";
      return {
        id: p.id,
        type: isUse ? ("used" as const) : ("received" as const),
        amount: Number(p.amount),
        date: iso(p.paymentDate),
        channel: p.paymentChannel as string | null,
        state: stateOf(p),
        notes: isUse ? null : p.notes,
        slip_image_url: p.slipImageUrl,
        reference: p.wholesaleBill?.billNumber ?? null,
        sale_id: isUse ? p.saleId : null,
        wholesale_bill_id: p.wholesaleBillId,
        bike: isUse ? bikeOf(p.sale?.motorcycle ?? null) : null,
        recorded_by: p.recordedBy,
        decided_by: p.verifiedBy,
        reject_reason: null as string | null,
        receipt: receiptOf(p),
        created_at: p.createdAt,
      };
    }),
    ...d.payouts.map((p) => ({
      id: p.id,
      type: p.kind,
      amount: Number(p.amount),
      date: iso(p.paidOn),
      channel: p.channel as string | null,
      state: payoutStatus(p) as string,
      notes: p.notes,
      slip_image_url: p.slipImageUrl,
      reference: p.cashEntry?.docNumber ?? null,
      sale_id: null,
      wholesale_bill_id: null,
      bike: null,
      recorded_by: p.recordedBy,
      decided_by: p.decidedBy,
      reject_reason: p.cashEntry?.rejectReason ?? p.rejectReason,
      receipt: null,
      created_at: p.createdAt,
    })),
  ].sort((a, b) => a.created_at.getTime() - b.created_at.getTime());
  return {
    id: d.id,
    deposit_number: d.depositNumber,
    kind: d.kind,
    kind_label: DEPOSIT_LABELS[d.kind],
    status: d.closedAt ? "closed" : "open",
    customer: d.customer,
    motorcycle: bikeOf(d.motorcycle ?? d.sale?.motorcycle ?? null),
    wanted: d.wanted,
    sale_id: d.saleId,
    notes: d.notes,
    created_at: d.createdAt,
    created_by: d.createdBy,
    closed_at: d.closedAt,
    ...depositFiguresOf(d),
    movements,
  };
}

export async function getDeposit(id: string) {
  const deposit = await prisma.customerDeposit.findUnique({ where: { id }, include: depositInclude });
  if (!deposit) throw httpError(404, "ไม่พบรายการเงินฝาก");
  return { data: describe(deposit) };
}

/** Money out that nobody has approved. Cash of the drawer follows its row there, see payoutStatus */
const WAITING = {
  payouts: { some: { OR: [{ cashEntryId: null, status: "pending" }, { cashEntry: { status: "pending" } }] } },
} satisfies Prisma.CustomerDepositWhereInput;
const IN_STATE: Record<ListDepositsInput["state"], Prisma.CustomerDepositWhereInput> = {
  open: { closedAt: null },
  closed: { closedAt: { not: null } },
  waiting: WAITING,
  all: {},
};

export async function listDeposits(filter: ListDepositsInput, { page, limit, skip }: Paging) {
  const base: Prisma.CustomerDepositWhereInput = {
    customerId: filter.customer_id,
    ...(filter.q && {
      OR: [
        { depositNumber: { contains: filter.q } },
        { customer: { name: { contains: filter.q } } },
        { customer: { phone: { contains: filter.q } } },
        { motorcycle: { chassisNumber: { contains: filter.q } } },
        { sale: { motorcycle: { chassisNumber: { contains: filter.q } } } },
      ],
    }),
  };
  const open = { ...base, closedAt: null };
  const where: Prisma.CustomerDepositWhereInput = {
    ...base,
    kind: filter.kind,
    ...IN_STATE[filter.state],
  };
  const [rows, total, held, waiting] = await Promise.all([
    prisma.customerDeposit.findMany({
      where,
      skip,
      take: limit,
      include: depositInclude,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    }),
    prisma.customerDeposit.count({ where }),
    prisma.customerDeposit.findMany({
      where: open,
      select: {
        kind: true,
        payments: true,
        payouts: { include: { cashEntry: { select: { status: true, docNumber: true, rejectReason: true } } } },
      },
    }),
    prisma.customerDeposit.count({ where: { ...base, ...WAITING } }),
  ]);
  const heldOf = (kind: string) => {
    const mine = held.filter((d) => d.kind === kind);
    return {
      count: mine.length,
      amount: mine.reduce((sum, d) => sum + Math.round(depositFiguresOf(d).balance * 100), 0) / 100,
    };
  };
  return {
    data: rows.map(describe),
    total,
    page,
    /** What the shop holds for customers now, and how many deposits have money out to approve */
    summary: { booking: heldOf("booking"), transfer_fee: heldOf("transfer_fee"), waiting },
  };
}

// ─── Money in ─────────────────────────────────────────────────────────────────

/** The deposit and the payment that fills it, inside the caller's transaction. */
export async function openDeposit(
  tx: Tx,
  input: {
    kind: CustomerDeposit["kind"];
    customerId: string;
    motorcycleId?: string;
    wanted?: string;
    saleId?: string;
    notes?: string;
    amount: number;
    channel: "cash" | "bank_transfer";
    slip?: string;
    date: Date;
    batchId?: string;
  },
  userId: string
) {
  const deposit = await tx.customerDeposit.create({
    data: {
      depositNumber: await nextDepositNumber(tx, todayInBangkok()),
      kind: input.kind,
      customerId: input.customerId,
      motorcycleId: input.motorcycleId ?? null,
      wanted: input.wanted ?? null,
      saleId: input.saleId ?? null,
      notes: input.notes ?? null,
      createdByUserId: userId,
    },
  });
  const payment = await tx.payment.create({
    data: {
      depositId: deposit.id,
      // On the sale's own list too: it was handed over together with the rest
      saleId: input.saleId ?? null,
      purpose: DEPOSIT_PURPOSE[input.kind],
      amount: input.amount,
      paymentDate: input.date,
      paymentChannel: input.channel,
      slipImageUrl: input.slip ?? null,
      recordedByUserId: userId,
      // Marks money that was really handed over, unlike the rows a sale only expects
      batchId: input.batchId ?? deposit.id,
    },
  });
  return { deposit, payment };
}

export async function createDeposit(input: CreateDepositInput, userId: string) {
  if (input.payment_channel === "bank_transfer" && !input.slip_image) throw httpError(400, NEEDS_SLIP);
  const customer = await prisma.customer.findUnique({ where: { id: input.customer_id }, select: { type: true } });
  if (!customer) throw httpError(404, "ไม่พบลูกค้า");
  if (customer.type === "finance") throw httpError(400, "เงินฝากต้องเป็นของลูกค้า ไม่ใช่บริษัทไฟแนนซ์");
  const isBooking = input.kind === "booking";
  if (input.sale_id && !isBooking) {
    const sale = await prisma.sale.findUnique({ where: { id: input.sale_id } });
    if (!sale || sale.status === "cancelled") throw httpError(409, "ไม่พบรายการขาย หรือรายการขายถูกยกเลิกแล้ว");
    if (![sale.customerId, sale.buyerCustomerId].includes(input.customer_id)) {
      throw httpError(409, "รายการขายนี้เป็นของลูกค้ารายอื่น");
    }
  }

  const id = await retryOnDeadlock(() =>
    prisma.$transaction(async (tx) => {
      const motorcycleId = isBooking ? input.motorcycle_id : undefined;
      if (motorcycleId) await reserveBike(tx, motorcycleId, "");
      const { deposit } = await openDeposit(
        tx,
        {
          kind: input.kind,
          customerId: input.customer_id,
          motorcycleId,
          wanted: isBooking ? input.wanted : undefined,
          saleId: isBooking ? undefined : input.sale_id,
          notes: input.notes,
          amount: input.amount,
          channel: input.payment_channel,
          slip: input.slip_image,
          date: input.payment_date ? new Date(input.payment_date) : todayInBangkok(),
        },
        userId
      );
      return deposit.id;
    })
  );
  return getDeposit(id);
}

/** The motorcycle has arrived, or the customer wants another one. */
export async function updateDeposit(id: string, input: UpdateDepositInput) {
  await retryOnDeadlock(() =>
    prisma.$transaction(async (tx) => {
      const [deposit] = await lockDeposits(tx, [id]);
      const next = input.motorcycle_id;
      if (next !== undefined && next !== deposit!.motorcycleId) {
        if (deposit!.kind !== "booking" || deposit!.closedAt) throw httpError(409, "เปลี่ยนรถที่จองได้เฉพาะมัดจำที่ยังถืออยู่");
        if (deposit!.motorcycleId) await releaseBike(tx, deposit!.motorcycleId, id);
        if (next) await reserveBike(tx, next, id);
      }
      await tx.customerDeposit.update({
        where: { id },
        data: { motorcycleId: next, wanted: input.wanted, notes: input.notes },
      });
    }, FRESH_READS)
  );
  return getDeposit(id);
}

// ─── Money out ────────────────────────────────────────────────────────────────

const PAYOUT_LABELS = {
  refund: "คืนเงิน",
  fee_paid: "จ่ายค่าโอนเล่ม",
  kept: "ร้านเก็บเงินไว้",
} as const;

/** Refund, pay the fee, or keep it. Waits for approval by someone else, like every movement of money. */
export async function payOut(id: string, input: PayoutInput, userId: string) {
  const cash = input.channel === "cash" && input.kind !== "kept";
  if (input.channel === "bank_transfer" && input.kind !== "kept" && !input.slip_image) {
    throw httpError(400, "จ่ายแบบโอนต้องแนบรูปสลิป");
  }
  const date = input.paid_on ? new Date(input.paid_on) : todayInBangkok();
  // A shop that doesn't count its drawer in the system yet has no entries there
  const fromDrawer = cash && (await drawerStarted());

  const run = async (tx: Tx) => {
    const [deposit] = await lockDeposits(tx, [id]);
    if (input.kind === "fee_paid" && deposit!.kind !== "transfer_fee") {
      throw httpError(409, "มัดจำจองรถจ่ายเป็นค่าโอนเล่มไม่ได้");
    }
    if (input.kind === "kept" && deposit!.kind !== "booking") {
      throw httpError(409, "เงินฝากค่าโอนเล่มเป็นเงินของลูกค้า ร้านเก็บไว้ไม่ได้ ให้คืนส่วนที่เหลือ");
    }
    const { balance } = await depositFigures(tx, id);
    if (input.amount > balance) {
      throw httpError(400, `${PAYOUT_LABELS[input.kind]}ได้ไม่เกินยอดที่เหลือ ${balance.toFixed(2)} บาท`);
    }
    const { customer } = await tx.customerDeposit.findUniqueOrThrow({
      where: { id },
      select: { customer: { select: { name: true } } },
    });
    const entry = fromDrawer
      ? await addDepositEntry(tx, {
          date,
          category: input.kind === "fee_paid" ? "held_fee_paid" : "deposit_refund",
          description: [customer.name, input.notes].filter(Boolean).join(" · ").slice(0, 255),
          reference: deposit!.depositNumber,
          amount: input.amount,
          userId,
        })
      : null;
    await tx.depositPayout.create({
      data: {
        depositId: id,
        kind: input.kind,
        amount: input.amount,
        paidOn: date,
        channel: input.kind === "kept" ? null : input.channel!,
        slipImageUrl: input.slip_image ?? null,
        notes: input.notes ?? null,
        cashEntryId: entry?.id ?? null,
        recordedByUserId: userId,
      },
    });
    await settleDeposit(tx, deposit!);
  };
  await (fromDrawer ? changeDrawer(run, FRESH_READS) : retryOnDeadlock(() => prisma.$transaction(run, FRESH_READS)));
  return getDeposit(id);
}

/** Decide a payout that is not a drawer entry: those are decided on the drawer's page. */
export async function decidePayout(
  id: string,
  payoutId: string,
  input: DecidePayoutInput,
  user: { id: string; canApprove: boolean; approvesOwn: boolean }
) {
  await retryOnDeadlock(() =>
    prisma.$transaction(async (tx) => {
      const [deposit] = await lockDeposits(tx, [id]);
      const payout = await tx.depositPayout.findFirst({ where: { id: payoutId, depositId: id } });
      if (!payout) throw httpError(404, "ไม่พบรายการจ่ายเงินฝาก");
      if (payout.cashEntryId) throw httpError(409, "รายการนี้จ่ายจากเก๊ะ อนุมัติหรือปฏิเสธที่หน้ารายการเบ็ดเตล็ด");
      if (payout.status !== "pending") throw httpError(409, "รายการนี้ถูกอนุมัติหรือปฏิเสธไปแล้ว กรุณารีเฟรช");
      const own = payout.recordedByUserId === user.id;
      if (input.approved) {
        if (!user.canApprove) throw httpError(403, "ไม่มีสิทธิ์อนุมัติรายการนี้");
        if (own && !user.approvesOwn) throw httpError(403, "คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นที่มีสิทธิ์เป็นผู้อนุมัติ");
      } else {
        if (!user.canApprove && !own) throw httpError(403, "ไม่มีสิทธิ์ปฏิเสธรายการนี้");
        if (!own && (input.reason ?? "").length < 3) throw httpError(400, "กรุณาระบุเหตุผลที่ปฏิเสธ (อย่างน้อย 3 ตัวอักษร)");
      }
      await tx.depositPayout.update({
        where: { id: payoutId },
        data: {
          status: input.approved ? "approved" : "rejected",
          decidedByUserId: user.id,
          decidedAt: new Date(),
          rejectReason: input.approved ? null : (input.reason ?? "ผู้บันทึกยกเลิกเอง"),
        },
      });
      await settleDeposit(tx, deposit!);
    })
  );
  return getDeposit(id);
}
