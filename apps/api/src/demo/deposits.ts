import type { Json } from "./api.js";
import { addDays } from "./clock.js";
import { newCustomer, sell, type Buyer, type Kind } from "./selling.js";
import type { Shop, StockBike } from "./shop.js";

/** Money left with a sale for the registration book. The shop pays the office some weeks later. */
export async function planHeldFee(shop: Shop, saleId: string, amount: number): Promise<void> {
  const { random, api } = shop;
  const sale = await api.get(shop.team.admin, `/sales/${saleId}`);
  const deposit = (sale.payments as Json[]).find((p) => p.purpose === "transfer_fee")?.deposit;
  if (!deposit) throw new Error("The sale has no deposit for its registration book");

  shop.plan(addDays(shop.today, random.int(8, 24)), shop.hour(10, 14), async () => {
    const who = shop.counter("sales.edit");
    // The office sometimes takes a little less than what was left
    const fee = random.chance(0.3) ? amount - 100 : amount;
    const path = `/deposits/${deposit.id as string}/payouts`;
    await api.post(who, path, { kind: "fee_paid", amount: fee, channel: "cash", notes: "จ่ายค่าโอนเล่มที่ขนส่ง" });
    if (fee === amount) return;
    shop.plan(addDays(shop.today, random.int(1, 5)), shop.hour(), async () => {
      await api.post(shop.counter("sales.edit"), path, {
        kind: "refund",
        amount: amount - fee,
        channel: "cash",
        notes: "คืนส่วนที่เหลือให้ลูกค้า",
      });
    });
  });
}

interface Booking {
  id: string;
  buyer: Buyer;
  bike: StockBike | null;
  amount: number;
}

/** A customer reserves a motorcycle, or a model that is not on the floor. */
async function book(shop: Shop, wants: "bike" | "model"): Promise<Booking | null> {
  const { random, api } = shop;
  const bike = wants === "bike" && shop.forSale().length > 0 ? random.weighted(shop.forSale(), (b) => b.model.popularity) : null;
  if (wants === "bike" && !bike) return null;
  const who = shop.counter("sales.edit");
  const buyer = await newCustomer(shop, who);
  const amount = random.pick([1000, 2000, 2000, 3000, 5000]);
  const byTransfer = random.chance(0.5);
  const deposit = await api.post(
    who,
    "/deposits",
    {
      kind: "booking",
      customer_id: buyer.id,
      amount,
      payment_channel: byTransfer ? "bank_transfer" : "cash",
      ...(bike ? { motorcycle_id: bike.id } : { wanted: "NMAX 155 สีดำ" }),
    },
    byTransfer ? await shop.slipOf(amount) : undefined
  );
  if (bike) bike.reserved = true;
  await receiptFor(shop, deposit);
  return { id: deposit.id as string, buyer, bike, amount };
}

async function receiptFor(shop: Shop, deposit: Json): Promise<void> {
  const received = (deposit.movements as Json[]).filter((m) => m.type === "received").map((m) => m.id as string);
  await shop.api.post(shop.counter("payments.edit"), "/receipts", { payment_ids: received });
}

/** The customer comes for the motorcycle: the deposit is part of the price. */
async function pickUp(shop: Shop, booking: Booking, kind: Kind): Promise<void> {
  let { bike } = booking;
  if (!bike) {
    // The model has arrived in the meantime: hold one, then sell it
    bike = shop.forSale().find((b) => b.model.name === "NMAX 155") ?? shop.forSale()[0] ?? null;
    if (!bike) return;
    await shop.api.send(shop.counter("sales.edit"), "PATCH", `/deposits/${booking.id}`, { motorcycle_id: bike.id });
    bike.reserved = true;
    shop.wait(20);
  }
  await sell(shop, { kind, buyer: booking.buyer, bike, deposits: [{ id: booking.id }], depositTotal: booking.amount });
}

export function planDeposits(shop: Shop): void {
  const { random, span, api } = shop;
  const giveBack = async (booking: Booking, channel: "cash" | "bank_transfer") => {
    await api.post(
      shop.counter("sales.edit"),
      `/deposits/${booking.id}/payouts`,
      { kind: "refund", amount: booking.amount, channel, notes: "ลูกค้ากู้ไม่ผ่าน ขอคืนมัดจำ" },
      channel === "bank_transfer" ? await shop.slipOf(booking.amount) : undefined
    );
    if (booking.bike) booking.bike.reserved = false;
  };

  const endings: Array<(booking: Booking) => Promise<void>> = [
    (b) => pickUp(shop, b, "cash"),
    (b) => pickUp(shop, b, "installment"),
    (b) => giveBack(b, "cash"),
    (b) => pickUp(shop, b, "finance_company"),
    (b) => pickUp(shop, b, "installment"),
    async (b) => {
      await api.post(shop.who("sales.edit", shop.team.manager), `/deposits/${b.id}/payouts`, {
        kind: "kept",
        amount: b.amount,
        notes: "ลูกค้าไม่มารับรถตามนัดเกิน 30 วัน ตามเงื่อนไขใบจอง",
      });
      if (b.bike) b.bike.reserved = false;
    },
    (b) => pickUp(shop, b, "cash"),
    (b) => giveBack(b, "bank_transfer"),
  ];

  let i = 0;
  for (let day = addDays(span.start, 6); day < addDays(span.end, -12); day = addDays(day, random.int(5, 8))) {
    const ending = endings[i % endings.length]!;
    const isKept = i % endings.length === 5;
    // Every fourth customer wants a model that still has to come
    const wants = i % 4 === 3 ? "model" : "bike";
    i += 1;
    shop.plan(day, shop.hour(), async () => {
      const booking = await book(shop, wants);
      if (!booking) return;
      const days = isKept ? 31 : wants === "model" ? random.int(9, 14) : random.int(3, 9);
      shop.plan(addDays(shop.today, days), shop.hour(), () => ending(booking));
    });
  }

  // On demo day: a motorcycle held, a model waited for, and one just brought in
  shop.plan(addDays(span.end, -5), shop.hour(), async () => void (await book(shop, "bike")));
  shop.plan(addDays(span.end, -3), shop.hour(), async () => void (await book(shop, "model")));
  shop.plan(span.end, 13 * 60, async () => void (await book(shop, "bike")));
  // And one refund by transfer that waits for the manager
  shop.plan(addDays(span.end, -8), shop.hour(), async () => {
    const booking = await book(shop, "bike");
    if (booking) shop.plan(span.end, 11 * 60 + 30, () => giveBack(booking, "bank_transfer"));
  });
}
