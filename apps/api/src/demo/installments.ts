import type { Json } from "./api.js";
import { addDays, daysBetween } from "./clock.js";
import type { Contract, Habit, Installment, Shop } from "./shop.js";

const round2 = (n: number) => Math.round(n * 100) / 100;
const owedOn = (i: Installment) => round2(i.amount - i.paid);
const openOf = (contract: Contract) => contract.installments.filter((i) => owedOn(i) > 0);

/** The schedule of a contract as the API has it */
export async function loadContract(shop: Shop, id: string, habit: Habit, extra: Partial<Contract> = {}): Promise<Contract> {
  const found = await shop.api.get(shop.team.admin, `/contracts/${id}`);
  const contract: Contract = {
    id,
    customerId: found.customerId,
    habit,
    installments: (found.installments as Json[])
      .map((i) => ({
        id: i.id as string,
        number: i.installmentNumber as number,
        due: (i.dueDate as string).slice(0, 10),
        amount: Number(i.amountDue),
        paid: Number(i.amountPaid),
      }))
      .sort((a, b) => a.number - b.number),
    ...extra,
  };
  shop.contracts.push(contract);
  return contract;
}

// ─── One customer at the counter ──────────────────────────────────────────────

const WRONG_SLIPS = [
  "ยอดในสลิปไม่ตรงกับยอดที่บันทึก",
  "สลิปนี้เคยใช้กับงวดก่อนแล้ว",
  "ยังไม่พบเงินเข้าบัญชีร้าน ให้ลูกค้าตรวจกับธนาคาร",
] as const;
let wrongSlips = 0;

/** Take money for a contract, with the late fee if there is one, and write the receipt. */
export async function collect(shop: Shop, contract: Contract, amount: number): Promise<void> {
  const { api, random } = shop;
  const who = shop.counter("payments.edit");
  const before = openOf(contract)[0];
  const byTransfer = random.chance(0.48);

  const fees = await api.get(who, `/late-fees/contracts/${contract.id}`);
  const owedFee = Number(fees.outstanding);
  const settlesAll = amount >= round2(openOf(contract).reduce((sum, i) => sum + owedOn(i), 0));
  // The owner lets one off now and then; some customers leave it for next time
  const decision = random.next();
  let fee = 0;
  if (owedFee > 0 && decision < 0.18 && before) {
    const line = (fees.lines as Json[]).find((l) => l.outstanding > 0);
    await api.post(shop.who("contracts.late_fee", shop.team.admin), `/late-fees/contracts/${contract.id}/waive`, {
      installment_id: line.installment_id,
      amount: line.outstanding,
      reason: random.pick(["ลูกค้าประจำ จ่ายตรงมาตลอด", "ลูกค้าแจ้งล่วงหน้าว่าจะจ่ายช้า"]),
    });
    fee = round2(owedFee - Number(line.outstanding));
  } else if (owedFee > 0 && (settlesAll || decision < 0.85)) {
    fee = owedFee;
  }

  shop.wait(2);
  const fields = {
    contract_id: contract.id,
    amount,
    late_fee_amount: fee > 0 ? fee : undefined,
    payment_date: shop.today,
    payment_channel: byTransfer ? "bank_transfer" : "cash",
  };
  const payment = byTransfer
    ? await api.sendForm(who, "/payments", fields, await shop.slipOf(round2(amount + fee)))
    : await api.sendForm(who, "/payments", fields);

  const paidNow: Array<{ installment: Installment; amount: number }> = [];
  let left = amount;
  for (const installment of openOf(contract)) {
    if (left <= 0) break;
    const part = Math.min(left, owedOn(installment));
    installment.paid = round2(installment.paid + part);
    left = round2(left - part);
    paidNow.push({ installment, amount: part });
  }

  // Three wrong slips in all; the customer comes back with the right one
  const wrong = byTransfer && wrongSlips < WRONG_SLIPS.length && random.chance(0.03);
  if (wrong && shop.today < addDays(shop.span.end, -3)) {
    shop.refuse.set(payment.batchId as string, {
      reason: WRONG_SLIPS[wrongSlips++]!,
      again: () => {
        for (const p of paidNow) p.installment.paid = round2(p.installment.paid - p.amount);
        shop.plan(addDays(shop.today, random.int(1, 2)), shop.hour(), () => collect(shop, contract, amount));
      },
    });
  }
  if (wrong || random.chance(0.9)) {
    shop.wait(1);
    const receipt = await api.post(who, "/receipts", { batch_id: payment.batchId });
    if (!wrong) shop.lastReceipt = { id: receipt.id as string, batch: payment.batchId as string, day: shop.today };
  }
}

// ─── When they come ───────────────────────────────────────────────────────────

/** Plan the next visit of a customer; each visit plans the one after it. */
export function planVisits(shop: Shop, contract: Contract): void {
  const { random } = shop;
  const [next, following] = openOf(contract);
  if (!next || (contract.stopsAt !== undefined && next.number >= contract.stopsAt)) return;

  if (contract.settlesOn && contract.settlesOn <= next.due) {
    const day = contract.settlesOn;
    shop.plan(day, shop.hour(), async () => {
      const all = openOf(contract).reduce((sum, i) => sum + owedOn(i), 0);
      await collect(shop, contract, round2(all));
    });
    return;
  }

  // Someone who skips a month brings both amounts the month after
  const skips = contract.habit === "skips" && following !== undefined && next.number % 4 === 0;
  const lateness = skips
    ? random.int(27, 33)
    : contract.habit === "late"
      ? random.int(9, 26)
      : contract.habit === "partial"
        ? random.int(0, 3)
        : random.int(-4, 2);
  let day = addDays(next.due, lateness);
  const now = shop.today || shop.span.start;
  // Behind already when the shop starts with the system: they come in during the first weeks
  if (day <= now) day = addDays(now, contract.habit === "good" ? random.int(1, 4) : random.int(5, 16));

  shop.plan(day, shop.hour(), async () => {
    const owed = owedOn(next);
    if (skips) {
      await collect(shop, contract, round2(owed + owedOn(following)));
    } else if (contract.habit === "partial" && owed === next.amount && random.chance(0.6)) {
      await collect(shop, contract, Math.round((owed * random.int(4, 7)) / 1000) * 100);
    } else {
      await collect(shop, contract, owed);
    }
    // Paid part of it: the rest comes a little later, not next month
    if (owedOn(next) > 0) {
      const rest = owedOn(next);
      shop.plan(addDays(shop.today, random.int(8, 17)), shop.hour(), async () => {
        await collect(shop, contract, rest);
        planVisits(shop, contract);
      });
      return;
    }
    planVisits(shop, contract);
  });
}

// ─── Reminders ────────────────────────────────────────────────────────────────

/** Twice a month the shop reminds who is late or soon due. Nothing leaves this process: see main.ts */
export function planReminders(shop: Shop): void {
  const days = shop.openDays();
  const isTurn = (day: string) => ["03", "18"].includes(day.slice(8));
  for (const day of days) {
    const yesterday = addDays(day, -1);
    if (day === shop.span.end || !(isTurn(day) || (isTurn(yesterday) && !shop.isOpen(yesterday)))) continue;
    shop.plan(day, 10 * 60 + 15, async () => {
      const who = shop.who("finance.send_reminder", shop.team.clerk);
      const { items } = await shop.api.get(who, "/finance/upcoming-due?days=5");
      const ids = (items as Json[])
        .filter((item) => item.customer?.isLineLinked)
        .slice(0, 12)
        .map((item) => item.installment_id as string);
      if (ids.length > 0) await shop.api.post(who, "/finance/reminders/bulk", { installment_ids: ids, channel: "line" });
    });
  }
}

/** Contracts so far behind that the shop calls them defaulted */
export function planDefaults(shop: Shop): void {
  shop.plan(addDays(shop.span.end, -11), 11 * 60, async () => {
    const worst = shop.contracts
      .filter((c) => c.habit === "stops")
      .map((c) => ({ c, due: openOf(c)[0]?.due }))
      .filter((x): x is { c: Contract; due: string } => x.due !== undefined && daysBetween(x.due, shop.today) > 75)
      .slice(0, 2);
    for (const { c } of worst) {
      await shop.api.send(shop.who("contracts.edit", shop.team.manager), "PATCH", `/contracts/${c.id}`, {
        status: "defaulted",
        notes: "ค้างเกิน 2 งวด ติดต่อแล้วไม่มาจ่าย รอนัดคืนรถ",
      });
    }
  });
}
