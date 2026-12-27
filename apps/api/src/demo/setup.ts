import ExcelJS from "exceljs";
import {
  CONTRACT_COLUMNS,
  type ContractKey,
  PAYMENT_COLUMNS,
  type PaymentKey,
  SHEETS,
} from "../modules/contract-import/columns.js"; // not index.js: main.ts prepares the clock and closes the network before the API loads
import type { Json } from "./api.js";
import { ACCESSORIES, MODELS, PARTS, SERVICES } from "./catalog.js";
import { addDays, addMonths } from "./clock.js";
import { loadContract, planVisits } from "./installments.js";
import { ACCESSORY_SUPPLIER, PARTS_SUPPLIER } from "./people.js";
import { pickModels, receiveParts, receiveWithInvoice } from "./receiving.js";
import { addFinanceCompanies } from "./selling.js";
import type { Habit, Shop } from "./shop.js";
import { addDealers } from "./wholesale.js";

// What the shop does on the day before it starts: its running contracts come from
// the paper cards by Excel, and the bikes and parts on the floor are received.

/** 5/3/2568, as people write it on the card */
const thaiDate = (day: string) => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return `${d}/${m}/${y + 543}`;
};

interface Card {
  /** Months since the contract began, and installments paid so far */
  age: number;
  months: number;
  paid: number;
  habit: Habit;
  /** What nobody wrote on the paper */
  lacks?: "bike" | "phone" | "cashPrice";
  stopsAt?: number;
  /** Days after the start on which the customer pays all that is left */
  settlesAfter?: number;
}

/** The mix of contracts of a shop that has sold on installments for years */
function cardsOf(shop: Shop): Card[] {
  const { random } = shop;
  const good = Array.from({ length: 15 }, (): Card => {
    const months = random.pick([12, 18, 24, 24, 30, 36]);
    const age = random.int(1, months - 4);
    return { age, months, paid: age, habit: "good" };
  });
  return [
    ...good,
    // Two or three installments from the end: they close while the shop looks on
    { age: 22, months: 24, paid: 22, habit: "good" },
    { age: 16, months: 18, paid: 16, habit: "good" },
    { age: 11, months: 12, paid: 11, habit: "good" },
    // Pays the rest at once
    { age: 14, months: 24, paid: 14, habit: "settles", settlesAfter: 47 },
    // Late, or a little at a time
    { age: 8, months: 24, paid: 7, habit: "late" },
    { age: 15, months: 36, paid: 14, habit: "late" },
    { age: 5, months: 18, paid: 5, habit: "late" },
    { age: 10, months: 24, paid: 10, habit: "partial" },
    { age: 7, months: 30, paid: 7, habit: "partial" },
    { age: 9, months: 24, paid: 9, habit: "skips" },
    // Behind, and then nothing more
    { age: 13, months: 24, paid: 11, habit: "stops", stopsAt: 12 },
    { age: 6, months: 18, paid: 4, habit: "stops", stopsAt: 6 },
    { age: 19, months: 36, paid: 19, habit: "stops", stopsAt: 21 },
    { age: 3, months: 24, paid: 3, habit: "stops", stopsAt: 5 },
    // Cards with something missing
    { age: 20, months: 36, paid: 20, habit: "good", lacks: "bike" },
    { age: 12, months: 24, paid: 12, habit: "good", lacks: "phone" },
    { age: 26, months: 36, paid: 26, habit: "good", lacks: "cashPrice" },
  ];
}

function addSheet<K extends string>(
  book: ExcelJS.Workbook,
  name: string,
  columns: ReadonlyArray<{ key: K; header: string }>,
  rows: Array<Partial<Record<K, string | number>>>
): void {
  const sheet = book.addWorksheet(name);
  sheet.addRow(columns.map((c) => c.header));
  for (const row of rows) sheet.addRow(columns.map((c) => row[c.key] ?? null));
}

async function importCards(shop: Shop): Promise<void> {
  const { random, people, factory, span, api } = shop;
  const contracts: Array<Partial<Record<ContractKey, string | number>>> = [];
  const payments: Array<Partial<Record<PaymentKey, string | number>>> = [];
  const cards = new Map<string, Card>();

  for (const [i, card] of cardsOf(shop).entries()) {
    const accountNo = `ก${String(1_201 + i * 7)}`;
    cards.set(accountNo, card);
    const person = people.next();
    const model = random.weighted(MODELS, (m) => m.popularity);
    const signed = addDays(addMonths(span.setup, -card.age), -random.int(1, 25));
    const bike = factory.make(model, Number(signed.slice(0, 4)));
    const down = Math.round((model.price * random.int(10, 30)) / 100 / 500) * 500;
    const principal = model.price - down;
    const rate = card.months <= 24 ? 1 : 0.95;
    const amount = Math.ceil((principal * (1 + (rate / 100) * card.months)) / card.months / 10) * 10;
    const due = (n: number) => addMonths(signed, n);
    // Installments whose day has come since the card was begun
    const paid = Math.min(card.paid, card.months);

    contracts.push({
      accountNo,
      contractDate: thaiDate(signed),
      customerName: person.name,
      idCard: person.id_card_number,
      ...(card.lacks !== "phone" && { phone: person.phone }),
      address: person.address,
      ...(random.chance(0.5) && { reference1: `${people.next().name} (ญาติ)` }),
      model: model.name,
      color: bike.color,
      year: bike.year + 543,
      ...(card.lacks !== "bike" && { chassis: bike.chassis, engine: bike.engine }),
      hpPrice: down + amount * card.months,
      down,
      numInstallments: card.months,
      installmentAmount: amount,
      firstDue: thaiDate(due(1)),
      ...(card.lacks !== "cashPrice" && { cashPrice: model.price, ratePerMonth: rate }),
      paidThrough: paid,
      remaining: amount * (card.months - paid),
    });
    // The last visits are written out; for the older ones the card only says they were paid
    for (let n = Math.max(1, paid - 2); n <= paid; n++) {
      const day = addDays(due(n), random.int(-3, 1));
      payments.push({
        accountNo,
        installment: n,
        paidDate: thaiDate(day > span.setup ? span.setup : day),
        amount,
        receipt: `${accountNo.slice(1)}/${n}`,
        channel: random.chance(0.4) ? "โอน" : "เงินสด",
      });
    }
  }

  const book = new ExcelJS.Workbook();
  addSheet(book, SHEETS.contracts, CONTRACT_COLUMNS, contracts);
  addSheet(book, SHEETS.payments, PAYMENT_COLUMNS, payments);
  const file = { field: "file", image: Buffer.from(await book.xlsx.writeBuffer()) };

  const who = shop.who("contracts.import", shop.team.admin);
  const preview = await api.sendForm(who, "/contract-imports/preview", {}, file);
  if (preview.ready_count !== cards.size) {
    const wrong = (preview.contracts as Json[]).filter((c) => c.status !== "ready");
    throw new Error(`The import refuses ${wrong.length} cards: ${JSON.stringify(wrong[0]?.issues)}`);
  }
  shop.wait(6);
  const { results } = await api.sendForm(who, "/contract-imports", { file_hash: preview.file_hash }, file);
  for (const result of results as Json[]) {
    if (result.status !== "imported") throw new Error(`Row ${result.row as number} was not imported: ${result.message as string}`);
  }

  // Late fees count from the first day in the system, not for what was late before it
  await api.post(who, "/late-fees/apply-default", { from: span.start });
  for (const result of results as Json[]) {
    const card = cards.get(result.account_no as string)!;
    const contract = await loadContract(shop, result.contract_id as string, card.habit, {
      ...(card.stopsAt && { stopsAt: card.stopsAt }),
      ...(card.settlesAfter && { settlesOn: shop.openDay(addDays(span.start, card.settlesAfter)) }),
    });
    planVisits(shop, contract);
    if (random.chance(0.6)) await shop.linkToLine([contract.customerId]);
  }
}

/** Reports that are printed together, when the shop has no sets yet */
async function addReportSets(shop: Shop): Promise<void> {
  const who = shop.who("finance.edit", shop.team.admin);
  const { sets } = await shop.api.get(who, "/reports");
  if (sets.length > 0) return;
  await shop.api.post(who, "/reports/sets", { name: "ชุดปิดยอดประจำวัน", period: "day", reports: ["daily_cash_flow", "customer_deposits"] });
  await shop.api.post(who, "/reports/sets", {
    name: "ชุดส่งสำนักงานบัญชี สิ้นเดือน",
    period: "month",
    reports: ["sales_vat", "purchase_vat", "stock_on_hand"],
  });
}

export function planSetup(shop: Shop): void {
  const { api, team, span, random } = shop;
  shop.plan(span.setup, 9 * 60, async () => {
    const { terms } = await api.get(team.admin, "/late-fees/default");
    if (!terms) {
      await api.send(team.admin, "PUT", "/late-fees/default", {
        terms: { type: "percent", value: 5, period: "year", grace_days: 7, cap_rate: 5, round_down: true },
      });
    }
    await addReportSets(shop);
    await addFinanceCompanies(shop);
    await addDealers(shop);
    for (const { version, name } of MODELS) {
      await api.post(team.admin, "/bike-cards", { model_version: version, brand: "Yamaha", model: name });
    }
    for (const { name, price } of SERVICES) await api.post(team.admin, "/addons", { name, price, type: "service" });
  });
  shop.plan(span.setup, 10 * 60, () => importCards(shop));
  shop.plan(span.setup, 13 * 60, () =>
    receiveWithInvoice(shop, pickModels(shop, 26).map((model) => shop.factory.make(model, Number(span.setup.slice(0, 4)))))
  );
  const all = (parts: typeof PARTS) => parts.map((part) => ({ part, quantity: Math.round(part.usual * (1 + random.next())) }));
  shop.plan(span.setup, 15 * 60, () => receiveParts(shop, PARTS_SUPPLIER, all(PARTS)));
  shop.plan(span.setup, 16 * 60, () => receiveParts(shop, ACCESSORY_SUPPLIER, all(ACCESSORIES)));
}
