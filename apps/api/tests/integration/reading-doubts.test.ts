import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { factories } from "../factories";
import { createAuthHeader, generateToken, makeRequest, TEST_API_URL } from "../helpers";
import { kindsInStock } from "../../src/modules/grn/index";
import { drawDeliveryNote, type PrintedBike } from "../paper";
import { testPrisma } from "../setup";

/* eslint-disable @typescript-eslint/no-explicit-any */

type Caller = Awaited<ReturnType<typeof callerFor>>;

async function callerFor(...permissions: string[]) {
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

async function openNote(call: Caller) {
  const res = await call("POST", "/bike-receivings", { supplier_name: "Test Supplier", received_date: "2026-12-27" });
  return res.body.data.id as string;
}

async function photograph(call: Caller, id: string, photo: Buffer) {
  const form = new FormData();
  form.append("file", new Blob([photo], { type: "image/jpeg" }), "note.jpg");
  const res = await fetch(`${TEST_API_URL}/api/v1/bike-receivings/${id}/files`, { method: "POST", headers: createAuthHeader(call.token), body: form });
  expect(res.status).toBe(201);
  return ((await res.json()) as any).data as { note: any; read: any };
}

const doubts = (note: any) => note.bikes.map((b: any) => b.doubtful);
const START = "MLETS123111";
const printed = (n: number, code = "TS1200010A", color = "ดำ"): PrintedBike => ({
  code, color, frame: `${START}23456${n}`, engine: `T35NE-01234${n}`,
});
const inStock = (n: number, extra: object = {}) =>
  factories.createMotorcycle({
    chassisNumber: `${START}10000${n}`, engineNumber: `T35NE-00100${n}`, modelVersion: "TS1200", modelCode: "010A", color: "ดำ", ...extra,
  });

const noReader = spawnSync("tesseract", ["--version"]).status !== 0;

describe("A photographed delivery note", () => {
  it.skipIf(noReader)(
    "asks about a new model for one bike, with a picture of what is on the paper",
    async () => {
      const call = await callerFor();
      const id = await openNote(call);
      const { note, read } = await photograph(call, id, await drawDeliveryNote([printed(1), printed(2), printed(3, "TS1200010B", "แดง")]));
      expect(read).toMatchObject({ added: 3, problem: null });
      expect(note).toMatchObject({ expected_count: 3, unread: [] });
      expect(note.bikes.map((b: any) => [b.chassis_number, b.engine_number, b.model_version, b.model_code])).toEqual([
        [printed(1).frame, printed(1).engine, "TS1200", "010A"],
        [printed(2).frame, printed(2).engine, "TS1200", "010A"],
        [printed(3).frame, printed(3).engine, "TS1200", "010B"],
      ]);
      expect(doubts(note)).toEqual([["chassis_number", "engine_number", "model_version"], [], []]);

      // The page is one file; the picture of its table is only for looking at a cell
      expect(note.files).toHaveLength(1);
      const { file, place, ratio } = note.bikes[1].printed;
      expect(file).not.toBe(note.files[0].id);
      expect(ratio).toBeGreaterThan(1);
      expect(Object.keys(place).sort()).toEqual(["chassis_number", "color", "engine_number", "product_code"]);
      expect(place.engine_number.left).toBeGreaterThan(place.chassis_number.left);
      expect(place.chassis_number.top).toBeGreaterThan(note.bikes[0].printed.place.chassis_number.top);
      const url = `${TEST_API_URL}/api/v1/bike-receivings/${id}/files/${file}`;
      expect((await fetch(url, { headers: createAuthHeader(call.token) })).headers.get("content-type")).toContain("image/jpeg");
      const outsider = await callerFor("sales.view");
      expect((await fetch(url, { headers: createAuthHeader(outsider.token) })).status).toBe(403);

      // Each answer settles its own field
      const [first] = note.bikes;
      const answered = await call("PATCH", `/bike-receivings/${id}/bikes`, {
        bikes: [{ id: first.id, chassis_number: first.chassis_number, model_version: "TS1200", model_code: "010A" }],
      });
      expect(doubts(answered.body.data)).toEqual([["engine_number"], [], []]);
    },
    60_000
  );

  it.skipIf(noReader)(
    "asks nothing about models the shop has had, and brings clear engine numbers into stock",
    async () => {
      await inStock(1);
      await inStock(2, { modelCode: "010B", color: "แดง" });
      const call = await callerFor();
      const id = await openNote(call);
      const bikes = [printed(1), printed(2, "TS1200010B", "แดง")];
      const { note } = await photograph(call, id, await drawDeliveryNote(bikes));
      expect(doubts(note)).toEqual([[], []]);
      // Nobody has compared the frame numbers yet: the label does that
      expect(note.bikes[0].unsure).toContain("chassis_number");

      let last: any = note;
      for (const b of bikes) last = (await call("POST", `/bike-receivings/${id}/scan`, { code: b.frame, method: "camera" })).body.data.note;
      expect(last.bikes.map((b: any) => b.unsure.includes("chassis_number"))).toEqual([false, false]);
      const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
      const approved = await call("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at });
      expect(approved.status).toBe(200);
      expect(approved.body.data.bikes[0].printed).toBeNull();
      const stock = await testPrisma.motorcycle.findMany({ where: { chassisNumber: { in: bikes.map((b) => b.frame) } }, orderBy: { chassisNumber: "asc" } });
      expect(stock.map((m) => m.engineNumber)).toEqual(bikes.map((b) => b.engine));
    },
    60_000
  );
});

describe("What was read from a photo", () => {
  const seen = (n: number, engine = `E3SNE-01234${n}`, version: string | null = "TSS500") => ({
    chassis_number: `MLETS56711123456${n}`, engine_number: engine, model_version: version, model_code: "010A", color: "ดำ",
  });
  /** A note as it is after a photo with three bikes of a model the shop doesn't know */
  async function readNote(call: Caller, readings = [1, 2, 3].map((n) => Array.from({ length: 5 }, () => seen(n)))) {
    const id = await openNote(call);
    const page = await testPrisma.receivingFile.create({ data: { deliveryNoteId: id, fileName: "none.jpg", mimeType: "image/jpeg" } });
    await testPrisma.receivingFile.create({
      data: {
        deliveryNoteId: id, madeFromId: page.id, fileName: "none-t.jpg", mimeType: "image/jpeg",
        unread: { ratio: 4, lines: [{ chassis_number: { left: 0.4, top: 0.1, width: 0.3, height: 0.1 } }] },
      },
    });
    for (const [i, reading] of readings.entries()) {
      const { chassis_number, engine_number, model_version, model_code, color } = reading[0]!;
      await testPrisma.deliveryNoteBike.create({
        data: {
          deliveryNoteId: id, sortOrder: i, onDocument: true, chassisNumber: chassis_number, engineNumber: engine_number, modelVersion: model_version,
          modelCode: model_code, color, unsure: ["chassis_number", "engine_number", "model_version", "model_code", "color"],
          doubtful: i === 0 ? ["chassis_number", "engine_number", "model_version"] : [],
          reading: { first: reading[0], seen: reading, file: page.id, ratio: 4, place: {} },
        },
      });
    }
    return id;
  }
  const show = async (call: Caller, id: string) => (await call("GET", `/bike-receivings/${id}`)).body.data;

  it("uses a correction of one bike for the others of its model", async () => {
    const call = await callerFor();
    const id = await readNote(call);
    const [first] = (await show(call, id)).bikes;
    const patch = (changes: object) => call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: first.id, ...changes }] });
    await patch({ chassis_number: first.chassis_number });
    await patch({ model_version: "TS5500", model_code: "010A" });
    const note = (await patch({ engine_number: "E35NE-012341" })).body.data;
    expect(note.bikes.map((b: any) => [b.model_version, b.engine_number])).toEqual([1, 2, 3].map((n) => ["TS5500", `E35NE-01234${n}`]));
    expect(doubts(note)).toEqual([[], [], []]);
  });

  it("goes on asking what nobody has answered, whatever is settled about other bikes", async () => {
    const call = await callerFor();
    await inStock(1, { chassisNumber: "MLETS567111000001", engineNumber: "E35NE-000001", modelVersion: "TS5500" });
    // The start of the first frame number could not be read: it is a guess from the serial number behind it
    const wide = { ...seen(1), chassis_number: "", frame_text: "MLETS5Z671111234561" };
    const id = await readNote(call, [[{ ...seen(1), chassis_number: "MLETS5Z6711112345" }, wide, wide, wide], Array.from({ length: 5 }, () => seen(2))]);
    const [, second] = (await show(call, id)).bikes;
    const note = (await call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: second.id, engine_number: "E35NE-012342" }] })).body.data;
    expect(note.bikes[0].doubtful).toContain("chassis_number");
    expect((await call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: second.id, color: "ขาว" }] })).body.data.bikes[0].doubtful).toEqual(note.bikes[0].doubtful);
  });

  it("learns from the label of a scanned bike too, and takes nothing back that staff typed", async () => {
    const call = await callerFor();
    const id = await readNote(call);
    const [, second] = (await show(call, id)).bikes;
    await call("PATCH", `/bike-receivings/${id}/bikes`, { bikes: [{ id: second.id, color: "เงิน" }] });
    // A label with the engine number: it is of the first bike, whose number was read wrongly
    const asked = await call("POST", `/bike-receivings/${id}/scan`, { code: "E35NE012341", method: "camera" });
    expect(asked.body.data.scan).toMatchObject({ result: "choose", exact: false });
    const [first] = (await show(call, id)).bikes;
    await call("POST", `/bike-receivings/${id}/scan`, { code: "E35NE012341", method: "camera", bike_id: first.id });
    const scanned = (await call("POST", `/bike-receivings/${id}/scan`, { code: first.chassis_number, method: "camera" })).body.data.note;
    expect(scanned.bikes.map((b: any) => b.engine_number)).toEqual([1, 2, 3].map((n) => `E35NE-01234${n}`));
    expect(scanned.bikes.map((b: any) => b.color)).toEqual(["ดำ", "เงิน", "ดำ"]);
    expect(doubts(scanned)).toEqual([["model_version"], [], []]);
  });

  it("keeps an engine number that was not read clearly out of stock, and changes nothing behind the manager's back", async () => {
    const call = await callerFor();
    const unclear = [seen(2), seen(2, "E3SNE-012347"), seen(2, "E3SNE-012347"), seen(2)];
    const id = await readNote(call, [Array.from({ length: 5 }, () => seen(1)), unclear]);
    const bikes = (await show(call, id)).bikes;
    await call("PATCH", `/bike-receivings/${id}/bikes`, {
      bikes: [{ id: bikes[0].id, chassis_number: bikes[0].chassis_number, engine_number: "E35NE-012341", model_version: "TS5500", model_code: "010A" }],
    });
    for (const b of bikes) await call("POST", `/bike-receivings/${id}/scan`, { code: b.chassis_number, method: "camera" });
    const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    expect(doubts(sent)).toEqual([[], ["engine_number"]]);
    expect(sent.unread).toEqual([]);
    const approve = await call("POST", `/bike-receivings/${id}/approve`, {
      expected_updated_at: sent.updated_at, bikes: [{ id: bikes[0].id, engine_number: "E99NE-012341" }],
    });
    expect(approve.status).toBe(200);
    const stock = await testPrisma.motorcycle.findMany({ orderBy: { chassisNumber: "asc" } });
    expect(stock.map((m) => [m.engineNumber, m.modelVersion])).toEqual([["E99NE-012341", "TS5500"], [null, "TS5500"]]);
  });

  it("learns nothing from a new model that entered stock with the question about it left open", async () => {
    const call = await callerFor();
    const enter = async (id: string) => {
      const sent = (await call("POST", `/bike-receivings/${id}/submit`, {})).body.data;
      expect((await call("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at })).status).toBe(200);
      return kindsInStock(testPrisma);
    };
    expect(await enter(await readNote(call, [[1], [2]].map(([n]) => Array.from({ length: 5 }, () => seen(n!)))))).toEqual([]);
    expect(await testPrisma.motorcycle.count()).toBe(2);

    // The next truck has the same model, and this time someone answers
    const id = await readNote(call, [3, 4].map((n) => Array.from({ length: 5 }, () => seen(n))));
    const [first] = (await show(call, id)).bikes;
    await call("PATCH", `/bike-receivings/${id}/bikes`, {
      bikes: [{ id: first.id, chassis_number: first.chassis_number, engine_number: "E35NE-012343", model_version: "TS5500", model_code: "010A" }],
    });
    expect((await enter(id)).map((k) => [k.start, k.version, k.engine?.prefix])).toEqual([["MLETS567111", "TS5500", "E35NE"]]);
  });

  it("shows a line that could not be read until the list is complete", async () => {
    const call = await callerFor();
    const id = await readNote(call);
    expect((await show(call, id)).unread).toEqual([]); // nobody said how many there are
    const note = (await call("PATCH", `/bike-receivings/${id}`, { expected_count: 4 })).body.data;
    expect(note.unread).toEqual([{ file: expect.any(String), ratio: 4, place: { chassis_number: expect.any(Object) } }]);
    expect(note.files).toHaveLength(1);
    const added = (await call("POST", `/bike-receivings/${id}/bikes`, { chassis_number: "MLETS567111234564" })).body.data;
    expect(added.unread).toEqual([]);
    expect(added.counts).toMatchObject({ on_paper: 4 });
  });
});
