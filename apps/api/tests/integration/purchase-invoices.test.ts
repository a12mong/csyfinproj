import { describe, expect, it } from "vitest";
import { factories } from "../factories";
import { generateToken, makeRequest, parallel } from "../helpers";
import { testPrisma } from "../setup";

/* eslint-disable @typescript-eslint/no-explicit-any */

async function callerFor(...permissions: string[]) {
  const user = permissions.length
    ? await factories.createUser({ roleId: (await factories.createRole(permissions)).id })
    : await factories.createAdmin();
  const token = generateToken({ email: user.email, role: user.role }, user.id);
  return async (method: string, path: string, body?: unknown) => {
    const res = await makeRequest(method, `/api/v1${path}`, token, body);
    return { status: res.status, body: (await res.json()) as any };
  };
}
type Call = Awaited<ReturnType<typeof callerFor>>;

const frame = (n: number) => `MLEAB456111${String(n).padStart(6, "0")}`;
const engine = (n: number) => `E00AA-${String(n).padStart(6, "0")}`;

/** Bikes in stock through the receiving screens; returns their motorcycle ids. */
async function receive(call: Call, numbers: number[]): Promise<string[]> {
  const note = (await call("POST", "/bike-receivings", { supplier_name: "Test Supplier", received_date: "2026-12-25" })).body.data;
  await factories.photographNote(note.id);
  for (const n of numbers) {
    expect((await call("POST", `/bike-receivings/${note.id}/scan`, { code: frame(n), method: "scanner" })).status).toBe(200);
  }
  const sent = (await call("POST", `/bike-receivings/${note.id}/submit`, {})).body.data;
  const done = await call("POST", `/bike-receivings/${note.id}/approve`, {
    expected_updated_at: sent.updated_at,
    bikes: sent.bikes.map((b: any) => ({ id: b.id, model: "TESTER 125", model_version: "XY1200" })),
  });
  expect(done.status).toBe(200);
  return done.body.data.bikes.map((b: any) => b.motorcycle_id);
}

const invoice = (items: Array<[id: string, price: number | null, n: number]>, extra: object = {}) => ({
  invoice_number: "INV-1",
  supplier_name: "Test Supplier",
  invoice_date: "2026-12-04",
  vat_rate: 7,
  items: items.map(([motorcycle_id, price, n]) => ({ motorcycle_id, price, engine_number: engine(n) })),
  ...extra,
});
const costs = async (ids: string[]) => {
  const bikes = await testPrisma.motorcycle.findMany({ where: { id: { in: ids } } });
  return ids.map((id) => {
    const b = bikes.find((x) => x.id === id)!;
    return [b.costPrice === null ? null : Number(b.costPrice), b.costVat === null ? null : Number(b.costVat)];
  });
};

describe("Purchase tax invoices", () => {
  it("covers part of one delivery note and part of another", async () => {
    const call = await callerFor();
    const first = await receive(call, [1, 2, 3]);
    const second = await receive(call, [4, 5]);

    const before = (await call("GET", "/purchase-invoices/available-bikes")).body.data;
    expect(before.notes.map((n: any) => [n.total_bikes, n.bikes.length]).sort()).toEqual([[2, 2], [3, 3]]);

    const saved = await call("POST", "/purchase-invoices", invoice([[first[0]!, 40200, 1], [second[0]!, 40200, 4]], {
      document_subtotal: 80400, document_vat: 5628, document_total: 86028, confirm: true,
    }));
    expect(saved.status).toBe(201);
    expect(saved.body.data).toMatchObject({ status: "confirmed", grand_total: 86028 });
    expect(await costs([first[0]!, second[0]!, first[1]!])).toEqual([[40200, 2814], [40200, 2814], [null, null]]);
    expect((await testPrisma.motorcycle.findUniqueOrThrow({ where: { id: first[0]! } })).engineNumber).toBe(engine(1));

    // What is left waits for the next invoice of the same delivery notes
    const after = (await call("GET", "/purchase-invoices/available-bikes")).body.data;
    expect(after.notes.map((n: any) => [n.total_bikes, n.bikes.length]).sort()).toEqual([[2, 1], [3, 2]]);
    expect(after.last_prices).toEqual([{ model_version: "XY1200", price: 40200, includes_vat: false }]);
    const rest = await call("POST", "/purchase-invoices", invoice([[first[1]!, 40200, 2], [first[2]!, 40200, 3], [second[1]!, 40200, 5]], {
      invoice_number: "INV-2", document_total: 129042, confirm: true,
    }));
    expect(rest.status).toBe(201);
    expect((await call("GET", "/purchase-invoices/available-bikes")).body.data.notes).toEqual([]);
    const list = (await call("GET", "/purchase-invoices")).body;
    expect(list.waiting_bikes).toBe(0);
    expect(list.data[0]).toMatchObject({ invoice_number: "INV-2", bike_count: 3 });
    expect(list.data[0].note_numbers).toHaveLength(2);
  });

  it("divides the VAT on the paper over the bikes to the satang", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1, 2, 3]);
    // 7% of 100,000.01 is 7,000.00; the paper says 7,000.01
    const saved = await call("POST", "/purchase-invoices", invoice([[ids[0]!, 33333.33, 1], [ids[1]!, 33333.34, 2], [ids[2]!, 33333.34, 3]], {
      document_vat: 7000.01, confirm: true,
    }));
    expect(saved.status).toBe(201);
    const stored = await costs(ids);
    const sum = (i: 0 | 1) => stored.reduce((total, c) => total + Math.round(c[i]! * 100), 0);
    expect(sum(0)).toBe(10000001);
    expect(sum(1)).toBe(700001);
    expect(saved.body.data.grand_total).toBe(107000.02);
  });

  it("does not confirm what does not add up to the paper, unless someone says why", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1, 2]);
    const body = invoice([[ids[0]!, 40200, 1]], { document_subtotal: 80400, document_vat: 5628, document_total: 86028, confirm: true });
    const refused = await call("POST", "/purchase-invoices", body);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("ไม่ตรงกับใบกำกับ");
    expect(await testPrisma.purchaseInvoice.count()).toBe(0);
    expect(await costs(ids)).toEqual([[null, null], [null, null]]);

    const reasoned = await call("POST", "/purchase-invoices", { ...body, difference_reason: "อีกคันยังไม่มาส่ง" });
    expect(reasoned.status).toBe(201);
    expect(reasoned.body.data.difference_reason).toBe("อีกคันยังไม่มาส่ง");
    // The bike carries its own VAT, not that of the bike that is missing
    expect(await costs(ids)).toEqual([[40200, 2814], [null, null]]);
  });

  it("names what is missing before it confirms", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1]);
    const attempt = async (extra: object, price: number | null = 40200) =>
      (await call("POST", "/purchase-invoices", { ...invoice([[ids[0]!, price, 1]]), confirm: true, document_total: 43014, ...extra })).body.error;
    expect(await attempt({ document_total: null })).toContain("ยอดจากใบกำกับ");
    expect(await attempt({ invoice_date: null })).toContain("วันที่");
    expect(await attempt({}, null)).toContain("ราคา");
    expect(await attempt({ items: [] })).toContain("เลือกรถ");
    expect(await attempt({ items: [{ motorcycle_id: ids[0], price: 40200 }] })).toContain("เลขเครื่องยนต์");
    expect(await attempt({ document_subtotal: 40200, document_vat: 1, document_total: 43014 })).toContain("ไม่ลงตัว");
  });

  it("keeps a draft that gives no costs, and confirms it later", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1, 2]);
    const draft = await call("POST", "/purchase-invoices", invoice([[ids[0]!, 40200, 1], [ids[1]!, null, 2]]));
    expect(draft.body.data.status).toBe("draft");
    expect(await costs(ids)).toEqual([[null, null], [null, null]]);
    // Its bikes are taken, but still offered to the invoice itself
    expect((await call("GET", "/purchase-invoices/available-bikes")).body.data.notes).toEqual([]);
    const own = await call("GET", `/purchase-invoices/available-bikes?invoice_id=${draft.body.data.id}`);
    expect(own.body.data.notes[0].bikes).toHaveLength(2);

    const stale = invoice([[ids[0]!, 40200, 1]], { expected_updated_at: "2026-01-01T00:00:00.000Z" });
    expect((await call("PUT", `/purchase-invoices/${draft.body.data.id}`, stale)).status).toBe(409);
    const done = await call("PUT", `/purchase-invoices/${draft.body.data.id}`, invoice([[ids[0]!, 40200, 1], [ids[1]!, 50000, 2]], {
      document_total: 96514, confirm: true, expected_updated_at: draft.body.data.updated_at,
    }));
    expect(done.body.data.status).toBe("confirmed");
    expect(await costs(ids)).toEqual([[40200, 2814], [50000, 3500]]);
  });

  it("takes costs back from bikes that leave a confirmed invoice, and from all of them when it is cancelled", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1, 2]);
    const { id } = (await call("POST", "/purchase-invoices", invoice([[ids[0]!, 40200, 1], [ids[1]!, 40200, 2]], { document_total: 86028, confirm: true }))).body.data;
    // Correcting it must leave it complete
    expect((await call("PUT", `/purchase-invoices/${id}`, invoice([[ids[0]!, null, 1]]))).status).toBe(400);
    const edited = await call("PUT", `/purchase-invoices/${id}`, invoice([[ids[0]!, 41000, 1]], { document_total: 43870 }));
    expect(edited.body.data.status).toBe("confirmed");
    expect(await costs(ids)).toEqual([[41000, 2870], [null, null]]);

    expect((await call("PATCH", `/motorcycles/${ids[0]}`, { cost_price: 1 })).status).toBe(409);
    expect((await call("POST", `/purchase-invoices/${id}/cancel`)).body.data.status).toBe("cancelled");
    expect(await costs(ids)).toEqual([[null, null], [null, null]]);
    expect((await call("POST", `/purchase-invoices/${id}/cancel`)).status).toBe(409);
    // Its number and its bikes are free again
    expect((await call("POST", "/purchase-invoices", invoice([[ids[0]!, 40200, 1]]))).status).toBe(201);
  });

  it("never puts a bike on two invoices", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1]);
    const results = await parallel(4, (i) =>
      call("POST", "/purchase-invoices", invoice([[ids[0]!, 40200, 1]], { invoice_number: `INV-${i}`, document_total: 43014, confirm: true }))
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
    expect((await call("POST", "/purchase-invoices", invoice([[ids[0]!, 1, 1], [ids[0]!, 1, 1]], { invoice_number: "X" }))).status).toBe(400);
  });

  it("refuses the same invoice twice, bikes not received by scanning, and engine numbers of other bikes", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1, 2]);
    expect((await call("POST", "/purchase-invoices", invoice([[ids[0]!, 40200, 1]]))).status).toBe(201);
    expect((await call("POST", "/purchase-invoices", invoice([[ids[1]!, 40200, 2]]))).status).toBe(409);
    const other = await factories.createMotorcycle({ engineNumber: engine(9) });
    expect((await call("POST", "/purchase-invoices", invoice([[other.id, 40200, 8]], { invoice_number: "INV-3" }))).status).toBe(409);
    const taken = await call("POST", "/purchase-invoices", invoice([[ids[1]!, 40200, 9]], { invoice_number: "INV-4" }));
    expect(taken.body.error).toContain(other.chassisNumber);
  });

  it("gives a bike that was already sold its cost, but not another engine number", async () => {
    const call = await callerFor();
    const ids = await receive(call, [1]);
    await call("PATCH", `/motorcycles/${ids[0]}`, { engine_number: engine(1), selling_price: 60000 });
    const customer = await factories.createCustomer();
    const sale = await call("POST", "/sales", {
      invoice_customer_id: customer.id, buyer_customer_id: customer.id, motorcycle_id: ids[0],
      total_price: 60000, down_payment: 0, payment_method: "installment",
    });
    expect(sale.status).toBe(201);
    const wrong = await call("POST", "/purchase-invoices", invoice([[ids[0]!, 40200, 7]], { document_total: 43014, confirm: true }));
    expect(wrong.status).toBe(409);
    expect((await call("POST", "/purchase-invoices", invoice([[ids[0]!, 40200, 1]], { document_total: 43014, confirm: true }))).status).toBe(201);
    expect(await costs(ids)).toEqual([[40200, 2814]]);
  });

  it("is only for those with the right to it", async () => {
    const staff = await callerFor("receiving.view", "receiving.edit", "receiving.approve");
    expect((await staff("GET", "/purchase-invoices")).status).toBe(403);
    expect((await staff("GET", "/purchase-invoices/available-bikes")).status).toBe(403);
    expect((await staff("POST", "/purchase-invoices", invoice([]))).status).toBe(403);
  });
});
