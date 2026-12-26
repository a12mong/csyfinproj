import { describe, it, expect } from "vitest";
import type { Prisma } from "@prisma/client";
import { factories } from "../factories";
import { testPrisma } from "../setup";
import { generateToken, makeRequest, parallel } from "../helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

const decimal = (n: number) => n as unknown as Prisma.Decimal;

async function callerFor(user: { id: string; email: string; role: "admin" | "staff" | "viewer" }) {
  const token = generateToken({ email: user.email, role: user.role }, user.id);
  return async (method: string, path: string, body?: unknown) => {
    const res = await makeRequest(method, `/api/v1${path}`, token, body);
    return { status: res.status, body: (await res.json()) as any };
  };
}
const asAdmin = async () => callerFor(await factories.createAdmin());
async function withRights(...permissions: string[]) {
  const role = await factories.createRole(permissions);
  return callerFor(await factories.createUser({ roleId: role.id }));
}

const addon = async (id: string) => {
  const a = await testPrisma.addon.findUniqueOrThrow({ where: { id } });
  return { stock: a.stockQty, cost: Number(a.costPrice), vat: a.costVat === null ? null : Number(a.costVat) };
};

const bike = (n: number | string, extra: object = {}) => ({
  model: "TEST155",
  year: 2026,
  chassis_number: `TESTFRAME${n}`,
  engine_number: `TESTENGINE${n}`,
  color: "Blue",
  cost_price: 33500,
  selling_price: 60000,
  ...extra,
});

const part = (extra: object = {}) => ({
  item_type: "part",
  part_number: "TST-1",
  description: "Bolt",
  quantity: 1,
  list_price: 100,
  ...extra,
});
const note = (items: object[], extra: object = {}) => ({
  supplier_name: "Test Supplier",
  received_date: "2026-07-11",
  document_type: "parts",
  items,
  ...extra,
});
const bikeItem = (extra: object = {}) => ({
  item_type: "motorcycle",
  description: "TEST155",
  quantity: 1,
  unit_cost: 50000,
  selling_price: 60000,
  chassis_numbers: ["TESTFRAME1"],
  engine_numbers: ["TESTENGINE1"],
  ...extra,
});

describe("Parts, accessories and services", () => {
  it("saves a service without a code, and an edit leaves its cost alone", async () => {
    const call = await asAdmin();
    const service = { name: "Registration", price: 250, type: "service", sku: null, description: null };
    expect((await call("POST", "/addons", service)).status).toBe(201);

    const old = await factories.createAddon({ type: "service", costPrice: decimal(400) });
    expect((await call("PATCH", `/addons/${old.id}`, { ...service, price: 300 })).status).toBe(200);
    expect((await addon(old.id)).cost).toBe(400);
  });

  it("clears a code or description with null and cleans codes", async () => {
    const call = await asAdmin();
    const made = await call("POST", "/addons", { name: "Filter", type: "part", price: 10, sku: " stk fil 9 " });
    expect(made.body.data.sku).toBe("STKFIL9");
    const same = await call("POST", "/addons", { name: "Filter", type: "part", price: 10, sku: "STKFIL9" });
    expect(same).toMatchObject({ status: 409, body: { error: "ข้อมูลซ้ำ: รหัสสินค้า" } });
    const cleared = await call("PATCH", `/addons/${made.body.data.id}`, { sku: null, description: null });
    expect(cleared.body.data).toMatchObject({ sku: null, description: null });
  });

  it("applies every +/- to the stock of that moment and never goes below zero", async () => {
    const call = await asAdmin();
    const { id } = await factories.createAddon({ type: "part", stockQty: 3 });
    const results = await parallel(5, () => call("PATCH", `/addons/${id}`, { stock_delta: -1 }));
    expect(results.map((r) => r.status).sort()).toEqual([200, 200, 200, 409, 409]);
    expect(results.find((r) => r.status === 409)!.body.error).toMatch(/^สต็อกไม่พอ \(คงเหลือ \d\)$/);
    expect((await addon(id)).stock).toBe(0);

    await parallel(5, () => call("PATCH", `/addons/${id}`, { stock_delta: 1 }));
    expect((await addon(id)).stock).toBe(5);
  });

  it("takes a counted figure only while stock is what the user saw", async () => {
    const call = await asAdmin();
    const { id } = await factories.createAddon({ type: "part", stockQty: 10 });
    const patch = (body: object) => call("PATCH", `/addons/${id}`, body);
    expect((await patch({ stock_qty: 12, expected_stock_qty: 10 })).body.data.stockQty).toBe(12);
    const stale = await patch({ stock_qty: 11, expected_stock_qty: 10 });
    expect(stale).toMatchObject({ status: 409, body: { error: "สต็อกเปลี่ยนเป็น 12 แล้ว กรุณาตรวจอีกครั้ง" } });
    expect((await patch({ stock_qty: 11 })).status).toBe(400);
    expect((await patch({ stock_qty: 11, expected_stock_qty: 12, stock_delta: 1 })).status).toBe(400);
    expect((await patch({ stock_qty: -5, expected_stock_qty: 12 })).status).toBe(400);
    expect((await addon(id)).stock).toBe(12);
  });

  it("changes only the fields it is sent", async () => {
    const call = await asAdmin();
    const { id } = await factories.createAddon({ type: "part", price: decimal(200) });
    await call("PATCH", `/addons/${id}`, { price: 260 });
    expect((await call("PATCH", `/addons/${id}`, { description: "Left side" })).status).toBe(200);
    const part = await testPrisma.addon.findUniqueOrThrow({ where: { id } });
    expect([Number(part.price), part.description]).toEqual([260, "Left side"]);

    const made = (await call("POST", "/motorcycles", bike(1))).body.data;
    await call("PATCH", `/motorcycles/${made.id}`, { selling_price: 64900 });
    expect((await call("PATCH", `/motorcycles/${made.id}`, { color: "Red" })).status).toBe(200);
    const moto = await testPrisma.motorcycle.findUniqueOrThrow({ where: { id: made.id } });
    expect([Number(moto.sellingPrice), moto.color, moto.model]).toEqual([64900, "Red", "TEST155"]);
  });

  it("refuses VAT above the cost", async () => {
    const call = await asAdmin();
    const item = { name: "Bolt", type: "part", price: 60 };
    expect((await call("POST", "/addons", { ...item, cost_price: 10, cost_vat: 11 })).status).toBe(400);
    const { id } = (await call("POST", "/addons", { ...item, cost_price: 0 })).body.data;
    expect((await call("PATCH", `/addons/${id}`, { cost_vat: 1 })).status).toBe(400);
  });
});

describe("Costs of users who may not see them", () => {
  it("lets only those with the right change a cost they see", async () => {
    const item = await factories.createAddon({ type: "part", costPrice: decimal(80) });
    const seeing = ["inventory.view", "inventory.edit", "inventory.view_cost_price"];
    const reader = await withRights(...seeing);
    expect((await reader("PATCH", `/addons/${item.id}`, { price: 120, cost_price: 5 })).status).toBe(200);
    expect(await addon(item.id)).toMatchObject({ cost: 80 });
    const editor = await withRights(...seeing, "inventory.edit_cost_price");
    await editor("PATCH", `/addons/${item.id}`, { cost_price: 5 });
    expect(await addon(item.id)).toMatchObject({ cost: 5 });
  });

  it("ignores a cost they send for a part or a motorcycle", async () => {
    const staff = await withRights("inventory.view", "inventory.edit", "inventory.view_selling_price");
    const item = await factories.createAddon({ type: "part", costPrice: decimal(80), costVat: decimal(5.6) });
    const res = await staff("PATCH", `/addons/${item.id}`, { price: 120, cost_price: 0, cost_vat: null });
    expect(res.status).toBe(200);
    expect(JSON.stringify(res.body)).not.toMatch(/cost/i);
    expect(await addon(item.id)).toMatchObject({ cost: 80, vat: 5.6 });

    const moto = await factories.createMotorcycle();
    await staff("PATCH", `/motorcycles/${moto.id}`, { color: "Red", cost_price: 1, cost_vat: 5000 });
    const stored = await testPrisma.motorcycle.findUniqueOrThrow({ where: { id: moto.id } });
    expect([stored.color, Number(stored.costPrice), stored.costVat]).toEqual(["Red", 20000, null]);
  });

  it("lets them add a motorcycle, with its cost still to be filled in", async () => {
    const staff = await withRights("inventory.view", "inventory.edit");
    const { cost_price: _, ...withoutCost } = bike(1);
    expect((await staff("POST", "/motorcycles", withoutCost)).status).toBe(201);
    expect(Number((await testPrisma.motorcycle.findFirstOrThrow()).costPrice)).toBe(0);
    // Whoever sees costs has to give one
    expect((await (await asAdmin())("POST", "/motorcycles", { ...bike(2), cost_price: undefined })).status).toBe(400);
  });

  it("leaves prices out of goods notes for those who only look", async () => {
    const admin = await asAdmin();
    const { id } = (await admin("POST", "/delivery-notes", note([part()], { verify_now: true }))).body.data;
    const prices = /"(unit_cost|list_price|discount_percent|amount|vat_amount|subtotal|grand_total|document_total|last_\w+)":/;
    const paths = ["/delivery-notes", `/delivery-notes/${id}`, "/delivery-notes/lookup?part_numbers=TST-1"];

    const viewer = await withRights("receiving.view");
    for (const path of paths) {
      const res = await viewer("GET", path);
      expect(res.status).toBe(200);
      expect(JSON.stringify(res.body).replace('"last_price_includes_vat":', "")).not.toMatch(prices);
    }
    expect((await viewer("GET", "/delivery-notes")).body.total).toBe(1);

    // Who types documents in, or may see costs, still sees them
    for (const caller of [
      await withRights("receiving.view", "receiving.edit"),
      await withRights("receiving.view", "inventory.view_cost_price"),
    ]) {
      expect((await caller("GET", `/delivery-notes/${id}`)).body.data).toMatchObject({ subtotal: 100, vat_amount: 7 });
    }
  });
});

describe("Motorcycles", () => {
  it("cleans frame and engine numbers and refuses a second bike with them in Thai", async () => {
    const call = await asAdmin();
    const made = await call("POST", "/motorcycles", bike(1, { chassis_number: "test frame1", engine_number: "testengine 1" }));
    expect(made.body.data).toMatchObject({ chassisNumber: "TESTFRAME1", engineNumber: "TESTENGINE1" });
    expect(await call("POST", "/motorcycles", bike(1, { engine_number: "OTHER" }))).toMatchObject({
      status: 409,
      body: { error: "ข้อมูลซ้ำ: เลขตัวถัง" },
    });
    expect((await call("POST", "/motorcycles", bike(1, { chassis_number: "OTHER" }))).body.error).toBe(
      "ข้อมูลซ้ำ: เลขเครื่องยนต์"
    );
    const huge = await call("POST", "/motorcycles", bike(2, { selling_price: 1e15 }));
    expect(huge.status).toBe(400);
    expect(huge.body.error).not.toMatch(/prisma/i);
  });

  it("shows every bike once over sorted pages", async () => {
    const call = await asAdmin();
    for (let i = 0; i < 12; i++) await factories.createMotorcycle({ model: "SAME" });
    for (const sort of ["model", "sellingPrice"]) {
      const pages = await parallel(3, (i) => call("GET", `/motorcycles?limit=4&page=${i + 1}&sort_by=${sort}&sort_order=asc`));
      expect(new Set(pages.flatMap((p) => p.body.data.map((m: any) => m.id))).size).toBe(12);
    }
  });

  it("finds bikes by colour and by brand with model", async () => {
    const call = await asAdmin();
    await factories.createMotorcycle({ model: "NMAX", color: "แดง" });
    await factories.createMotorcycle({ model: "NMAX", color: "ดำ" });
    const found = async (q: string) => (await call("GET", `/motorcycles?search=${encodeURIComponent(q)}`)).body.total;
    expect(await found("แดง")).toBe(1);
    expect(await found("Yamaha NMAX")).toBe(2);
    expect(await found("Yamaha NMAX ดำ")).toBe(1);
    expect(await found("Yamaha FINO")).toBe(0);
  });

  it("corrects cost and VAT, but not to VAT above the cost", async () => {
    const call = await asAdmin();
    const { id } = await factories.createMotorcycle({ status: "sold", costPrice: decimal(33500) });
    const patch = (body: object) => call("PATCH", `/motorcycles/${id}`, body);
    expect((await patch({ cost_vat: 20000 })).body.data.cost_vat).toBe(20000);
    expect((await patch({ cost_vat: 40000 })).body.error).toBe("ยอด VAT มากกว่าราคาทุน");
    expect((await patch({ cost_price: 33500, cost_vat: 40000 })).status).toBe(400);
    expect((await patch({ cost_price: 50000, cost_vat: 3500 })).body.data).toMatchObject({ cost_price: 50000, cost_vat: 3500 });
  });

  it("lets only an admin correct the numbers, and only before a sale", async () => {
    const admin = await factories.createAdmin();
    const call = await callerFor(admin);
    const customer = await factories.createCustomer();
    const { id } = await factories.createMotorcycle();
    const patch = (body: object) => call("PATCH", `/motorcycles/${id}`, body);

    const staff = await withRights("inventory.view", "inventory.edit");
    expect((await staff("PATCH", `/motorcycles/${id}`, { chassis_number: "FIXED1" })).status).toBe(403);
    expect((await patch({ chassis_number: "fixed 1" })).body.data.chassisNumber).toBe("FIXED1");

    const sale = await factories.createSale(customer.id, id, admin.id);
    expect((await patch({ engine_number: "FIXED2" })).body.error).toBe(
      "รถคันนี้มีรายการขายแล้ว แก้เลขตัวถัง/เครื่องไม่ได้"
    );
    // The same number again is no change
    expect((await patch({ chassis_number: "FIXED1", color: "Red" })).status).toBe(200);
    await testPrisma.sale.update({ where: { id: sale.id }, data: { status: "cancelled" } });
    expect((await patch({ engine_number: "FIXED2" })).status).toBe(200);
  });
});

describe("Goods receiving", () => {
  const STALE = "ใบรับสินค้านี้ถูกแก้ไขหลังจากที่คุณเปิด กรุณาตรวจรายการใหม่";

  it("refuses to receive or cancel a note that was edited after it was opened", async () => {
    const call = await asAdmin();
    const opened = (await call("POST", "/delivery-notes", note([part({ quantity: 4 })]))).body.data;
    const patch = (status: string, expected_updated_at: string) =>
      call("PATCH", `/delivery-notes/${opened.id}`, { status, expected_updated_at });

    // Only an item changes, not the header
    const edited = (await call("PUT", `/delivery-notes/${opened.id}`, note([part({ quantity: 4, selling_price: 9 })]))).body.data;
    expect(edited.updated_at).not.toBe(opened.updated_at);
    expect(await patch("verified", opened.updated_at)).toMatchObject({ status: 409, body: { error: STALE } });
    expect((await patch("cancelled", opened.updated_at)).body.error).toBe(STALE);
    expect(await testPrisma.addon.count()).toBe(0);
    expect((await patch("verified", edited.updated_at)).status).toBe(200);
  });

  it("refuses to save over a correction made after the note was opened", async () => {
    const call = await asAdmin();
    const { id, updated_at } = (await call("POST", "/delivery-notes", note([part({ quantity: 400 })]))).body.data;
    const put = (quantity: number, extra: object = {}) =>
      call("PUT", `/delivery-notes/${id}`, note([part({ quantity })], extra));

    expect((await put(4, { expected_updated_at: updated_at })).status).toBe(200);
    expect(await put(400, { expected_updated_at: updated_at, verify_now: true })).toMatchObject({
      status: 409,
      body: { error: "ใบรับสินค้านี้ถูกแก้ไขหลังจากที่คุณเปิด กรุณาเปิดใหม่แล้วตรวจอีกครั้ง" },
    });
    const kept = (await call("GET", `/delivery-notes/${id}`)).body.data;
    expect([kept.status, kept.items[0].quantity]).toEqual(["pending", 4]);
    expect(await testPrisma.addon.count()).toBe(0);

    expect((await put(5)).status).toBe(200);
    const fresh = (await call("GET", `/delivery-notes/${id}`)).body.data;
    expect((await put(6, { expected_updated_at: fresh.updated_at, verify_now: true })).status).toBe(200);
    expect((await testPrisma.addon.findFirstOrThrow()).stockQty).toBe(6);
    expect((await put(7, { expected_updated_at: updated_at })).body.error).toBe(
      "แก้ไขได้เฉพาะใบรับที่ยังไม่ได้รับของเข้าสต็อก"
    );
  });

  it("tells when a known part is switched off", async () => {
    const call = await asAdmin();
    await factories.createAddon({ sku: "TST-1", name: "Bolt", type: "part", active: false });
    await factories.createAddon({ sku: "TST-2", name: "Nut", type: "part" });
    const { data } = (await call("GET", "/delivery-notes/lookup?part_numbers=TST-1,TST-2,TST-3")).body;
    expect(data.parts.map((p: any) => p.active)).toEqual([false, true, null]);
  });

  it("takes a motorcycle into stock without a selling price, which only the owner sets", async () => {
    const [owner, staff] = [await asAdmin(), await withRights("receiving.view", "receiving.edit")];
    const stored = async () => {
      const [bike] = await testPrisma.motorcycle.findMany();
      return [bike!.sellingPrice && Number(bike!.sellingPrice), bike!.color];
    };
    // A price sent by someone who may not set it is left out
    expect((await staff("POST", "/delivery-notes", note([bikeItem()], { verify_now: true }))).status).toBe(201);
    expect(await stored()).toEqual([null, "ไม่ระบุ"]);

    await testPrisma.motorcycle.deleteMany();
    await testPrisma.deliveryNoteItem.deleteMany();
    await testPrisma.deliveryNote.deleteMany();
    expect((await owner("POST", "/delivery-notes", note([bikeItem()], { verify_now: true }))).status).toBe(201);
    expect(await stored()).toEqual([60000, "ไม่ระบุ"]);
  });

  it("adds goods received by name to the item of that name, whatever its type", async () => {
    const call = await asAdmin();
    const helmet = await factories.createAddon({ name: "Helmet", type: "accessory", stockQty: 45 });
    const byName = part({ part_number: undefined, description: "Helmet", quantity: 5 });
    await call("POST", "/delivery-notes", note([byName], { verify_now: true }));
    expect(await testPrisma.addon.count()).toBe(1);
    expect((await addon(helmet.id)).stock).toBe(50);
  });

  it("refuses totals that make the VAT negative, also when a mismatch is accepted", async () => {
    const call = await asAdmin();
    const totals = { document_subtotal: 100, document_total: 90, accept_total_mismatch: true };
    const res = await call("POST", "/delivery-notes", note([part()], totals));
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("VAT ติดลบ");
  });

  it("keeps the paper's VAT on the note but not on lines for other goods", async () => {
    const call = await asAdmin();
    const totals = { document_subtotal: 200, document_vat: 14, document_total: 214, accept_total_mismatch: true };
    const { data } = (await call("POST", "/delivery-notes", note([part()], { ...totals, verify_now: true }))).body;
    expect(data).toMatchObject({ vat_amount: 14, items: [{ vat_amount: 7 }] });
    expect(await addon(data.items[0].addon_id)).toEqual({ stock: 1, cost: 100, vat: 7 });
  });

  it("does not let a free line change the cost of stock", async () => {
    const call = await asAdmin();
    const { id } = await factories.createAddon({ sku: "TST-1", type: "part", stockQty: 7, costPrice: decimal(87.49) });
    const items = [part({ quantity: 10 }), part({ discount_percent: 100 })];
    expect((await call("POST", "/delivery-notes", note(items, { verify_now: true }))).status).toBe(201);
    expect(await addon(id)).toEqual({ stock: 18, cost: 100, vat: 7 });
  });

  it("prices a new part from its cost including VAT, and asks for the price of a free one", async () => {
    const call = await asAdmin();
    const free = note([part({ discount_percent: 100 })], { verify_now: true });
    const refused = await call("POST", "/delivery-notes", free);
    expect(refused).toMatchObject({
      status: 409,
      body: { error: 'กรุณาใส่ราคาขายของ "Bolt" (ของแถมไม่มีราคาทุนให้คิดราคาขาย)' },
    });
    expect(await testPrisma.deliveryNote.count()).toBe(0);

    // Free pieces listed before the ones that were paid for
    const items = [part({ discount_percent: 100 }), part({ list_price: 10 })];
    expect((await call("POST", "/delivery-notes", note(items, { verify_now: true }))).status).toBe(201);
    const stored = await testPrisma.addon.findFirstOrThrow();
    expect([Number(stored.price), stored.stockQty]).toEqual([13.38, 2]);
  });

  it("refuses a date that does not exist in the list filter", async () => {
    const call = await asAdmin();
    expect((await call("GET", "/delivery-notes?date_from=2026-13-45")).status).toBe(400);
    expect((await call("GET", "/delivery-notes?date_from=2569-07-01")).status).toBe(200);
  });
});
