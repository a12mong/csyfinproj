import type { Json } from "./api.js";
import { addDays, isSaturday } from "./clock.js";
import type { Shop } from "./shop.js";

const round2 = (n: number) => Math.round(n * 100) / 100;

// ─── The manager approves the day's money ─────────────────────────────────────

/** A finance company owes it, and nobody has said that it came */
const isExpected = (p: Json) => (p.purpose === "finance_payout" || p.purpose === "commission") && !p.batchId;

async function approvePayments(shop: Shop): Promise<void> {
  const { api, team } = shop;
  const { data, total } = await api.get(team.admin, "/payments?verified=false&limit=100");
  if (total > 100) throw new Error("More than 100 payments wait: the closing of a day before went wrong");
  // Deposits first: what is taken from one can't be approved before it
  const waiting = (data as Json[])
    .filter((p) => !isExpected(p) && p.recordedBy)
    .sort((a, b) => Number(a.paymentChannel === "deposit") - Number(b.paymentChannel === "deposit"));
  for (const payment of waiting) {
    const who = shop.approver("payments.approve_payment", payment.recordedBy.id as string);
    const refusal = shop.refuse.get(payment.batchId as string);
    shop.wait(0.4);
    await api.send(who, "PATCH", `/payments/${payment.id as string}/verify`, {
      verified: !refusal,
      ...(refusal && { notes: refusal.reason }),
    });
  }
  for (const [batch, { again }] of shop.refuse) {
    if (!waiting.some((p) => p.batchId === batch)) continue;
    shop.refuse.delete(batch);
    again();
  }
}

/** Refunds by transfer and deposits the shop keeps. Cash is approved with the drawer. */
async function decidePayouts(shop: Shop): Promise<void> {
  const { api, team } = shop;
  const { data } = await api.get(team.admin, "/deposits?state=waiting&limit=100");
  for (const deposit of data as Json[]) {
    for (const move of deposit.movements as Json[]) {
      if (move.state !== "pending" || !["refund", "fee_paid", "kept"].includes(move.type) || move.channel === "cash") continue;
      const who = shop.approver("payments.approve_payment", move.recorded_by.id as string);
      await api.post(who, `/deposits/${deposit.id as string}/payouts/${move.id as string}/decide`, { approved: true });
    }
  }
}

// ─── The cash drawer ──────────────────────────────────────────────────────────

const FLOAT = 5_000;
const NOTES = [1000, 500, 100, 50, 20, 10, 5, 2, 1, 0.5, 0.25] as const;

/** Notes and coins that make up an amount, or null when it has odd satang */
export function denominationsOf(amount: number): Record<string, number> | null {
  let left = Math.round(amount * 100);
  const pieces: Record<string, number> = {};
  for (const note of NOTES) {
    // Keep some change: never everything in the largest note
    const worth = note * 100;
    const most = Math.floor(left / worth);
    const count = note >= 100 && note < 1000 ? most : note === 1000 ? Math.max(0, most - 2) : most;
    if (count > 0) pieces[String(note)] = count;
    left -= count * worth;
  }
  return left === 0 ? pieces : null;
}

export async function startDrawer(shop: Shop): Promise<void> {
  const { api, team } = shop;
  const who = shop.who("cash_drawer.approve_cash", team.manager);
  const drawer = await api.get(who, `/cash-drawer?date=${shop.today}`);
  await api.post(who, "/cash-drawer/start", {
    counted: FLOAT,
    denominations: denominationsOf(FLOAT),
    notes: "เงินทอนเริ่มต้น",
    payments: (drawer.round.payments as Json[]).map((p) => ({ id: p.id, verified: p.verified, included: false })),
    approved_before: drawer.approved_before,
  });
}

interface Line {
  category: string;
  amount: number;
  description?: string;
  reference?: string;
  transfer_amount?: number;
}

async function record(shop: Shop, lines: Line[]): Promise<void> {
  if (lines.length === 0) return;
  await shop.api.post(shop.who("cash_drawer.edit", shop.team.clerk), "/cash-drawer/entries", { date: shop.today, lines });
}

/** What goes out of the drawer on a day like this one */
function expensesOf(shop: Shop, isLastOfMonth: boolean): Line[] {
  const { random, today } = shop;
  const lines: Line[] = [{ category: "food", amount: random.baht(120, 260), description: "ข้าวกลางวันพนักงาน" }];
  if (random.chance(0.35)) lines.push({ category: "fuel", amount: random.baht(100, 300, 50), description: "เติมน้ำมันรถส่งของ" });
  if (random.chance(0.2)) lines.push({ category: "transport", amount: random.baht(150, 600, 50), description: "ค่าขนส่งอะไหล่" });
  if (random.chance(0.3)) lines.push({ category: "registration", amount: random.baht(600, 1800, 50), description: "จดทะเบียนรถใหม่ที่ขนส่ง" });
  if (random.chance(0.12)) lines.push({ category: "stamp_duty", amount: random.baht(50, 200, 10) });
  if (random.chance(0.08)) lines.push({ category: "broker_fee", amount: random.baht(500, 1000, 100), description: "ค่าแนะนำลูกค้า" });
  if (today.endsWith("-05") || today.endsWith("-06")) {
    lines.push({ category: "other_expense", amount: random.baht(2100, 2900, 10), description: "ค่าน้ำ ค่าไฟ และอินเทอร์เน็ต" });
  }
  if (isLastOfMonth) lines.push({ category: "salary", amount: 11_000, description: "เงินเดือนช่าง" });
  return lines;
}

/** Other money that comes in */
function incomeOf(shop: Shop): Line[] {
  const { random } = shop;
  const lines: Line[] = [];
  if (random.chance(0.3)) lines.push({ category: "registration_insurance", amount: random.baht(650, 1500, 50), description: "ต่อภาษีและ พ.ร.บ. ลูกค้าเก่า" });
  if (random.chance(0.05)) lines.push({ category: "old_motorcycle_payment", amount: random.baht(1000, 3000, 500), description: "ผ่อนรถมือสอง" });
  if (random.chance(0.05)) lines.push({ category: "other_income", amount: random.baht(200, 700, 10), description: "ขายเศษเหล็กและแบตเตอรี่เก่า" });
  return lines;
}

const partsTotal = (shop: Shop): Line => {
  const busy = isSaturday(shop.today) ? 1.5 : 1;
  return {
    category: "parts_sales",
    amount: Math.round((shop.random.int(900, 5200) * busy) / 5) * 5,
    transfer_amount: Math.round((shop.random.int(400, 3800) * busy) / 5) * 5,
    reference: `POS${shop.today.replace(/-/g, "")}`,
  };
};

const drawerOf = (shop: Shop): Promise<Json> => shop.api.get(shop.team.admin, `/cash-drawer?date=${shop.today}`);

/** Too much cash in the shop goes to the bank; too little for the change is topped up. */
async function visitBank(shop: Shop, isOpen = true): Promise<void> {
  const { expected } = (await drawerOf(shop)).round.statement;
  if (isOpen && expected > 22_000) {
    const amount = Math.floor((expected - FLOAT) / 1000) * 1000;
    await record(shop, [{ category: "bank_deposit", amount, reference: `ใบนำฝาก ${shop.random.int(1000, 9999)}` }]);
  } else if (expected < 2_500) {
    await record(shop, [{ category: "cash_added", amount: 5_000, description: "เจ้าของร้านเติมเงินทอน" }]);
  }
}

/** The drawer is a little short or over some evenings, and someone knows why. */
const DIFFERENCES = [
  { amount: -20, why: "ทอนเงินเกินให้ลูกค้า 20 บาท" },
  { amount: 40, why: "ลูกค้าไม่รับเงินทอน 40 บาท" },
  { amount: -100, why: "เงินขาด 100 บาท กำลังตรวจใบเสร็จของวัน" },
  { amount: 10, why: "เหรียญเกิน 10 บาท" },
  { amount: -5, why: "ทอนเหรียญผิด 5 บาท" },
] as const;
let differences = 0;
let counts = 0;

async function submitCount(shop: Shop, difference: { amount: number; why: string } | null): Promise<Json> {
  const { round } = await drawerOf(shop);
  const { expected } = round.statement;
  const counted = round2(expected + (difference?.amount ?? 0));
  return shop.api.post(shop.who("cash_drawer.edit", shop.team.clerk), "/cash-drawer/counts", {
    date: shop.today,
    counted,
    denominations: denominationsOf(counted),
    expected,
    ...(difference && { notes: difference.why }),
    payments: (round.payments as Json[]).map((p) => ({ id: p.id, verified: p.verified, included: p.included })),
  });
}

async function approveCount(shop: Shop, id: string): Promise<void> {
  const { api, team } = shop;
  const count = await api.get(team.admin, `/cash-drawer/counts/${id}`);
  const entries = (count.entries as Json[]).filter((e) => e.status === "pending");
  // Money that the manager gave back to a customer is for the owner to approve
  const isManagers = entries.some((e) => e.recorded_by?.id === team.manager.id);
  const who = shop.approver("cash_drawer.approve_cash", isManagers ? team.manager.id : team.clerk.id);
  await api.post(who, `/cash-drawer/counts/${id}/decide`, {
    approved: true,
    expected: count.expected,
    entries: entries.map((e) => ({ id: e.id, updated_at: e.updated_at })),
  });
}

async function closeDrawer(shop: Shop, approveIt: boolean): Promise<void> {
  const { random, api, team } = shop;
  counts += 1;
  const isOff = random.chance(0.08) && counts > 4;
  const difference = isOff ? DIFFERENCES[differences++ % DIFFERENCES.length]! : null;

  if (counts === 15) {
    // Once the count itself is wrong: sent back, and counted again
    const wrong = await submitCount(shop, { amount: 1000, why: "เงินเกิน 1,000 บาท ไม่ทราบสาเหตุ" });
    shop.wait(10);
    await api.post(shop.approver("cash_drawer.approve_cash", team.clerk.id), `/cash-drawer/counts/${wrong.id as string}/decide`, {
      approved: false,
      reason: "นับแบงก์พันเกินไป 1 ใบ ช่วยนับใหม่อีกครั้ง",
    });
    shop.wait(10);
  }
  const count = await submitCount(shop, difference);
  if (!approveIt) return;
  shop.wait(12);
  await approveCount(shop, count.id as string);
}

// ─── Every day ────────────────────────────────────────────────────────────────

export function planDays(shop: Shop): void {
  const { span, random } = shop;
  const days = shop.openDays();
  const yesterday = days[days.length - 2]!;
  for (const [i, day] of days.entries()) {
    const isLastOfMonth = days[i + 1] !== undefined && days[i + 1]!.slice(0, 7) !== day.slice(0, 7);
    if (i === 0) shop.plan(day, 8 * 60 + 35, () => startDrawer(shop));
    shop.plan(day, 12 * 60 + random.int(0, 40), () => record(shop, expensesOf(shop, isLastOfMonth)));
    if (day === span.end) {
      // Still open: what came in early is approved, the rest waits, and nothing is counted yet
      shop.plan(day, 10 * 60 + 50, () => approvePayments(shop));
      continue;
    }
    shop.plan(day, 14 * 60, () => record(shop, incomeOf(shop)));
    shop.plan(day, 15 * 60 + 30, () => visitBank(shop));
    shop.plan(day, 17 * 60, async () => {
      await approvePayments(shop);
      await decidePayouts(shop);
    });
    shop.plan(day, 17 * 60 + 35, () => record(shop, [partsTotal(shop)]));
    // The bank is closed by now, but the owner can still bring change
    shop.plan(day, 17 * 60 + 40, () => visitBank(shop, false));
    // Yesterday's count is what the manager approves in front of the shop
    shop.plan(day, 17 * 60 + 45, () => closeDrawer(shop, day !== yesterday));
  }
}

/** A receipt with a mistake on it: made void, and written again */
export function planVoidedReceipt(shop: Shop, day = addDays(shop.span.start, 33)): void {
  shop.plan(day, 16 * 60 + 50, async () => {
    const receipt = shop.lastReceipt;
    // Nobody paid on a contract today: tomorrow then
    if (receipt?.day !== shop.today) return planVoidedReceipt(shop, addDays(shop.today, 1));
    const manager = shop.who("payments.approve_payment", shop.team.manager);
    await shop.api.post(manager, `/receipts/${receipt.id}/void`, { reason: "พิมพ์ชื่อลูกค้าผิด ออกใบใหม่ให้แล้ว" });
    shop.wait(3);
    await shop.api.post(shop.counter("payments.edit"), "/receipts", { batch_id: receipt.batch });
  });
}
