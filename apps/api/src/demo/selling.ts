import type { Json } from "./api.js";
import { SERVICES } from "./catalog.js";
import { addDays, isSaturday } from "./clock.js";
import { planHeldFee } from "./deposits.js";
import { loadContract, planVisits } from "./installments.js";
import { idCard } from "./images.js";
import { FINANCE_COMPANIES } from "./people.js";
import type { Habit, Shop, StockBike } from "./shop.js";

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface Buyer {
  id: string;
  name: string;
}

/** A new customer at the counter, with consent and now and then a photo of the ID card */
export async function newCustomer(shop: Shop, who = shop.counter("customers.edit")): Promise<Buyer> {
  const person = shop.people.next();
  const { data, id } = await shop.api
    .post(who, "/customers", { ...person, type: "personal", consent_accepted: true })
    .then((answer: Json) => ({ data: answer, id: answer.id as string }));
  if (shop.random.chance(0.25)) {
    await shop.api.sendForm(who, `/customers/${id}/documents`, {}, { field: "id_card_image", image: await idCard() });
  }
  if (shop.random.chance(0.55)) await shop.linkToLine([id]);
  return { id, name: data.name as string };
}

export type Kind = "cash" | "installment" | "finance_company";

export interface Deal {
  kind: Kind;
  /** Left out = someone new */
  buyer?: Buyer;
  bike?: StockBike;
  /** Deposits that pay part of it */
  deposits?: Array<{ id: string }>;
  depositTotal?: number;
  /** Comes back the next day to call it off */
  regrets?: boolean;
  habit?: Habit;
}

const finance = new Map<string, string>();

/** The finance companies the shop works with are customers too: they get the tax invoices. */
export async function addFinanceCompanies(shop: Shop): Promise<void> {
  for (const company of FINANCE_COMPANIES) {
    const saved = await shop.api.post(shop.team.admin, "/customers", {
      name: company.name,
      phone: shop.people.phone(),
      id_card_number: shop.people.taxId(),
      address: shop.people.address(),
      type: "finance",
      tax_branch: "สำนักงานใหญ่",
    });
    finance.set(company.name, saved.id as string);
  }
}

type Billing = "pay_separately" | "included_in_finance" | "free_gift";

/** What goes along with the bike: a helmet as a gift, registration, insurance, accessories */
async function pickAddons(shop: Shop, kind: Kind): Promise<Array<{ id: string; price: number; billing_option: Billing }>> {
  const { random } = shop;
  const list = (await shop.api.get(shop.team.admin, "/addons")) as Json[];
  const picked: Array<{ id: string; price: number; billing_option: Billing }> = [];
  const add = (name: string, billing_option: Billing) => {
    const item = list.find((a) => a.name === name && a.active && (a.type === "service" || a.stockQty > 0));
    if (item) picked.push({ id: item.id, price: Number(item.price), billing_option });
  };
  if (random.chance(0.75)) add("หมวกกันน็อกครึ่งใบ", "free_gift");
  if (random.chance(0.8)) add(SERVICES[1].name, "pay_separately");
  if (random.chance(0.8)) add(SERVICES[0].name, "pay_separately");
  if (random.chance(0.3)) add(SERVICES[2].name, kind === "cash" ? "pay_separately" : "included_in_finance");
  if (random.chance(0.16)) add("แร็คท้ายพร้อมกล่อง 35 ลิตร", "pay_separately");
  if (random.chance(0.12)) add("ยางปูพื้น", "free_gift");
  if (random.chance(0.1)) add("หมวกกันน็อกเต็มใบ", "pay_separately");
  return picked;
}

/** One motorcycle over the counter, with everything that follows from it */
export async function sell(shop: Shop, deal: Deal): Promise<void> {
  const { api, random } = shop;
  const bike = deal.bike ?? (shop.forSale().length > 0 ? random.weighted(shop.forSale(), (b) => b.model.popularity) : null);
  if (!bike) return; // The floor is empty: the customer comes back another time
  const who = shop.counter("sales.edit");
  const buyer = deal.buyer ?? (await newCustomer(shop, who));
  shop.wait(12);

  const { kind } = deal;
  const discount = random.chance(0.45) ? random.baht(200, 1000, 100) : 0;
  const net = bike.price - discount;
  const share = kind === "cash" ? 1 : kind === "installment" ? random.int(12, 32) / 100 : random.int(5, 20) / 100;
  const down = kind === "cash" ? net : Math.max(Math.round((net * share) / 500) * 500, deal.depositTotal ?? 0);
  const addons = await pickAddons(shop, kind);
  const transferFee = random.chance(kind === "installment" ? 0.12 : 0.35) ? random.pick([650, 800, 1000]) : undefined;
  const separately = addons.filter((a) => a.billing_option === "pay_separately").reduce((sum, a) => sum + a.price, 0);
  const now = round2(down - (deal.depositTotal ?? 0) + separately + (transferFee ?? 0));
  const byTransfer = now > 0 && random.chance(kind === "cash" ? 0.62 : 0.4);
  const company = random.pick(FINANCE_COMPANIES);
  const commission = random.baht(1500, 3500, 100);

  const sale = await api.post(
    who,
    "/sales",
    {
      invoice_customer_id: kind === "finance_company" ? finance.get(company.name) : buyer.id,
      buyer_customer_id: buyer.id,
      motorcycle_id: bike.id,
      total_price: bike.price,
      discount_amount: discount,
      ...(kind !== "cash" && { down_payment: down }),
      payment_method: kind,
      ...(kind === "finance_company" && {
        finance_company_name: company.name,
        finance_reference_number: `${company.letters}${random.int(100_000, 999_999)}`,
        commission_amount: commission,
      }),
      addons: addons.map(({ id, billing_option }) => ({ id, billing_option })),
      payment_channel: byTransfer ? "bank_transfer" : "cash",
      deposits: deal.deposits ?? [],
      ...(transferFee && { transfer_fee: transferFee }),
      issue_receipt: now > 0,
    },
    byTransfer ? await shop.slipOf(now) : undefined
  );
  const saleId = sale.id as string;
  shop.bikes = shop.bikes.filter((b) => b !== bike);

  if (deal.regrets) {
    // Before the money is approved, the customer changes their mind
    shop.plan(shop.today, 16 * 60 + 40, async () => {
      await api.send(shop.team.admin, "PATCH", `/sales/${saleId}`, {
        status: "cancelled",
        cancel_reason: "ลูกค้าเปลี่ยนใจขอยกเลิกในวันเดียวกัน คืนเงินครบแล้ว",
      });
      shop.bikes.push({ ...bike, reserved: false });
    });
    return;
  }
  if (transferFee) await planHeldFee(shop, saleId, transferFee);
  if (kind === "finance_company") planFinanceMoney(shop, saleId, Number(sale.financeAmount), commission);
  if (kind === "installment") {
    shop.wait(25);
    await makeContract(shop, saleId, buyer, deal.habit);
  }
}

// ─── Money from the finance company ───────────────────────────────────────────

function planFinanceMoney(shop: Shop, saleId: string, payout: number, commission: number): void {
  const { random } = shop;
  // The company keeps back 3 % tax on the commission
  const tax = round2(commission * 0.03);
  const receive = async (money: { payout?: number; commission?: number; withheld_tax?: number }) => {
    const total = round2((money.payout ?? 0) + (money.commission ?? 0));
    const who = shop.counter("sales.edit");
    await shop.api.post(who, `/sales/${saleId}/finance-money`, { received_on: shop.today, ...money }, await shop.slipOf(total));
  };
  const both = { commission: round2(commission - tax), withheld_tax: tax };
  const day = addDays(shop.today, random.int(3, 9));
  if (random.chance(0.6)) {
    shop.plan(day, shop.hour(10, 15), () => receive({ payout, ...both }));
    return;
  }
  shop.plan(day, shop.hour(10, 15), () => receive({ payout }));
  shop.plan(addDays(day, random.int(5, 14)), shop.hour(10, 15), () => receive(both));
}

// ─── Contract with the shop itself ────────────────────────────────────────────

let edited = 0;

async function makeContract(shop: Shop, saleId: string, buyer: Buyer, habit?: Habit): Promise<void> {
  const { random, api } = shop;
  const who = shop.counter("contracts.edit");
  const months = random.pick([12, 18, 24, 24, 30, 36]);
  const declining = random.chance(0.12);
  const saved = await api.post(who, "/contracts", {
    customer_id: buyer.id,
    sale_ids: [saleId],
    interest_method: declining ? "declining_balance" : "flat_monthly",
    interest_rate: declining ? 20 : months <= 24 ? 1 : 0.95,
    installment_rounding: declining ? 5 : 10,
    num_installments: months,
    start_date: shop.today,
    ...(random.chance(0.35) && { notes: `ผู้ค้ำประกัน: ${shop.people.next().name}` }),
  });
  const id = saved.id as string;

  // Two customers ask for another day of the month
  if (edited < 2 && months === 24 && !declining) {
    edited += 1;
    shop.wait(15);
    const manager = shop.who("contracts.edit_schedule", shop.team.manager);
    const first = addDays((saved.installments as Json[])[0].dueDate.slice(0, 10), random.int(3, 9));
    const { limits } = await api.get(manager, `/contracts/${id}/schedule/preview?num_installments=${months}&first_due_date=${first}`);
    await api.send(manager, "PUT", `/contracts/${id}/schedule`, {
      num_installments: months,
      first_due_date: first,
      monthly_amount: limits.standardMonthlyAmount,
      reason: "ลูกค้าขอเลื่อนวันครบกำหนดให้ตรงกับวันเงินเดือนออก",
    });
  }
  const contract = await loadContract(shop, id, habit ?? random.weighted(NEW_HABITS, (h) => h.weight).habit);
  planVisits(shop, contract);
}

const NEW_HABITS: Array<{ habit: Habit; weight: number }> = [
  { habit: "good", weight: 74 },
  { habit: "late", weight: 14 },
  { habit: "partial", weight: 8 },
  { habit: "stops", weight: 0 },
];

// ─── The months ───────────────────────────────────────────────────────────────

/** How many of each kind the shop sells in a full month */
const PER_MONTH: Record<Kind, number> = { installment: 10, finance_company: 7, cash: 5 };

export function planSales(shop: Shop): void {
  const { random, span } = shop;
  const kinds = Object.entries(PER_MONTH) as Array<[Kind, number]>;
  const months = new Map<string, string[]>();
  for (const day of shop.openDays(span.start, addDays(span.end, -1))) {
    months.set(day.slice(0, 7), [...(months.get(day.slice(0, 7)) ?? []), day]);
  }
  let regrets = false;
  for (const days of months.values()) {
    const part = days.length / 26;
    for (const [kind, count] of kinds) {
      for (let i = 0; i < Math.round(count * part); i++) {
        // More people come on Saturdays, and when wages have just been paid
        const day = random.weighted(days, (d) => (isSaturday(d) ? 2 : 1) * (Number(d.slice(8)) <= 5 || Number(d.slice(8)) >= 28 ? 1.4 : 1));
        const calledOff: boolean = kind === "cash" && !regrets && months.size > 1 && day > addDays(span.start, 25);
        regrets ||= calledOff;
        shop.plan(day, shop.hour(9.2, 16), () => sell(shop, { kind, regrets: calledOff }));
      }
    }
  }
  // Demo day: something of each kind has just come in
  shop.plan(span.end, 10 * 60, () => sell(shop, { kind: "cash" }));
  shop.plan(span.end, 12 * 60, () => sell(shop, { kind: "finance_company" }));
  shop.plan(span.end, 14 * 60, () => sell(shop, { kind: "installment", habit: "good" }));
}
