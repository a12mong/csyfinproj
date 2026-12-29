import type { Json } from "./api.js";
import { MODELS, PARTS, ACCESSORIES, colorCodeOf, costOf, type Bike, type Model, type PartLine } from "./catalog.js";
import { addDays } from "./clock.js";
import { paper } from "./images.js";
import { ACCESSORY_SUPPLIER, BIKE_SUPPLIER, PARTS_SUPPLIER } from "./people.js";
import type { Shop, StockBike } from "./shop.js";

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Running numbers of the suppliers' documents */
let documents = 0;
const documentNumber = (letters: string, day: string) =>
  `${letters}${String(Number(day.slice(0, 4)) + 543).slice(2)}${day.slice(5, 7)}-${String((documents += 7) + 100).padStart(4, "0")}`;

const taxIds = new Map<string, string>();
/** A supplier keeps its tax number. */
export function supplierOf(shop: Shop, name: string) {
  if (!taxIds.has(name)) taxIds.set(name, shop.people.taxId());
  return { supplier_name: name, supplier_tax_id: taxIds.get(name)!, supplier_branch: "สำนักงานใหญ่" };
}

/** Bikes to order: what sells, less what is still there */
export function pickModels(shop: Shop, count: number): Model[] {
  const have = new Map<Model, number>();
  for (const { model } of shop.bikes) have.set(model, (have.get(model) ?? 0) + 1);
  return Array.from({ length: count }, () => {
    const model = shop.random.weighted(MODELS, (m) => m.popularity / (1 + (have.get(m) ?? 0)) ** 1.5);
    have.set(model, (have.get(model) ?? 0) + 1);
    return model;
  }).sort((a, b) => MODELS.indexOf(a) - MODELS.indexOf(b));
}

const yearOf = (day: string) => Number(day.slice(0, 4));

// ─── Bikes: delivery note, a scan here and there, approval ────────────────────

interface Truck {
  bikes: Bike[];
  /** Whether the delivery note lists engine numbers; otherwise only the invoice does */
  hasEngines: boolean;
  /** Something the clerk noticed on one of the bikes */
  damage?: string;
}

/**
 * The clerk opens a note, photographs the delivery note and completes the list.
 * `scanned`: how many bikes are compared with the paper too, which nobody has to.
 * `missing`: how many of the last ones were not on the truck.
 */
export async function unload(shop: Shop, truck: Truck, scanned = truck.bikes.length, missing = 0): Promise<Json> {
  const { api } = shop;
  const who = shop.who("receiving.edit", shop.team.clerk);
  let note = await api.post(who, "/bike-receivings", {
    supplier_name: BIKE_SUPPLIER,
    received_date: shop.today,
    supplier_doc_number: documentNumber("DO", shop.today),
    expected_count: truck.bikes.length,
  });
  const path = `/bike-receivings/${note.id as string}`;
  shop.wait(2);
  await api.sendForm(who, `${path}/files`, {}, { field: "file", image: await paper() });
  shop.wait(4);
  for (const [i, bike] of truck.bikes.entries()) {
    note = await api.post(who, `${path}/bikes`, {
      chassis_number: bike.chassis,
      ...(truck.hasEngines && { engine_number: bike.engine }),
      model_version: bike.model.version,
      model_code: colorCodeOf(bike.model, bike.color),
      color: bike.color,
      year: bike.year,
      ...(i === 1 && truck.damage && { condition_note: truck.damage }),
    });
  }
  for (const [i, bike] of truck.bikes.slice(0, scanned).entries()) {
    shop.wait(1);
    const method = i % 5 === 4 ? "scanner" : "camera";
    note = (await api.post(who, `${path}/scan`, { code: bike.chassis, method })).note;
  }
  for (const row of missing > 0 ? (note.bikes as Json[]).slice(-missing) : []) {
    note = await api.send(who, "PUT", `${path}/bikes/${row.id as string}/missing`, { missing: true });
  }
  return note;
}

export async function submit(shop: Shop, note: Json, missing = 0): Promise<Json> {
  shop.wait(5);
  const who = shop.who("receiving.edit", shop.team.clerk);
  return shop.api.post(who, `/bike-receivings/${note.id as string}/submit`, missing > 0 ? { accept_missing: true } : {});
}

/** The owner prices bikes one by one: they can be sold from then on. */
async function setPrices(shop: Shop, bikes: StockBike[]): Promise<void> {
  if (bikes.length === 0) return;
  await shop.api.send(shop.team.admin, "PUT", "/motorcycles/prices", {
    prices: bikes.map((b) => ({ id: b.id, selling_price: b.price })),
  });
}

/** The manager lets the bikes into stock, and the owner sets their prices. The last `unpriced` still wait for one. */
export async function approve(shop: Shop, note: Json, truck: Truck, unpriced = 0): Promise<string[]> {
  const who = shop.who("receiving.approve", shop.team.manager);
  const approved = await shop.api.post(who, `/bike-receivings/${note.id as string}/approve`, {
    expected_updated_at: note.updated_at,
  });
  const arrived: StockBike[] = [];
  for (const row of approved.bikes as Json[]) {
    const bike = truck.bikes.find((b) => b.chassis === row.chassis_number);
    if (!bike || !row.motorcycle_id) continue;
    arrived.push({ ...bike, id: row.motorcycle_id as string, price: bike.model.price, ready: truck.hasEngines, reserved: false });
  }
  const priced = arrived.slice(0, arrived.length - unpriced);
  shop.wait(8);
  await setPrices(shop, priced);
  shop.bikes.push(...priced);
  return arrived.map((b) => b.id);
}

// ─── The purchase tax invoice for bikes ───────────────────────────────────────

export interface InvoiceLine {
  id: string;
  bike: Bike;
}

export async function invoice(
  shop: Shop,
  lines: InvoiceLine[],
  options: { draft?: boolean; discount?: number; withPhoto?: boolean; date?: string } = {}
): Promise<void> {
  const who = shop.who("receiving.purchase_invoice", shop.team.manager);
  const date = options.date ?? shop.today;
  const subtotal = round2(lines.reduce((sum, l) => sum + costOf(l.bike.model), 0) - (options.discount ?? 0));
  const vat = round2(subtotal * 0.07);
  const saved = await shop.api.post(who, "/purchase-invoices", {
    ...supplierOf(shop, BIKE_SUPPLIER),
    invoice_number: documentNumber("IV", date),
    invoice_date: date,
    due_date: addDays(date, 45),
    order_number: documentNumber("PO", addDays(date, -6)),
    vat_rate: 7,
    ...(!options.draft && { document_subtotal: subtotal, document_vat: vat, document_total: round2(subtotal + vat) }),
    ...(options.discount && { difference_reason: "ใบกำกับมีส่วนลดท้ายบิล" }),
    items: lines.map(({ id, bike }) => ({
      motorcycle_id: id,
      price: options.draft ? null : costOf(bike.model),
      engine_number: bike.engine,
      model_version: bike.model.version,
      model_code: colorCodeOf(bike.model, bike.color),
    })),
    confirm: !options.draft,
  });
  if (options.withPhoto) {
    await shop.api.sendForm(who, `/purchase-invoices/${saved.id as string}/files`, {}, { field: "file", image: await paper() });
  }
  if (!options.draft) for (const b of shop.bikes) if (lines.some((l) => l.id === b.id)) b.ready = true;
}

/** Bikes bought on a tax invoice that came with them: the older way, all in one note */
export async function receiveWithInvoice(shop: Shop, bikes: Bike[]): Promise<void> {
  const groups = new Map<string, Bike[]>();
  for (const bike of bikes) {
    const key = `${bike.model.version} ${bike.color}`;
    groups.set(key, [...(groups.get(key) ?? []), bike]);
  }
  const who = shop.who("receiving.edit", shop.team.manager);
  await shop.api.post(who, "/delivery-notes", {
    ...supplierOf(shop, BIKE_SUPPLIER),
    received_date: shop.today,
    document_type: "motorcycle",
    supplier_doc_number: documentNumber("IV", shop.today),
    document_date: shop.today,
    due_date: addDays(shop.today, 45),
    payment_terms: "45 วัน",
    vat_rate: 7,
    verify_now: true,
    items: [...groups.values()].map((group) => ({
      item_type: "motorcycle",
      description: group[0]!.model.name,
      quantity: group.length,
      unit_cost: costOf(group[0]!.model),
      model_version: group[0]!.model.version,
      model_code: colorCodeOf(group[0]!.model, group[0]!.color),
      color: group[0]!.color,
      year: group[0]!.year,
      chassis_numbers: group.map((b) => b.chassis),
      engine_numbers: group.map((b) => b.engine),
    })),
  });
  // The note answers with its lines; the ids of the bikes are on the stock page
  const arrived: StockBike[] = [];
  for (const bike of bikes) {
    const found = await shop.api.get(shop.team.admin, `/motorcycles?search=${bike.chassis}`);
    arrived.push({ ...bike, id: found.data[0].id, price: bike.model.price, ready: true, reserved: false });
  }
  await setPrices(shop, arrived);
  shop.bikes.push(...arrived);
}

// ─── Parts ────────────────────────────────────────────────────────────────────

export async function receiveParts(
  shop: Shop,
  supplier: typeof PARTS_SUPPLIER | typeof ACCESSORY_SUPPLIER,
  lines: Array<{ part: PartLine; quantity: number }>,
  outcome: "verified" | "cancelled" | "waiting" = "verified"
): Promise<void> {
  const clerk = shop.who("receiving.edit", shop.team.clerk);
  const note = await shop.api.post(clerk, "/delivery-notes", {
    ...supplierOf(shop, supplier),
    received_date: shop.today,
    document_type: "parts",
    supplier_doc_number: documentNumber(supplier === PARTS_SUPPLIER ? "RR" : "HM", shop.today),
    document_date: addDays(shop.today, -1),
    due_date: addDays(shop.today, 29),
    payment_terms: "30 วัน",
    vat_rate: 7,
    items: lines.map(({ part, quantity }) => ({
      item_type: part.type,
      description: part.name,
      part_number: part.number,
      quantity,
      list_price: part.list,
      discount_percent: supplier === PARTS_SUPPLIER ? 28 : 25,
      selling_price: part.price,
    })),
  });
  if (outcome === "waiting") return;
  shop.wait(35);
  const manager = shop.who("receiving.edit", shop.team.manager);
  await shop.api.send(manager, "PATCH", `/delivery-notes/${note.id as string}`, {
    status: outcome,
    ...(outcome === "cancelled" && { notes: "ผู้จำหน่ายส่งผิดรุ่น ส่งคืนทั้งใบ" }),
  });
}

const someOf = (shop: Shop, parts: readonly PartLine[], share: number) =>
  parts
    .filter(() => shop.random.chance(share))
    .map((part) => ({ part, quantity: Math.max(1, Math.round((part.usual * shop.random.int(3, 7)) / 10)) }));

// ─── Through the months ───────────────────────────────────────────────────────

/** Bikes on the floor the shop tries to keep */
const FULL_FLOOR = 30;

/** Trucks, their invoices, parts and corrections of the stock, for the whole period */
export function planReceiving(shop: Shop): void {
  const { random, span } = shop;
  /** Received, and waiting for the paper with the prices */
  let waiting: InvoiceLine[] = [];
  let trucks = 0;

  const truck = (count: number): Truck => {
    trucks += 1;
    const year = yearOf(shop.today) + (shop.today.slice(5, 7) >= "11" ? 1 : 0);
    return {
      bikes: pickModels(shop, count).map((model) => shop.factory.make(model, year)),
      hasEngines: trucks % 3 !== 0,
      ...(trucks % 4 === 1 && { damage: "บังลมหน้ามีรอยขีดข่วน แจ้งคนส่งแล้ว" }),
    };
  };

  const arrive = async () => {
    const load = truck(Math.min(12, Math.max(6, FULL_FLOOR - shop.bikes.length)));
    // Once, a bike on the paper was not on the truck
    const missing = trucks === 4 ? 1 : 0;
    // Some days there is time to scan all of them, some days for a few or none
    const scanned = [load.bikes.length - missing, 3, 0][trucks % 3]!;
    let note = await submit(shop, await unload(shop, load, scanned, missing), missing);
    const settle = async () => {
      const ids = await approve(shop, note, load);
      waiting.push(...ids.map((id) => ({ id, bike: shop.bikes.find((b) => b.id === id)! })));
      const isLast = shop.openDays(shop.today).length <= 4;
      // The supplier sends its invoice some days later, sometimes for two trucks at once
      if (trucks % 3 !== 1 || isLast) shop.plan(addDays(shop.today, random.int(1, 3)), shop.hour(10, 15), sendInvoice);
    };
    if (trucks !== 3) return shop.plan(shop.today, shop.hour(13, 15), settle);
    // Once, the manager sends it back first
    shop.wait(40);
    const manager = shop.who("receiving.approve", shop.team.manager);
    const path = `/bike-receivings/${note.id as string}`;
    await shop.api.post(manager, `${path}/return`, { reason: "สีของคันที่ 1 ไม่ตรงกับตัวรถ ช่วยตรวจอีกครั้ง" });
    shop.wait(20);
    note = await submit(shop, note);
    shop.plan(shop.today, shop.hour(15, 16), settle);
  };

  let invoices = 0;
  const sendInvoice = async () => {
    if (waiting.length === 0) return;
    invoices += 1;
    // Many to many: one invoice left some bikes for the next
    const lines = invoices === 2 ? waiting.slice(0, -2) : waiting;
    waiting = invoices === 2 ? waiting.slice(-2) : [];
    await invoice(shop, lines, {
      ...(invoices === 3 && { discount: 500 }),
      withPhoto: invoices <= 2,
      date: addDays(shop.today, -1),
    });
  };

  const lastTruck = addDays(span.end, -9);
  for (let day = addDays(span.start, 3); day <= lastTruck; day = addDays(day, random.int(7, 9))) {
    shop.plan(day, shop.hour(9, 11), arrive);
  }

  // Parts about every ten days, from one supplier or the other
  let parts = 0;
  for (let day = addDays(span.start, 5); day < span.end; day = addDays(day, random.int(8, 11))) {
    parts += 1;
    const isAccessories = parts % 3 === 0;
    const cancelled = parts === 4;
    shop.plan(day, shop.hour(9, 14), async () => {
      const lines = someOf(shop, isAccessories ? ACCESSORIES : PARTS, 0.55);
      if (lines.length === 0) lines.push({ part: (isAccessories ? ACCESSORIES : PARTS)[0]!, quantity: 6 });
      await receiveParts(
        shop,
        isAccessories ? ACCESSORY_SUPPLIER : PARTS_SUPPLIER,
        lines,
        cancelled ? "cancelled" : "verified"
      );
    });
  }

  // Now and then the shelf doesn't match the system
  for (let day = addDays(span.start, 12); day < span.end; day = addDays(day, random.int(13, 19))) {
    shop.plan(day, shop.hour(14, 16), async () => {
      const who = shop.who("inventory.edit", shop.team.manager);
      const stocked = ((await shop.api.get(who, "/addons?type=part,accessory")) as Json[]).filter((a) => a.stockQty > 3);
      const item = random.pick(stocked);
      await shop.api.send(who, "PATCH", `/addons/${item.id as string}`, { stock_delta: random.chance(0.75) ? -1 : 1 });
    });
  }
}

/** What waits for the manager when the shop sees the demo */
export function planOpenReceiving(shop: Shop): void {
  const { span } = shop;
  const days = shop.openDays();
  const before = days[days.length - 2]!;
  const year = yearOf(span.end) + (span.end.slice(5, 7) >= "11" ? 1 : 0);
  const load = (count: number): Truck => ({
    bikes: pickModels(shop, count).map((model) => shop.factory.make(model, year)),
    hasEngines: true,
  });

  // In stock already, its tax invoice begun but not confirmed
  shop.plan(days[days.length - 4]!, 10 * 60, async () => {
    const truck = load(4);
    const note = await submit(shop, await unload(shop, truck));
    // Two of them still wait for the owner's price
    const ids = await approve(shop, note, truck, 2);
    shop.plan(before, 11 * 60, () =>
      invoice(shop, ids.map((id, i) => ({ id, bike: truck.bikes[i]! })), { draft: true })
    );
  });
  // Came yesterday, two of them scanned, waits for the manager to let the bikes into stock
  shop.plan(before, 15 * 60, async () => {
    await submit(shop, await unload(shop, load(5), 2));
  });
  // On the floor right now: not sent to the manager yet
  shop.plan(span.end, 10 * 60, async () => {
    await unload(shop, load(4), 2);
  });
  shop.plan(span.end, 11 * 60, () =>
    receiveParts(shop, PARTS_SUPPLIER, someOf(shop, PARTS.slice(0, 6), 1), "waiting")
  );
}
