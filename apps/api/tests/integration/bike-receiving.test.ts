import { describe, expect, it } from "vitest";
import { factories } from "../factories";
import { createAuthHeader, generateToken, makeRequest, parallel, PNG, TEST_API_URL } from "../helpers";
import { testPrisma } from "../setup";

/* eslint-disable @typescript-eslint/no-explicit-any */

type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;

async function callerFor(...permissions: string[]): Promise<Call & { token: string }> {
  const user = permissions.length
    ? await factories.createUser({ roleId: (await factories.createRole(permissions)).id })
    : await factories.createAdmin();
  const token = generateToken({ email: user.email, role: user.role }, user.id);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await makeRequest(method, `/api/v1${path}`, token, body);
    return { status: res.status, body: (await res.json()) as any };
  };
  return Object.assign(call, { token });
}
const staffCaller = () => callerFor("receiving.view", "receiving.edit", "inventory.view", "inventory.edit");
const managerCaller = () =>
  callerFor("receiving.view", "receiving.edit", "receiving.approve", "receiving.purchase_invoice", "inventory.view");

const frame = (n: number, model = "AB456") => `MLE${model}111${String(n).padStart(6, "0")}`;

/** `photo`: whether the delivery note was photographed, which every note needs before it is submitted */
async function openNote(call: Call, listed: string[] = [], extra: object = {}, photo = true) {
  const res = await call("POST", "/bike-receivings", {
    supplier_name: "Test Supplier",
    received_date: "2026-12-25",
    ...extra,
  });
  expect(res.status).toBe(201);
  const id = res.body.data.id as string;
  if (photo) await factories.photographNote(id);
  for (const chassis_number of listed) {
    const added = await call("POST", `/bike-receivings/${id}/bikes`, { chassis_number, model: "TESTER 125" });
    expect(added.status).toBe(201);
  }
  return id;
}
const scan = (call: Call, id: string, code: string, extra: object = {}) =>
  call("POST", `/bike-receivings/${id}/scan`, { code, method: "camera", ...extra });
const received = (note: any) => note.bikes.filter((b: any) => b.received_at).map((b: any) => b.chassis_number);

describe("Receiving motorcycles from the delivery note", () => {
  const progress = (note: any) => note.bikes.map((b: any) => [b.chassis_number, b.scan_method, b.missing, !!b.received_at]);

  it("needs a photo of the paper and nothing else", async () => {
    const staff = await staffCaller();
    const manager = await managerCaller();
    const id = await openNote(staff, [], { expected_count: 2 }, false);
    for (const [n, color] of [[1, "RED"], [2, "BLACK"]] as const) {
      await staff("POST", `/bike-receivings/${id}/bikes`, {
        chassis_number: frame(n), engine_number: `E00AA-00000${n}`, model: "TESTER 125", model_version: "XY1200", model_code: "010A", color,
      });
    }
    const submit = () => staff("POST", `/bike-receivings/${id}/submit`, {});
    const refused = await submit();
    expect([refused.status, refused.body.error]).toEqual([409, "ถ่ายรูปใบส่งของก่อน แล้วค่อยส่งให้ผู้จัดการ"]);
    expect((await staff("GET", `/bike-receivings/${id}`)).body.data.needs_photo).toBe(true);
    await factories.photographNote(id);

    const sent = (await submit()).body.data;
    expect(sent).toMatchObject({ stage: "submitted", needs_photo: false, counts: { received: 2, compared: 0, on_paper: 2, missing: 0, extra: 0 } });
    expect(progress(sent)).toEqual([[frame(1), "document", false, true], [frame(2), "document", false, true]]);

    const approved = await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at });
    expect(approved.status).toBe(200);
    const stock = await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } });
    expect(stock.map((m) => [m.chassisNumber, m.engineNumber, m.model, m.modelVersion, m.modelCode, m.color, m.status])).toEqual([
      [frame(1), "E00AA-000001", "TESTER 125", "XY1200", "010A", "RED", "in_stock"],
      [frame(2), "E00AA-000002", "TESTER 125", "XY1200", "010A", "BLACK", "in_stock"],
    ]);
    // The bike's page tells that nobody compared it
    expect((await manager("GET", `/motorcycles/${stock[0]!.id}`)).body.data.receiving.compared).toBe(false);
  });

  it("lets a note go on without a photo that was begun before one was required", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1), frame(2)], {}, false);
    await testPrisma.deliveryNote.update({ where: { id }, data: { photoOptional: true } });
    const note = (await scan(call, id, frame(1))).body.data.note;
    expect(note).toMatchObject({ needs_photo: false, counts: { received: 2, compared: 1 } });
    const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    expect(progress(sent)).toEqual([[frame(1), "camera", false, true], [frame(2), "document", false, true]]);
  });

  it("leaves out a bike that was not on the truck, until someone says that it was", async () => {
    const staff = await staffCaller();
    const manager = await managerCaller();
    const id = await openNote(staff, [frame(1), frame(2), frame(3)]);
    const [one, two, three] = (await staff("GET", `/bike-receivings/${id}`)).body.data.bikes;
    const missing = (call: Call, bike: any, value: boolean) => call("PUT", `/bike-receivings/${id}/bikes/${bike.id}/missing`, { missing: value });
    const submit = (body: object = {}) => staff("POST", `/bike-receivings/${id}/submit`, body);

    expect((await missing(staff, one, true)).body.data.counts).toMatchObject({ received: 2, missing: 1 });
    expect((await submit()).body.error).toContain("ขาดรถอีก 1 คัน");
    // Its label was scanned: it is here after all, and a scan isn't talked away
    expect((await scan(staff, id, frame(1))).body.data.note.bikes[0].missing).toBe(false);
    expect((await missing(staff, one, true)).status).toBe(409);
    await missing(staff, two, true);
    const sent = (await submit({ accept_missing: true })).body.data;
    expect(progress(sent)).toEqual([[frame(1), "camera", false, true], [frame(2), null, true, false], [frame(3), "document", false, true]]);

    // From here on it is the manager's to say
    expect((await missing(staff, two, false)).status).toBe(409);
    expect((await missing(manager, one, true)).status).toBe(409);
    await missing(manager, two, false);
    const last = (await missing(manager, three, true)).body.data;
    expect(last.counts).toEqual({ received: 2, compared: 1, on_paper: 3, missing: 1, extra: 0 });
    expect((await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: last.updated_at })).status).toBe(200);
    expect((await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } })).map((m) => m.chassisNumber)).toEqual([frame(1), frame(2)]);
  });

  it("tells where the bikes on the paper are that it left off the list, and takes them once they are free", async () => {
    const staff = await staffCaller();
    await factories.createMotorcycle({ chassisNumber: frame(3), status: "sold" });
    const first = await openNote(staff, [frame(2)]);
    const id = await openNote(staff, [frame(1)], { expected_count: 3 }, false);
    const left = (n: number) => ({
      chassisNumber: frame(n), engineNumber: `E00AA-00000${n}`, model: "TESTER 125", modelVersion: "XY1200", modelCode: "010A", color: "RED",
      onDocument: true, unsure: ["color"], doubtful: ["color"],
    });
    await factories.photographNote(id, [left(2), left(3)]);

    const read = async () => (await staff("GET", `/bike-receivings/${id}`)).body.data;
    const note = await read();
    expect(note.elsewhere).toMatchObject([
      { chassis_number: frame(2), engine_number: "E00AA-000002", model: "TESTER 125", model_version: "XY1200", color: "RED", note: { id: first } },
      { chassis_number: frame(3), where: "รถคันนี้อยู่ในระบบแล้ว และขายไปแล้ว", note: null },
    ]);
    expect(note.elsewhere[0].where).toContain(note.elsewhere[0].note.note_number);
    // Three on the paper, and none of them is missing
    expect(note).toMatchObject({ expected_count: 3, counts: { on_paper: 1, missing: 0 } });
    expect((await staff("POST", `/bike-receivings/${id}/bikes`, { chassis_number: frame(2) })).status).toBe(409);

    // The other note was the same paper photographed before
    await staff("POST", `/bike-receivings/${first}/cancel`);
    expect(await read()).toMatchObject({ counts: { missing: 1 }, elsewhere: [{ chassis_number: frame(2), where: null, note: null }, {}] });
    expect((await staff("POST", `/bike-receivings/${id}/submit`, {})).body.error).toContain("ขาดรถอีก 1 คัน");
    const added = (await staff("POST", `/bike-receivings/${id}/bikes`, { chassis_number: frame(2) })).body.data;
    expect(added.bikes[1]).toMatchObject({ engine_number: "E00AA-000002", model_version: "XY1200", color: "RED", doubtful: ["color"] });
    expect(added.elsewhere).toHaveLength(1);
    expect((await staff("POST", `/bike-receivings/${id}/submit`, {})).body.data).toMatchObject({ stage: "submitted", counts: { received: 2, missing: 0 } });
  });

  it("asks about a frame number with a character too few until someone says that it is right", async () => {
    const staff = await staffCaller();
    const short = frame(1).slice(0, -1);
    const id = await openNote(staff, [short, frame(2)]);
    const asked = (note: any) => note.bikes.map((b: any) => b.doubtful);
    const { bikes, ...note } = (await staff("GET", `/bike-receivings/${id}`)).body.data;
    expect(asked({ ...note, bikes })).toEqual([["chassis_number"], []]);
    const save = async (i: number, changes: object) =>
      asked((await staff("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: bikes[i].id, ...changes }] })).body.data);
    expect(await save(0, { color: "RED" })).toEqual([["chassis_number"], []]);
    expect(await save(0, { chassis_number: short })).toEqual([[], []]);
    // A correction can be mistyped too
    expect(await save(1, { chassis_number: `${frame(2)}0` })).toEqual([[], ["chassis_number"]]);
    expect(await save(1, { chassis_number: frame(2) })).toEqual([[], []]);
  });

  it("opens what was taken from the paper again when the manager sends the note back", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1), frame(2), frame(3)]);
    await scan(call, id, frame(1));
    await call("POST", `/bike-receivings/${id}/submit`, {});
    // As a note that was submitted when each bike had to be scanned: this one was not found
    await testPrisma.deliveryNoteBike.updateMany({ where: { chassisNumber: frame(3) }, data: { receivedAt: null, scanMethod: null } });
    const back = (await call("POST", `/bike-receivings/${id}/return`, { reason: "ดูสีอีกครั้ง" })).body.data;
    expect(progress(back)).toEqual([[frame(1), "camera", false, true], [frame(2), null, false, false], [frame(3), null, true, false]]);
    expect(back.counts).toEqual({ received: 2, compared: 1, on_paper: 3, missing: 1, extra: 0 });
  });

  it("refuses to approve a note without any bike left", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1)]);
    const empty = await openNote(call);
    expect((await call("POST", `/bike-receivings/${empty}/submit`, {})).body.error).toContain("ยังไม่มีรถให้รับ");
    const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    const left = (await call("PUT", `/bike-receivings/${id}/bikes/${sent.bikes[0].id}/missing`, { missing: true })).body.data;
    expect((await call("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: left.updated_at })).status).toBe(409);
  });

  it("lets the manager correct a frame number that came from the paper, though staff had said that it is right", async () => {
    const staff = await staffCaller();
    const manager = await managerCaller();
    const id = await openNote(staff, [frame(1), frame(2)]);
    await scan(staff, id, frame(2));
    const { bikes } = (await staff("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    const change = (bike: any, chassis_number: string) => manager("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: bike.id, chassis_number }] });
    expect((await change(bikes[0], frame(7))).body.data.bikes[0].chassis_number).toBe(frame(7));
    expect((await change(bikes[1], frame(8))).status).toBe(409);
  });
});

describe("Scanning the bikes of a delivery note", () => {
  it("goes from an open note through scanning and approval into stock, without a cost", async () => {
    const staff = await staffCaller();
    const manager = await managerCaller();
    const id = await openNote(staff, [frame(1), frame(2)], { supplier_doc_number: "DN-1", expected_count: 2 });

    for (const n of [1, 2]) {
      const res = await scan(staff, id, frame(n));
      expect(res.body.data.scan.result).toBe("received");
    }
    expect(await testPrisma.motorcycle.count()).toBe(0);

    const submitted = await staff("POST", `/bike-receivings/${id}/submit`, {});
    expect(submitted.body.data.stage).toBe("submitted");
    expect((await staff("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: submitted.body.data.updated_at })).status).toBe(403);

    const stamp = submitted.body.data.updated_at;
    const bikes = submitted.body.data.bikes.map((b: any) => ({ id: b.id, model_version: "xy1200" }));
    const approved = await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: stamp, bikes });
    expect(approved.status).toBe(200);
    expect(approved.body.data.stage).toBe("approved");

    const stock = await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } });
    expect(stock.map((m) => [m.chassisNumber, m.modelVersion, m.status, m.costPrice, m.sellingPrice, m.engineNumber])).toEqual([
      [frame(1), "XY1200", "in_stock", null, null, null],
      [frame(2), "XY1200", "in_stock", null, null, null],
    ]);
    // Once only
    expect((await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: approved.body.data.updated_at })).status).toBe(409);
  });

  it("takes both barcodes of a label for the same bike", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(234567, "TS123")]);
    expect((await scan(call, id, "26TS1230234567C")).body.data.scan.result).toBe("received");
    expect((await scan(call, id, frame(234567, "TS123"))).body.data.scan.result).toBe("already");
  });

  /** A note whose list came from a photo: frame and engine numbers nobody has confirmed */
  async function photoNote(call: Call, rows: Array<[chassis: string, engine: string | null]>) {
    const id = await openNote(call, rows.map(([chassis]) => chassis));
    const { bikes } = (await call("GET", `/bike-receivings/${id}`)).body.data;
    for (const [i, [, engine]] of rows.entries()) {
      await testPrisma.deliveryNoteBike.update({
        where: { id: bikes[i].id },
        data: { engineNumber: engine, unsure: engine ? ["chassis_number", "engine_number"] : ["chassis_number"] },
      });
    }
    return { id, bikes: bikes.map((b: any) => b.id) as string[] };
  }
  const E1 = "35E3X4E0200001-"; // engine number E3X4E-0200001
  const E3 = "35E3X4E0200003"; // E3X4E-0200003; its check is a space, which scanners drop
  const stateOf = (note: any) => note.bikes.map((b: any) => [b.chassis_number, b.engine_number, !!b.received_at, b.unsure]);

  it("finds a bike by its engine number, and tells that its frame number is only from the photo", async () => {
    const call = await callerFor();
    const { id, bikes } = await photoNote(call, [[frame(1), "E3X4E-0200001"], [frame(2), "E3X4E-0200003"]]);
    expect((await scan(call, id, E1)).body.data.scan).toEqual({ result: "received", bike_id: bikes[0] });
    expect((await scan(call, id, E1)).body.data.scan.result).toBe("already");
    // The frame number's own barcode confirms it, also after the engine's
    expect((await scan(call, id, E3)).body.data.scan.result).toBe("received");
    const both = await scan(call, id, frame(2));
    expect(both.body.data.scan).toEqual({ result: "already", bike_id: bikes[1] });
    expect(stateOf(both.body.data.note)).toEqual([
      [frame(1), "E3X4E-0200001", true, ["chassis_number"]],
      [frame(2), "E3X4E-0200003", true, []],
    ]);

    const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    expect(sent.bikes.map((b: any) => b.unsure)).toEqual([["chassis_number"], []]);
    // The manager sees on the paper that the photo was read wrongly. A confirmed number stays as it is.
    const change = (chassis_number: string, bike: string) =>
      call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: bike, chassis_number }] });
    expect((await change(frame(8), bikes[1]!)).status).toBe(409);
    const fixed = (await change(frame(7), bikes[0]!)).body.data;
    expect((await call("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: fixed.updated_at })).status).toBe(200);
    const stock = await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } });
    expect(stock.map((m) => [m.chassisNumber, m.engineNumber])).toEqual([
      [frame(2), "E3X4E-0200003"],
      [frame(7), "E3X4E-0200001"],
    ]);
  });

  it("asks which bike it is when an engine number was read wrongly, and corrects it", async () => {
    const call = await callerFor();
    // A tick behind the number was read as a 7; the second bike's could not be read; the third is another one
    const { id, bikes } = await photoNote(call, [[frame(1), "E3X4F-02000017"], [frame(2), null], [frame(3), "E3X4E-0777777"]]);
    const asked = await scan(call, id, E1);
    expect(asked.body.data.scan).toEqual({
      result: "choose",
      field: "engine_number",
      number: "E3X4E-0200001",
      exact: false,
      likely: [bikes[0], bikes[1]],
      chassis_number: null,
    });
    expect(received(asked.body.data.note)).toEqual([]);
    const chosen = await scan(call, id, E1, { bike_id: bikes[0] });
    expect(chosen.body.data.scan).toEqual({ result: "received", bike_id: bikes[0] });
    expect(stateOf(chosen.body.data.note)[0]).toEqual([frame(1), "E3X4E-0200001", true, ["chassis_number"]]);
    expect((await scan(call, id, E1, { bike_id: "nothing" })).status).toBe(404);
  });

  it("never picks between bikes that share a short number", async () => {
    const call = await callerFor();
    // Same model and last six digits, from two factories
    const twins = [frame(234567, "TS123"), "RLCTS123111234567"];
    const { id, bikes } = await photoNote(call, [[twins[0]!, null], [twins[1]!, null]]);
    const label = "26TS1230234567C";
    const asked = (await scan(call, id, label)).body.data;
    expect(asked.scan).toMatchObject({ result: "choose", exact: true, likely: bikes });
    expect(received(asked.note)).toEqual([]);
    expect((await scan(call, id, label, { bike_id: bikes[1] })).body.data.scan.result).toBe("received");
    // One is left, but the label could be the first one's again
    expect((await scan(call, id, label)).body.data.scan).toMatchObject({ result: "choose", likely: [bikes[0]] });
    await scan(call, id, twins[0]!);
    expect((await scan(call, id, label)).body.data.scan.result).toBe("already");
  });

  it("finds a bike with a short label again once the wrongly read number is corrected", async () => {
    const call = await callerFor();
    const label = "26TS1230234567C";
    // 234567 read as 239567; the other bike shows how frame numbers of the model start
    const { id, bikes } = await photoNote(call, [[frame(239567, "TS123"), null], [frame(111111, "TS123"), null]]);
    const right = frame(234567, "TS123");
    expect((await scan(call, id, label)).body.data.scan).toMatchObject({ result: "choose", exact: false, likely: [bikes[0]], chassis_number: right });
    // Back to the list of the paper: what was scanned stays
    await scan(call, id, frame(111111, "TS123"));
    const fixed = await call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: bikes[0], chassis_number: right }] });
    expect(received(fixed.body.data)).toEqual([frame(111111, "TS123")]);
    const found = await scan(call, id, label);
    expect(found.body.data.scan).toEqual({ result: "received", bike_id: bikes[0] });
    expect(found.body.data.note.bikes[0].unsure).toEqual([]);
  });

  it("corrects a frame number from the short label of the bike staff chose", async () => {
    const call = await callerFor();
    const { id, bikes } = await photoNote(call, [[frame(239567, "TS123"), null]]);
    const label = "26TS1230234567C";
    const chosen = (await scan(call, id, label, { bike_id: bikes[0] })).body.data.note;
    // The label doesn't have the first three characters, and no other bike confirms them
    expect(stateOf(chosen)).toEqual([[frame(234567, "TS123"), null, true, ["chassis_number"]]]);
    await factories.createMotorcycle({ chassisNumber: frame(5, "TS123") });
    expect((await scan(call, id, label)).body.data.scan.result).toBe("already");
    expect((await call("GET", `/bike-receivings/${id}`)).body.data.bikes[0].unsure).toEqual([]);
  });

  it("adds a bike the photo left out from a label without a frame number", async () => {
    const call = await callerFor();
    await factories.createMotorcycle({ chassisNumber: frame(5, "TS123") });
    const { id } = await photoNote(call, [[frame(900), "E3X4E-0777777"]]);
    // Its frame number is suggested from the bike in stock, and has to belong to the label
    const label = "26TS1230234567C";
    const right = frame(234567, "TS123");
    expect((await scan(call, id, label)).body.data.scan).toMatchObject({ result: "choose", likely: [], chassis_number: right });
    expect((await scan(call, id, label, { chassis_number: frame(234568, "TS123") })).status).toBe(422);
    const added = (await scan(call, id, label, { chassis_number: right })).body.data;
    expect(added.scan.result).toBe("added");
    // By the engine number too, which then is known
    const engine = (await scan(call, id, E1, { chassis_number: frame(33) })).body.data;
    expect(engine.scan.result).toBe("added");
    expect(stateOf(engine.note)).toEqual([
      [frame(900), "E3X4E-0777777", false, ["chassis_number", "engine_number"]],
      [right, null, true, []],
      [frame(33), "E3X4E-0200001", true, []],
    ]);
  });

  it("asks before a frame number is a new bike when one received by its engine number looks like it", async () => {
    const call = await callerFor();
    const { id, bikes } = await photoNote(call, [[frame(17), "E3X4E-0200001"]]);
    await scan(call, id, E1);
    const asked = (await scan(call, id, frame(11))).body.data;
    expect(asked.scan).toMatchObject({ result: "choose", field: "chassis_number", number: frame(11), exact: false, likely: bikes });
    const same = (await scan(call, id, frame(11), { bike_id: bikes[0] })).body.data;
    expect(stateOf(same.note)).toEqual([[frame(11), "E3X4E-0200001", true, []]]);
    // A new bike after all
    const other = (await scan(call, id, frame(12), { chassis_number: frame(12) })).body.data;
    expect(other.scan.result).toBe("added");
  });

  it("takes codes with characters added to them, and confirms a frame number compared by hand", async () => {
    const call = await callerFor();
    const { id, bikes } = await photoNote(call, [[frame(1), null], [frame(2), "E3X4E-0200003"], [frame(3), null]]);
    expect((await scan(call, id, `TH${frame(1)}-7`)).body.data.scan).toEqual({ result: "received", bike_id: bikes[0] });
    expect((await scan(call, id, `LOT9 ${E3}/K7`)).body.data.scan).toEqual({ result: "received", bike_id: bikes[1] });
    const byHand = await call("PUT", `/bike-receivings/${id}/bikes/${bikes[2]}/received`, { received: true });
    expect(byHand.body.data.bikes.map((b: any) => b.unsure)).toEqual([[], ["chassis_number"], []]);
  });

  it("receives every bike at once, and pairs numbers the photo got wrong by itself", async () => {
    const call = await callerFor();
    // On the paper these are 1, 500 and 800. The photo said 3, 500 and 700.
    const id = await openNote(call, [frame(3), frame(500), frame(700)]);
    const [three, , seven] = (await call("GET", `/bike-receivings/${id}`)).body.data.bikes;
    await call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: three.id, color: "RED", model_version: "XY1200" }] });

    const odd = await scan(call, id, frame(1));
    expect(odd.body.data.scan.result).toBe("added");
    const one = odd.body.data.note.bikes[3];
    expect(one).toMatchObject({ chassis_number: frame(1), on_document: false, looks_like: three.id });
    // It counts as one of the three, not as a fourth
    expect(odd.body.data.note.counts).toEqual({ received: 3, compared: 1, on_paper: 3, missing: 0, extra: 0 });

    await scan(call, id, frame(500));
    await scan(call, id, frame(800));
    const last = (await scan(call, id, frame(123456))).body.data.note;
    expect(last.counts).toEqual({ received: 4, compared: 4, on_paper: 3, missing: 0, extra: 1 });
    // The upper barcode alone can't add a bike
    expect((await scan(call, id, "26TS1230234567C")).body.data.scan).toEqual({
      result: "choose",
      field: "chassis_number",
      number: "TS123…234567",
      exact: false,
      likely: [],
      chassis_number: null,
    });

    // Nothing is taken for granted: staff say so when they submit, or one bike would enter stock under two numbers
    expect((await call("POST", `/bike-receivings/${id}/submit`, {})).body.error).toContain("รถที่สแกน 3 คัน");
    const eight = last.bikes.find((b: any) => b.chassis_number === frame(800));
    const on_paper = [
      { id: one.id, paper_id: three.id },
      { id: eight.id, paper_id: seven.id },
    ];
    const not_on_paper = [last.bikes.find((b: any) => b.chassis_number === frame(123456)).id];
    const twice = await call("POST", `/bike-receivings/${id}/submit`, { on_paper: [on_paper[0], { id: eight.id, paper_id: three.id }], not_on_paper });
    expect(twice.status).toBe(409);
    const sent = await call("POST", `/bike-receivings/${id}/submit`, { on_paper, not_on_paper });
    expect(sent.status).toBe(200);
    expect(sent.body.data.counts).toEqual({ received: 4, compared: 4, on_paper: 3, missing: 0, extra: 1 });
    expect(
      sent.body.data.bikes.map((b: any) => [b.chassis_number, b.on_document, b.model, b.model_version, b.color, b.looks_like])
    ).toEqual([
      [frame(1), true, "TESTER 125", "XY1200", "RED", null],
      [frame(500), true, "TESTER 125", null, null, null],
      [frame(800), true, "TESTER 125", null, null, null],
      // No model: the bikes on the paper are of two SKUs, and it is not said which this one is
      [frame(123456), false, null, null, null, null],
    ]);
  });

  it("receives both a scanned bike and the one on the paper whose number is nearly the same, when staff say that they are two", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(3)]);
    const { scan: added, note } = (await scan(call, id, frame(1))).body.data;
    expect(note.counts).toEqual({ received: 1, compared: 1, on_paper: 1, missing: 0, extra: 0 });
    const sent = await call("POST", `/bike-receivings/${id}/submit`, { not_on_paper: [added.bike_id] });
    expect(sent.body.data.counts).toEqual({ received: 2, compared: 1, on_paper: 1, missing: 0, extra: 1 });
  });

  it("takes a bike the photo left out as on the paper when staff say so", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1)], { expected_count: 2 });
    await scan(call, id, frame(1));
    const note = (await scan(call, id, frame(900))).body.data.note;
    expect(note.counts).toEqual({ received: 2, compared: 2, on_paper: 2, missing: 1, extra: 1 });
    const sent = await call("POST", `/bike-receivings/${id}/submit`, { on_paper: [{ id: note.bikes[1].id, paper_id: null }] });
    expect(sent.body.data.counts).toEqual({ received: 2, compared: 2, on_paper: 2, missing: 0, extra: 0 });
  });

  it("joins a corrected or typed number with the bike that was scanned already", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1), frame(2)]);
    await scan(call, id, frame(123456));
    const note = (await scan(call, id, frame(654321))).body.data.note;
    // Corrected on the list of the paper
    const fixed = await call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: note.bikes[0].id, chassis_number: frame(123456) }] });
    expect(fixed.body.data.counts).toEqual({ received: 3, compared: 2, on_paper: 2, missing: 0, extra: 1 });
    // Typed as one the photo left out
    const typed = await call("POST", `/bike-receivings/${id}/bikes`, { chassis_number: frame(654321) });
    expect(typed.body.data.counts).toEqual({ received: 3, compared: 2, on_paper: 3, missing: 0, extra: 0 });
    expect(typed.body.data.bikes).toHaveLength(3);
    expect((await call("POST", `/bike-receivings/${id}/bikes`, { chassis_number: frame(654321) })).status).toBe(409);
  });

  it("forgets a scan that is taken back when the bike is not on the paper", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1)]);
    const note = (await scan(call, id, frame(900))).body.data.note;
    const after = await call("PUT", `/bike-receivings/${id}/bikes/${note.bikes[1].id}/received`, { received: false });
    expect(after.body.data.bikes.map((b: any) => b.chassis_number)).toEqual([frame(1)]);
  });

  it("works without a list, and refuses barcodes of other things", async () => {
    const call = await callerFor();
    const id = await openNote(call);
    expect((await scan(call, id, frame(1))).body.data.scan.result).toBe("added");
    expect((await scan(call, id, "8850999320014")).status).toBe(422);
  });

  it("ticks a bike off once when two phones scan it at the same moment", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1), frame(2)]);
    const results = await parallel(6, () => scan(call, id, frame(1)));
    const outcomes = results.map((r) => r.body.data.scan.result).sort();
    expect(outcomes).toEqual(["already", "already", "already", "already", "already", "received"]);

    const open = await openNote(call);
    const added = await parallel(4, () => scan(call, open, frame(77)));
    expect(added.map((r) => r.body.data.scan.result).filter((r) => r === "added")).toHaveLength(1);
  });

  it("refuses a bike that is in stock or on another open note", async () => {
    const call = await callerFor();
    await factories.createMotorcycle({ chassisNumber: frame(1) });
    await openNote(call, [frame(2)]);
    const id = await openNote(call);
    expect((await scan(call, id, frame(1))).body.error).toContain("อยู่ในสต็อกแล้ว");
    expect((await scan(call, id, frame(2))).body.error).toContain("GRN-20261225-001");
  });

  it("lets staff tick off and take back by hand, but not once submitted", async () => {
    const call = await staffCaller();
    const id = await openNote(call, [frame(1), frame(2)]);
    const [bike] = (await call("GET", `/bike-receivings/${id}`)).body.data.bikes;
    const path = `/bike-receivings/${id}/bikes/${bike.id}/received`;
    expect(received((await call("PUT", path, { received: true })).body.data)).toEqual([frame(1)]);
    expect(received((await call("PUT", path, { received: false })).body.data)).toEqual([]);
    await call("PUT", path, { received: true });
    expect((await call("POST", `/bike-receivings/${id}/submit`, {})).status).toBe(200);
    expect((await call("PUT", path, { received: false })).status).toBe(409);
    expect((await scan(call, id, frame(2))).status).toBe(409);
  });

  it("counts bikes the paper promises but the list lacks as missing", async () => {
    const call = await callerFor();
    const id = await openNote(call, [], { expected_count: 3 });
    await scan(call, id, frame(1));
    expect((await call("POST", `/bike-receivings/${id}/submit`, {})).body.error).toContain("2 คัน");
  });

  it("brings only the bikes that came into stock, and a missing one can come with the next truck", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1), frame(2)]);
    const [, two] = (await call("GET", `/bike-receivings/${id}`)).body.data.bikes;
    await call("PUT", `/bike-receivings/${id}/bikes/${two.id}/missing`, { missing: true });
    const sent = (await call("POST", `/bike-receivings/${id}/submit`, { accept_missing: true })).body.data;
    expect((await call("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at })).status).toBe(200);
    expect((await testPrisma.motorcycle.findMany()).map((m) => m.chassisNumber)).toEqual([frame(1)]);

    const next = await openNote(call);
    expect((await scan(call, next, frame(2))).body.data.scan.result).toBe("added");
    // Its name is known from the bike of the same model
    expect((await call("GET", `/bike-receivings/${next}`)).body.data.bikes[0].model).toBe("TESTER 125");
  });

  it("keeps an engine number that was only read from a photo out of stock", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1), frame(2)]);
    const [read, typed] = (await call("GET", `/bike-receivings/${id}`)).body.data.bikes;
    await testPrisma.deliveryNoteBike.update({ where: { id: read.id }, data: { engineNumber: "E00AA-000001", unsure: ["engine_number"] } });
    await call("PATCH", `/bike-receivings/${id}/bikes`, {
      bikes: [{ id: typed.id, engine_number: "E00AA-000002" }],
    });
    await scan(call, id, frame(1));
    await scan(call, id, frame(2));
    const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    expect((await call("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at })).status).toBe(200);
    const stock = await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } });
    expect(stock.map((m) => m.engineNumber)).toEqual([null, "E00AA-000002"]);
  });

  it("completes a bike from others of its model, but never picks between two SKUs", async () => {
    const call = await callerFor();
    const add = async (id: string, body: object) =>
      (await call("POST", `/bike-receivings/${id}/bikes`, body)).body.data.bikes.at(-1);
    const id = await openNote(call);
    await add(id, { chassis_number: frame(1), model: "TESTER 125", model_version: "XY1200" });
    // Like the other bikes on the paper
    expect(await add(id, { chassis_number: frame(2) })).toMatchObject({ model: "TESTER 125", model_version: "XY1200" });

    // Like the one in stock, unless the paper says another SKU
    await factories.createMotorcycle({ chassisNumber: frame(50), model: "TESTER 125 STD", modelVersion: "XY1200" });
    expect(await add(id, { chassis_number: frame(3) })).toMatchObject({ model: "TESTER 125 STD", model_version: "XY1200" });
    expect(await add(id, { chassis_number: frame(4), model: "TESTER 125 S", model_version: "XY1300" })).toMatchObject({
      model: "TESTER 125 S",
      model_version: "XY1300",
    });
    await factories.createMotorcycle({ chassisNumber: frame(51), model: "TESTER 125 S", modelVersion: "XY1300" });
    expect((await add(id, { chassis_number: frame(5) })).model_version).toBeNull();
  });

  it("receives bikes of another maker, whose brand the manager can change", async () => {
    const call = await callerFor();
    const id = await openNote(call);
    await scan(call, id, "MLHXY1234T5000001");
    await scan(call, id, "ZZZAB12C111000001");
    const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    expect(sent.bikes.map((b: any) => b.brand)).toEqual(["Honda", "Yamaha"]);
    const more = { model: "TESTER" };
    const done = await call("POST", `/bike-receivings/${id}/approve`, {
      expected_updated_at: sent.updated_at,
      bikes: [{ id: sent.bikes[0].id, ...more }, { id: sent.bikes[1].id, brand: "Kawasaki", ...more }],
    });
    expect(done.body.data.bikes.map((b: any) => b.brand)).toEqual(["Honda", "Kawasaki"]);
  });

  it("lists notes by how far they are", async () => {
    const call = await callerFor();
    const scanning = await openNote(call, [frame(1), frame(2)]);
    await scan(call, scanning, frame(1));
    const waiting = await openNote(call, [frame(3)]);
    await scan(call, waiting, frame(3));
    await call("POST", `/bike-receivings/${waiting}/submit`, {});
    const list = async (query: string) =>
      (await call("GET", `/delivery-notes?goods=motorcycle&${query}`)).body.data.map((n: any) => [n.id, n.bike_progress]);
    expect(await list("stage=receiving")).toEqual([[scanning, { listed: 2, received: 1, invoiced: 0 }]]);
    expect(await list("stage=submitted")).toEqual([[waiting, { listed: 1, received: 1, invoiced: 0 }]]);
    expect((await call("GET", "/delivery-notes?goods=parts")).body.data).toEqual([]);
  });

  it("sends a note back with a reason, and refuses an approval of something that changed", async () => {
    const staff = await staffCaller();
    const manager = await managerCaller();
    const id = await openNote(staff, [frame(1)]);
    await scan(staff, id, frame(1));
    const sent = (await staff("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    expect((await staff("POST", `/bike-receivings/${id}/return`, { reason: "x" })).status).toBe(403);
    const back = await manager("POST", `/bike-receivings/${id}/return`, { reason: "ดูรอยที่ฝาข้าง" });
    expect(back.body.data).toMatchObject({ stage: "receiving", return_reason: "ดูรอยที่ฝาข้าง" });

    const extra = (await scan(staff, id, frame(2))).body.data.scan.bike_id;
    expect((await staff("POST", `/bike-receivings/${id}/submit`, { not_on_paper: [extra] })).status).toBe(200);
    const bikes = [{ id: sent.bikes[0].id, model: "TESTER" }];
    const late = await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at, bikes });
    expect(late.status).toBe(409);
    expect(late.body.error).toContain("ถูกแก้ไข");
    expect(await testPrisma.motorcycle.count()).toBe(0);
  });

  it("keeps a photo that can't be read, and shows it only to those who may see receiving", async () => {
    const call = await callerFor();
    const id = await openNote(call, [], {}, false);
    const form = new FormData();
    form.append("file", new Blob([PNG], { type: "image/png" }), "note.png");
    const res = await fetch(`${TEST_API_URL}/api/v1/bike-receivings/${id}/files`, {
      method: "POST",
      headers: createAuthHeader(call.token),
      body: form,
    });
    expect(res.status).toBe(201);
    const { data } = (await res.json()) as any;
    expect(data.read).toMatchObject({ added: 0 });
    expect(data.read.problem).toBeTruthy();
    expect(data.note.files).toHaveLength(1);

    const url = `${TEST_API_URL}/api/v1/bike-receivings/${id}/files/${data.note.files[0].id}`;
    expect((await fetch(url, { headers: createAuthHeader(call.token) })).headers.get("content-type")).toContain("image/png");
    const outsider = await callerFor("sales.view");
    expect((await fetch(url, { headers: createAuthHeader(outsider.token) })).status).toBe(403);
    const other = await openNote(call);
    expect((await call("GET", `/bike-receivings/${other}/files/${data.note.files[0].id}`)).status).toBe(404);
  });

  it("does not mix with notes entered from a document", async () => {
    const call = await callerFor();
    const id = await openNote(call, [frame(1)]);
    expect((await call("PATCH", `/delivery-notes/${id}`, { status: "verified" })).status).toBe(409);
    const old = await call("POST", "/delivery-notes", {
      supplier_name: "Test Supplier",
      received_date: "2026-12-25",
      document_type: "parts",
      items: [{ item_type: "part", description: "Bolt", part_number: "T-1", quantity: 1, list_price: 10 }],
    });
    expect((await call("GET", `/bike-receivings/${old.body.data.id}`)).status).toBe(404);

    const bikes = await call("GET", "/delivery-notes?goods=motorcycle");
    expect(bikes.body.data).toHaveLength(1);
    expect(bikes.body.data[0]).toMatchObject({ id, bike_scan: true, bike_progress: { listed: 1, received: 0, invoiced: 0 } });
    expect((await call("GET", "/delivery-notes?goods=parts")).body.data.map((n: any) => n.id)).toEqual([old.body.data.id]);
    expect((await call("GET", `/delivery-notes?search=${frame(1)}`)).body.total).toBe(1);
  });

  it("refuses the same delivery note twice", async () => {
    const call = await callerFor();
    const id = await openNote(call, [], { supplier_doc_number: "DN-9" });
    const again = { supplier_name: "Test Supplier", received_date: "2026-12-26", supplier_doc_number: "DN-9" };
    expect((await call("POST", "/bike-receivings", again)).status).toBe(409);
    await call("POST", `/bike-receivings/${id}/cancel`);
    expect((await call("POST", "/bike-receivings", again)).status).toBe(201);
  });
});

describe("Bikes received without an engine number", () => {
  async function stockBike() {
    return testPrisma.motorcycle.create({
      data: { model: "TESTER", year: 2026, color: "ดำ", chassisNumber: frame(1), sellingPrice: 50000 },
    });
  }

  it("can't be sold until it is filled in, which staff may do", async () => {
    const admin = await callerFor();
    const staff = await staffCaller();
    const bike = await stockBike();
    const customer = await factories.createCustomer();
    const sale = {
      invoice_customer_id: customer.id,
      buyer_customer_id: customer.id,
      motorcycle_id: bike.id,
      total_price: 50000,
      down_payment: 0,
      payment_method: "installment",
    };
    const refused = await admin("POST", "/sales", sale);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("เลขเครื่องยนต์");
    expect((await testPrisma.motorcycle.findUniqueOrThrow({ where: { id: bike.id } })).status).toBe("in_stock");

    expect((await staff("PATCH", `/motorcycles/${bike.id}`, { engine_number: "E00AA-000001" })).status).toBe(200);
    // From now on it is on record: only an admin changes it
    expect((await staff("PATCH", `/motorcycles/${bike.id}`, { engine_number: "E00AA-000002" })).status).toBe(403);
    expect((await admin("POST", "/sales", sale)).status).toBe(201);
  });
});
