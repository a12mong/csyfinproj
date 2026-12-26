import type { Json } from "./api.js";
import { costOf } from "./catalog.js";
import { addDays, daysBetween } from "./clock.js";
import { DEALERS } from "./people.js";
import type { Shop } from "./shop.js";

const round2 = (n: number) => Math.round(n * 100) / 100;
const dealers: string[] = [];

export async function addDealers(shop: Shop): Promise<void> {
  for (const name of DEALERS) {
    const saved = await shop.api.post(shop.team.admin, "/customers", {
      name,
      phone: shop.people.phone(),
      id_card_number: shop.people.taxId(),
      address: shop.people.address(),
      type: "individual",
      tax_branch: "สำนักงานใหญ่",
    });
    dealers.push(saved.id as string);
  }
}

interface Plan {
  /** Days after the start of the period, or before its end when negative */
  day: number;
  dealer: number;
  bikes: number;
  creditDays: number;
  /** Share of the bill paid on the spot */
  now?: number;
  /** Share paid later, and after how many days */
  later?: Array<{ share: number; after: number }>;
  taxInvoice?: boolean;
  /** One motorcycle goes back the next day */
  returnsOne?: boolean;
}

/** Between them: paid, part paid, overdue, due soon, one motorcycle taken off */
const PLANS: Plan[] = [
  { day: 8, dealer: 0, bikes: 3, creditDays: 30, now: 0.3, later: [{ share: 0.7, after: 27 }], taxInvoice: true },
  { day: 22, dealer: 1, bikes: 2, creditDays: 30, later: [{ share: 1, after: 33 }], taxInvoice: true },
  { day: 25, dealer: 2, bikes: 3, creditDays: 30, now: 0.2, later: [{ share: 0.4, after: 24 }] },
  { day: 46, dealer: 0, bikes: 2, creditDays: 45, later: [{ share: 0.5, after: 20 }], taxInvoice: true },
  { day: -26, dealer: 1, bikes: 3, creditDays: 30, now: 0.25, returnsOne: true },
  { day: -9, dealer: 0, bikes: 2, creditDays: 60 },
];

/** The dealers' price: what the bike cost with VAT, and a little on top */
const priceFor = (cost: number, margin: number) => Math.round((cost * 1.07 + margin) / 100) * 100;

export function planWholesale(shop: Shop): void {
  const { random, span, api } = shop;
  for (const plan of PLANS) {
    const day = plan.day < 0 ? addDays(span.end, plan.day) : addDays(span.start, plan.day);
    if (daysBetween(day, span.end) < 1 || day < span.start) continue;
    shop.plan(day, shop.hour(10, 15), async () => {
      const bikes = random.shuffle(shop.forSale()).slice(0, plan.bikes);
      if (bikes.length === 0) return;
      const lines = bikes.map((bike) => ({ id: bike.id, price: priceFor(costOf(bike.model), random.baht(700, 1500, 100)) }));
      const total = lines.reduce((sum, l) => sum + l.price, 0);
      const now = Math.round((total * (plan.now ?? 0)) / 1000) * 1000;
      const seller = shop.who("sales.edit", shop.team.manager);
      const bill = await api.post(
        seller,
        "/wholesale-bills",
        {
          customer_id: dealers[plan.dealer],
          motorcycles: lines,
          credit_days: plan.creditDays,
          paid_now: now,
          payment_channel: "bank_transfer",
          issue_receipt: now > 0,
        },
        now > 0 ? await shop.slipOf(now) : undefined
      );
      shop.bikes = shop.bikes.filter((b) => !bikes.includes(b));
      const path = `/wholesale-bills/${bill.id as string}`;

      if (plan.returnsOne && bikes.length > 1) {
        shop.plan(addDays(shop.today, 1), shop.hour(10, 12), async () => {
          const back = bikes[bikes.length - 1]!;
          const line = (bill.bikes as Json[]).find((b) => b.motorcycle.id === back.id);
          await api.post(shop.team.admin, `${path}/cancel`, {
            sale_ids: [line.sale_id],
            reason: "ร้านปลายทางขอคืน 1 คัน เพราะสีไม่ตรงที่สั่ง",
          });
          shop.bikes.push(back);
        });
      }

      const later = plan.later ?? [];
      for (const [i, part] of later.entries()) {
        const isRest = i === later.length - 1 && round2((plan.now ?? 0) + later.reduce((sum, p) => sum + p.share, 0)) >= 1;
        shop.plan(addDays(shop.today, part.after), shop.hour(10, 15), async () => {
          const who = shop.counter("payments.edit");
          const { outstanding } = await api.get(who, path);
          const amount = isRest ? Number(outstanding) : Math.round((total * part.share) / 1000) * 1000;
          const payment = await api.sendForm(
            who,
            "/payments",
            { wholesale_bill_id: bill.id, amount, payment_date: shop.today, payment_channel: "bank_transfer" },
            await shop.slipOf(amount)
          );
          await api.post(who, "/receipts", { payment_ids: [payment.id] });
        });
      }
      if (plan.taxInvoice) {
        shop.plan(addDays(shop.today, 1), shop.hour(9, 11), async () => {
          await api.post(shop.who("payments.approve_payment", shop.team.manager), `${path}/tax-invoice`);
        });
      }
    });
  }
}
