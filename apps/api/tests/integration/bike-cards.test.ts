import { describe, expect, it } from "vitest";
import { factories } from "../factories";
import { testPrisma } from "../setup";
import { worker } from "./shop";

/* eslint-disable @typescript-eslint/no-explicit-any */

type Worker = Awaited<ReturnType<typeof worker>>;
const RECEIVING = ["receiving.view", "receiving.edit", "receiving.approve", "inventory.view", "inventory.edit"];
const owner = () => worker(null, "เจ้าของ");
const manager = () => worker([...RECEIVING, "inventory.edit_card"], "ผู้จัดการ");

const frame = (n: number) => `MLEAB456111${String(n).padStart(6, "0")}`;
const card = (model = "TESTER 125", model_version = "XY1200") => ({ model_version, model });
const stock = async () =>
  (await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } })).map((m) => [m.brand, m.model, m.modelCode, m.color]);

/** A note with these bikes on the paper, all scanned and sent to the manager */
async function sentNote(who: Worker, bikes: object[]) {
  const { data: note } = await who.done("POST", "/bike-receivings", { supplier_name: "Test Supplier", received_date: "2026-12-26" });
  await factories.photographNote(note.id);
  for (const [i, bike] of bikes.entries()) {
    await who.done("POST", `/bike-receivings/${note.id}/bikes`, { chassis_number: frame(i + 1), ...bike });
    await who.done("POST", `/bike-receivings/${note.id}/scan`, { code: frame(i + 1), method: "camera" });
  }
  return (await who.done("POST", `/bike-receivings/${note.id}/submit`, {})).data;
}
const approve = (who: Worker, note: any, extra: object = {}) =>
  who.call("POST", `/bike-receivings/${note.id}/approve`, { expected_updated_at: note.updated_at, ...extra });

describe("Item cards", () => {
  it("fill in brand and model of a received bike by its SKU; colour and colour code stay the bike's own", async () => {
    const who = await manager();
    await who.done("POST", "/bike-cards", card("TESTER 125", "xy1200"));
    const note = await sentNote(who, [
      { model_version: "XY1200", model_code: "010A", color: "แดง" },
      // Not every bike has a colour code
      { model_version: "XY1200", color: "เทา" },
      { model_version: "XY1200", model_code: "010B" },
    ]);
    expect(note.bikes.map((b: any) => [b.model, b.model_code, b.color, b.card?.model_version])).toEqual([
      ["TESTER 125", "010A", "แดง", "XY1200"],
      ["TESTER 125", null, "เทา", "XY1200"],
      ["TESTER 125", "010B", null, "XY1200"],
    ]);
    expect((await approve(who, note)).status).toBe(200);
    expect(await stock()).toEqual([
      ["Yamaha", "TESTER 125", "010A", "แดง"],
      ["Yamaha", "TESTER 125", null, "เทา"],
      ["Yamaha", "TESTER 125", "010B", "ไม่ระบุ"],
    ]);
  });

  it("are not needed to receive a bike, and complete it once they are made", async () => {
    const who = await manager();
    const note = await sentNote(who, [{ model_version: "XY1200", color: "แดง" }, {}]);
    const done = await approve(who, note);
    expect(done.status).toBe(200);
    expect(done.body.data.bikes.map((b: any) => [b.model, b.color])).toEqual([[null, "แดง"], [null, null]]);

    const { data } = await who.done("GET", "/bike-cards");
    expect(data.cards).toEqual([]);
    expect(data.missing.map((m: any) => [m.model_version, m.model, m.count]).sort()).toEqual([
      [null, null, 1],
      ["XY1200", null, 1],
    ]);

    await who.done("POST", "/bike-cards", card());
    expect((await stock())[0]).toEqual(["Yamaha", "TESTER 125", null, "แดง"]);
    const after = (await who.done("GET", "/bike-cards")).data;
    expect(after.cards).toMatchObject([{ model: "TESTER 125", in_stock: 1 }]);
    expect(after.missing).toMatchObject([{ model_version: null }]);
    // The other one gets its SKU and its colour by hand
    await who.done("PATCH", `/motorcycles/${after.missing[0].motorcycle_id}`, { model_version: "xy1200", model_code: "010c", color: "ดำ" });
    expect((await stock())[1]).toEqual(["Yamaha", "TESTER 125", "010C", "ดำ"]);
  });

  it("can be made while approving, by those with the right", async () => {
    const who = await manager();
    const note = await sentNote(who, [{ model_version: "XY1200", color: "แดง" }, { model_version: "XY1200", color: "เทา" }]);
    const cards = [card()];
    expect((await approve(await worker(RECEIVING, "ไม่มีสิทธิ์"), note, { cards })).status).toBe(403);
    expect(await testPrisma.motorcycle.count()).toBe(0);
    expect((await approve(who, note, { cards })).status).toBe(200);
    expect(await stock()).toEqual([["Yamaha", "TESTER 125", null, "แดง"], ["Yamaha", "TESTER 125", null, "เทา"]]);
    expect(await testPrisma.bikeCard.count()).toBe(1);
  });

  it("suggest a card whose SKU may have been misread, but leave the choice to staff", async () => {
    const who = await manager();
    await who.done("POST", "/bike-cards", card());
    const note = await sentNote(who, [{ model_version: "XYI200", color: "แดง" }]);
    expect(note.bikes[0]).toMatchObject({ card: null, model_version: "XYI200", near_card: { model_version: "XY1200" } });
    // Yes to it: the bike takes its SKU
    const bikes = [{ id: note.bikes[0].id, model_version: "XY1200" }];
    expect((await approve(who, note, { bikes })).status).toBe(200);
    expect((await stock())[0]).toEqual(["Yamaha", "TESTER 125", null, "แดง"]);
  });

  it("carry a correction to unsold bikes only, also of the SKU itself", async () => {
    const who = await manager();
    const { data: made } = await who.done("POST", "/bike-cards", card());
    const like = { modelVersion: "XY1200", modelCode: "010A", model: "TESTER 125", color: "แดง" };
    await factories.createMotorcycle({ ...like, chassisNumber: "A1" });
    await factories.createMotorcycle({ ...like, chassisNumber: "A2", status: "sold" });
    await who.done("PUT", `/bike-cards/${made.id}`, card("TESTER 125 S", "XY1300"));
    const bikes = await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } });
    expect(bikes.map((b) => [b.model, b.modelVersion, b.modelCode, b.color])).toEqual([
      ["TESTER 125 S", "XY1300", "010A", "แดง"],
      ["TESTER 125", "XY1200", "010A", "แดง"],
    ]);

    // What a card says is changed at the card; the colour is the bike's own
    const path = `/motorcycles/${bikes[0]!.id}`;
    const refused = await who.call("PATCH", path, { model: "OTHER" });
    expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining("รหัสรุ่นรถ XY1300") } });
    expect((await who.done("PATCH", path, { color: "แดงเข้ม", model_code: null })).data).toMatchObject({ color: "แดงเข้ม", modelCode: null });
    expect((await who.call("DELETE", `/bike-cards/${made.id}`)).status).toBe(409);
    await testPrisma.motorcycle.update({ where: { id: bikes[0]!.id }, data: { status: "sold" } });
    expect((await who.call("DELETE", `/bike-cards/${made.id}`)).status).toBe(200);
  });

  it("exist once for each SKU", async () => {
    const who = await manager();
    const { data: first } = await who.done("POST", "/bike-cards", card());
    expect((await who.call("POST", "/bike-cards", card("OTHER 110", "xy1200"))).status).toBe(409);
    await who.done("POST", "/bike-cards", card("OTHER 110", "XY1300"));
    expect((await who.call("PUT", `/bike-cards/${first.id}`, card("TESTER 125", "XY1300"))).status).toBe(409);
    expect((await who.call("POST", "/bike-cards", card(" ", "XY1400"))).status).toBe(400);
    expect((await who.call("POST", "/bike-cards", card("TESTER 125", " "))).status).toBe(400);
    const staff = await worker(["inventory.view", "inventory.edit"], "พนักงาน");
    expect((await staff.call("GET", "/bike-cards")).status).toBe(200);
    expect((await staff.call("POST", "/bike-cards", card("NEW", "XY1500"))).status).toBe(403);
  });

  it("are used by a purchase tax invoice, which can give a bike its SKU, its name or its colour", async () => {
    const who = await owner();
    await who.done("POST", "/bike-cards", card());
    const note = (await approve(who, await sentNote(who, [{ color: "แดง" }, {}]))).body.data;
    const [a, b] = note.bikes.map((row: any) => row.motorcycle_id);
    await who.done("POST", "/purchase-invoices", {
      invoice_number: "INV-1", supplier_name: "Test Supplier", invoice_date: "2026-12-26", vat_rate: 7,
      items: [
        { motorcycle_id: a, price: null, model: "TESTER125 : Electric/CW", model_version: "XY1200", model_code: "010A" },
        { motorcycle_id: b, price: null, model: "OTHER 110 : Kick", color: "ดำ" },
      ],
    });
    expect(await stock()).toEqual([["Yamaha", "TESTER 125", "010A", "แดง"], ["Yamaha", "OTHER 110 : Kick", null, "ดำ"]]);
  });
});

describe("The selling price of a motorcycle", () => {
  it("is set for each bike by those with the right, and a bike without one can't be sold", async () => {
    const [boss, staff] = [await owner(), await worker([...RECEIVING, "inventory.view_selling_price", "sales.view", "sales.edit"], "พนักงาน")];
    const note = (await approve(boss, await sentNote(boss, [{ engine_number: "E2" }, { model: "TESTER", engine_number: "E1" }]))).body.data;
    const [b, a] = note.bikes.map((row: any) => row.motorcycle_id);
    const customer = await factories.createCustomer();
    const sell = (motorcycle_id: string) =>
      staff.call("POST", "/sales", {
        invoice_customer_id: customer.id, buyer_customer_id: customer.id, motorcycle_id,
        total_price: 50000, down_payment: 0, payment_method: "installment",
      });
    expect(await sell(a)).toMatchObject({ status: 409, body: { error: expect.stringContaining("ยังไม่ตั้งราคาขาย") } });

    const prices = [{ id: a, selling_price: 50000 }, { id: b, selling_price: 48000 }];
    expect((await staff.call("PUT", "/motorcycles/prices", { prices })).status).toBe(403);
    await staff.done("PATCH", `/motorcycles/${a}`, { year: 2026, selling_price: 1 });
    expect((await staff.done("GET", "/motorcycles?unpriced=true")).total).toBe(2);
    expect((await boss.call("PUT", "/motorcycles/prices", { prices: [{ id: a, selling_price: 0 }] })).status).toBe(400);
    await boss.done("PUT", "/motorcycles/prices", { prices });
    expect((await staff.done("GET", "/motorcycles?unpriced=true")).total).toBe(0);
    expect((await sell(a)).status).toBe(201);
    // Its name is on the papers of the sale
    expect(await sell(b)).toMatchObject({ status: 409, body: { error: expect.stringContaining("ยังไม่ทราบรุ่น") } });
    // Sold: its price stays, and none of the others is saved either
    const again = [{ id: a, selling_price: 1 }, { id: b, selling_price: 2 }];
    expect((await boss.call("PUT", "/motorcycles/prices", { prices: again })).status).toBe(409);
    expect(Number((await testPrisma.motorcycle.findUniqueOrThrow({ where: { id: b } })).sellingPrice)).toBe(48000);
  });
});
