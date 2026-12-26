import { describe, it, expect } from "vitest";
import { factories } from "../factories";
import { testPrisma } from "../setup";
import { generateToken, makeRequest } from "../helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

const URL = "/api/v1/delivery-notes";

// Amounts of a real parts invoice, with made-up part numbers and names
const LINES: Array<[number, number, number]> = [
  [4, 45.79, 35], [1, 149.53, 35], [1, 142.99, 35], [1, 439.25, 35], [1, 32.71, 35],
  [10, 10.28, 35], [10, 7.7, 0], [2, 198.13, 35], [1, 30.84, 35], [1, 6.54, 35],
];
const partsNote = (extra: object = {}) => ({
  supplier_name: "Test Supplier",
  received_date: "2026-07-11",
  document_type: "parts",
  supplier_doc_number: "DOC-1",
  document_date: "2026-07-10",
  due_date: "2026-08-10",
  document_total: 1114.51,
  items: LINES.map(([quantity, list_price, discount_percent], i) => ({
    item_type: "part",
    part_number: `TST-0000${i}-00`,
    description: i < 2 ? "Bolt" : `Part ${i}`, // two different parts share a name
    quantity,
    list_price,
    discount_percent,
  })),
  ...extra,
});
const bikeNote = (extra: object = {}) => ({
  supplier_name: "Test Supplier",
  received_date: "2569-07-07",
  document_type: "motorcycle",
  supplier_doc_number: "BIKE-1",
  document_date: "2569-07-06",
  document_total: 89987,
  items: [
    {
      item_type: "motorcycle",
      description: "TEST155",
      model_version: "T1V900",
      model_code: "010C",
      color: "Blue",
      year: 2026,
      quantity: 1,
      unit_cost: 84100,
      selling_price: 95000,
      chassis_numbers: ["TESTFRAME00000001"],
      engine_numbers: ["T3S6E-0000001"],
    },
  ],
  ...extra,
});

async function setup() {
  const user = await factories.createAdmin();
  const token = generateToken({ email: user.email, role: "admin" }, user.id);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await makeRequest(method, `${URL}${path}`, token, body);
    return { status: res.status, body: (await res.json()) as any };
  };
  return { user, call };
}

describe("Delivery notes", () => {
  it("keeps goods out of stock until the note is verified", async () => {
    const { user, call } = await setup();
    const created = await call("POST", "", partsNote());
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      note_number: "GRN-20260711-001",
      status: "pending",
      stock_posted: false,
      subtotal: 1041.6,
      vat_amount: 72.91,
      grand_total: 1114.51,
    });
    expect(await testPrisma.addon.count()).toBe(0);

    const verified = await call("PATCH", `/${created.body.data.id}`, { status: "verified" });
    expect(verified.body.data).toMatchObject({ status: "verified", stock_posted: true });
    expect(verified.body.data.verified_by.id).toBe(user.id);

    const stock = await testPrisma.addon.findMany({ orderBy: { sku: "asc" } });
    expect(stock).toHaveLength(10); // same name, different number: separate items
    expect(stock[0]).toMatchObject({ sku: "TST-00000-00", stockQty: 4 });
    expect(Number(stock[0]!.costPrice)).toBe(29.76);
    expect(Number(stock[0]!.price)).toBe(39.8); // (29.76 + 2.08 VAT) + 25%

    // A second verify must not add the stock twice
    expect((await call("PATCH", `/${created.body.data.id}`, { status: "verified" })).status).toBe(422);
    expect((await testPrisma.addon.findFirst({ where: { sku: "TST-00000-00" } }))!.stockQty).toBe(4);
  });

  it("adds stock only once when two people verify at the same time", async () => {
    const { call } = await setup();
    const id = (await call("POST", "", partsNote())).body.data.id;
    const results = await Promise.all([1, 2, 3].map(() => call("PATCH", `/${id}`, { status: "verified" })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await testPrisma.addon.findFirst({ where: { sku: "TST-00000-00" } }))!.stockQty).toBe(4);
  });

  it("receives a motorcycle into stock in one step, with Buddhist dates", async () => {
    const { call } = await setup();
    const res = await call("POST", "", bikeNote({ verify_now: true }));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ status: "verified", grand_total: 89987, vat_amount: 5887 });
    expect(res.body.data.document_date).toContain("2026-07-06");
    const bike = await testPrisma.motorcycle.findFirstOrThrow();
    expect(bike).toMatchObject({
      status: "in_stock",
      chassisNumber: "TESTFRAME00000001",
      engineNumber: "T3S6E-0000001",
      modelVersion: "T1V900",
      modelCode: "010C",
    });
    expect(Number(bike.costPrice)).toBe(84100);

    const known = await call("GET", "/lookup?model_versions=t1v900");
    expect(known.body.data.bikes[0]).toMatchObject({
      model: "TEST155",
      selling_price: 95000,
      colors: [{ model_code: "010C", color: "Blue" }],
    });
  });

  it("lists how many motorcycles a note holds, not how many lines", async () => {
    const { call } = await setup();
    const line = bikeNote().items[0]!;
    const res = await call("POST", "", bikeNote({
      document_total: undefined,
      items: [
        { ...line, quantity: 2, chassis_numbers: ["TESTFRAME00000001", "TESTFRAME00000002"], engine_numbers: ["T3S6E-0000001", "T3S6E-0000002"] },
        { ...line, color: "Red", chassis_numbers: ["TESTFRAME00000003"], engine_numbers: ["T3S6E-0000003"] },
      ],
    }));
    expect(res.status).toBe(201);
    const list = await call("GET", "?goods=motorcycle");
    expect(list.body.data[0]).toMatchObject({ item_count: 2, bike_count: 3 });
  });

  it("adds to an existing part by number and keeps its selling price", async () => {
    const { call } = await setup();
    await factories.createAddon({ name: "Other name", type: "part", sku: "TST-00000-00", stockQty: 3, price: 99 as any });
    await call("POST", "", partsNote({ verify_now: true }));
    const part = await testPrisma.addon.findFirstOrThrow({ where: { sku: "TST-00000-00" } });
    expect(part.stockQty).toBe(7);
    expect(Number(part.price)).toBe(99);
  });

  it("puts a numbered part on older stock without a number when asked to", async () => {
    const { call } = await setup();
    const old = await factories.createAddon({ name: "Part 5", type: "part", stockQty: 6 });
    const lookup = await call("GET", "/lookup?part_numbers=TST-00005-00&part_names=Part%205");
    expect(lookup.body.data.same_name).toEqual([
      { id: old.id, name: "Part 5", item_type: "part", part_number: null, selling_price: 5000, stock_qty: 6 },
    ]);

    const note = partsNote({ verify_now: true });
    (note.items[5] as any).addon_id = old.id;
    expect((await call("POST", "", note)).status).toBe(201);
    expect(await testPrisma.addon.findUnique({ where: { id: old.id } })).toMatchObject({
      sku: "TST-00005-00",
      stockQty: 16,
    });
  });

  it("refuses a total that differs from the paper unless accepted", async () => {
    const { call } = await setup();
    expect((await call("POST", "", partsNote({ document_total: 1110 }))).status).toBe(409);
    const accepted = await call("POST", "", partsNote({ document_total: 1110, accept_total_mismatch: true }));
    expect(accepted.status).toBe(201);
    expect(accepted.body.data).toMatchObject({ document_total: 1110, grand_total: 1110 });
  });

  it("puts a satang between the paper's total and the calculated one on the VAT", async () => {
    const { call } = await setup();
    const res = await call("POST", "", partsNote({ document_total: 1114.5 }));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ subtotal: 1041.6, vat_amount: 72.9, grand_total: 1114.5 });
  });

  it("keeps the VAT on the paper and gives each stock item its share", async () => {
    const { call } = await setup();
    const paper = { document_subtotal: 1041.6, document_vat: 72.92, document_total: 1114.52 };
    const res = await call("POST", "", partsNote({ ...paper, verify_now: true }));
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      prices_include_vat: false,
      subtotal: 1041.6,
      vat_amount: 72.92,
      grand_total: 1114.52,
    });
    const vat = res.body.data.items.reduce((sum: number, i: any) => sum + i.vat_amount, 0);
    expect(vat.toFixed(2)).toBe("72.92");
    const bolt = await testPrisma.addon.findFirstOrThrow({ where: { sku: "TST-00000-00" } });
    expect([Number(bolt.costPrice), Number(bolt.costVat)]).toEqual([29.76, 2.08]);

    const wrong = { ...paper, document_total: 1114.51 };
    const refused = await call("POST", "", partsNote({ ...wrong, supplier_doc_number: "DOC-2" }));
    expect(refused.status).toBe(400);
  });

  it("takes prices typed with VAT when that is ticked", async () => {
    const { call } = await setup();
    const note = bikeNote({ prices_include_vat: true, verify_now: true });
    note.items[0]!.unit_cost = 89987;
    const res = await call("POST", "", note);
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({
      prices_include_vat: true,
      subtotal: 84100,
      vat_amount: 5887,
      grand_total: 89987,
    });
    expect(res.body.data.items[0]).toMatchObject({ unit_cost: 84100, vat_amount: 5887, total: 89987 });
    const bike = await testPrisma.motorcycle.findFirstOrThrow();
    expect([Number(bike.costPrice), Number(bike.costVat)]).toEqual([84100, 5887]);

    const known = await call("GET", "/lookup?model_versions=T1V900");
    expect(known.body.data.bikes[0]).toMatchObject({ last_unit_cost: 84100, last_unit_vat: 5887 });
  });

  it("refuses the same document or the same bike twice, until the first is cancelled", async () => {
    const { call } = await setup();
    const first = await call("POST", "", bikeNote());
    expect((await call("POST", "", bikeNote())).status).toBe(409);
    expect((await call("POST", "", bikeNote({ supplier_doc_number: "BIKE-2" }))).status).toBe(409);

    await call("PATCH", `/${first.body.data.id}`, { status: "cancelled" });
    expect((await call("POST", "", bikeNote({ verify_now: true }))).status).toBe(201);
    expect((await call("POST", "", bikeNote({ supplier_doc_number: "BIKE-3" }))).status).toBe(409);
  });

  it("lets a waiting note be corrected, but not a received one", async () => {
    const { call } = await setup();
    const id = (await call("POST", "", bikeNote())).body.data.id;
    const fixed = bikeNote();
    fixed.items[0]!.engine_numbers = ["T3S6E-0000002"];
    const res = await call("PUT", `/${id}`, { ...fixed, verify_now: true });
    expect(res.status).toBe(200);
    expect((await testPrisma.motorcycle.findFirstOrThrow()).engineNumber).toBe("T3S6E-0000002");
    expect(await testPrisma.deliveryNoteItem.count()).toBe(1);
    expect((await call("PUT", `/${id}`, fixed)).status).toBe(409);
  });

  it("does not touch stock again for notes made before stock waited for verification", async () => {
    const { user, call } = await setup();
    await factories.createAddon({ name: "Old bolt", type: "part", stockQty: 5 });
    const legacy = (noteNumber: string) =>
      testPrisma.deliveryNote.create({
        data: {
          noteNumber,
          supplierName: "Old",
          receivedDate: new Date("2026-01-01"),
          receivedByUserId: user.id,
          items: { create: { itemType: "part", description: "Old bolt", quantity: 2, unitCost: 10 } },
        },
      });
    const [toVerify, toCancel] = [await legacy("OLD-1"), await legacy("OLD-2")];
    const stock = async () => (await testPrisma.addon.findFirstOrThrow({ where: { name: "Old bolt" } })).stockQty;

    expect((await call("PATCH", `/${toVerify.id}`, { status: "verified" })).status).toBe(200);
    expect(await stock()).toBe(5);
    expect((await call("PATCH", `/${toCancel.id}`, { status: "cancelled" })).status).toBe(200);
    expect(await stock()).toBe(3);
  });

  it("still accepts the older request format", async () => {
    const { call } = await setup();
    const res = await call("POST", "", {
      note_number: "GRN-OLD-FORMAT",
      supplier_name: "Test Supplier",
      received_date: "2026-07-11",
      items: [{ item_type: "accessory", description: "Mirror", quantity: 2, unit_cost: 100 }],
    });
    expect(res.status).toBe(201);
    expect(res.body.data).toMatchObject({ note_number: "GRN-OLD-FORMAT", subtotal: 200 });
  });

  it("remembers supplier details and finds notes by document or part number", async () => {
    const { call } = await setup();
    await call("POST", "", partsNote({ supplier_tax_id: "1111111111111", supplier_branch: "00099" }));
    expect((await call("GET", "/suppliers")).body.data[0]).toMatchObject({
      supplier_name: "Test Supplier",
      document_type: "parts",
      supplier_branch: "00099",
    });
    expect((await call("GET", "?search=DOC-1")).body.total).toBe(1);
    expect((await call("GET", "?search=TST-00003")).body.total).toBe(1);
    expect((await call("GET", "?search=nothing")).body.total).toBe(0);
  });

  it("reads pasted text without saving anything", async () => {
    const { call } = await setup();
    const res = await call("POST", "/read", { text: "90000-00005 Screw 10 10.28 35 66.80" });
    expect(res.status).toBe(200);
    expect(res.body.data.parts[0]).toMatchObject({ quantity: 10, list_price: 10.28, check: [] });
    expect(await testPrisma.deliveryNote.count()).toBe(0);
    expect((await call("POST", "/read", { text: "nothing here" })).status).toBe(422);
  });

  it("requires the receiving permission to add goods", async () => {
    const viewer = await factories.createUser({ role: "viewer" });
    const token = generateToken({ email: viewer.email, role: "viewer" }, viewer.id);
    expect((await makeRequest("POST", URL, token, partsNote())).status).toBe(403);
    expect((await makeRequest("POST", `${URL}/read`, token, { text: "x" })).status).toBe(403);
  });
});
