import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { createAuthHeader, generateToken, makeRequest, parallel, PNG, TEST_API_URL } from "../helpers";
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

const frame = (n: number) => `MLEAB456111${String(n).padStart(6, "0")}`;

/** A phone's photo: large, lying on its side, and saying where it was taken */
let phonePhoto: Buffer;
beforeAll(async () => {
  phonePhoto = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#dddddd" } })
    .jpeg()
    .withExif({ IFD0: { Make: "TestPhone" }, IFD3: { GPSLatitudeRef: "N", GPSLatitude: "13/1 45/1 0/1" } })
    .withMetadata({ orientation: 6 })
    .toBuffer();
});

/** An open note with bikes on its list, the first `received` of them scanned */
async function noteWith(call: Caller, count: number, received = count) {
  const opened = await call("POST", "/bike-receivings", { supplier_name: "Test Supplier", received_date: "2026-12-25" });
  const id = opened.body.data.id as string;
  let note = opened.body.data;
  await factories.photographNote(id);
  for (let n = 1; n <= count; n++) {
    note = (await call("POST", `/bike-receivings/${id}/bikes`, { chassis_number: frame(n), model: "TESTER 125" })).body.data;
  }
  for (let n = 1; n <= received; n++) {
    note = (await call("POST", `/bike-receivings/${id}/scan`, { code: frame(n), method: "camera" })).body.data.note;
  }
  return { id, bikes: note.bikes as any[] };
}

async function sendPhoto(call: Caller, id: string, bikeId: string, picture: Buffer = PNG, type = "image/png") {
  const form = new FormData();
  form.append("file", new Blob([picture], { type }), "label");
  const res = await fetch(`${TEST_API_URL}/api/v1/bike-receivings/${id}/bikes/${bikeId}/photos`, {
    method: "POST",
    headers: createAuthHeader(call.token),
    body: form,
  });
  return { status: res.status, body: (await res.json()) as any };
}
const open = (call: Caller, url: string) => fetch(`${TEST_API_URL}/api/v1${url}`, { headers: createAuthHeader(call.token) });
const stored = async () =>
  (await testPrisma.receivingFile.findMany({ where: { deliveryNoteBikeId: { not: null } } })).map((f) => f.fileName);
/** How many of them are on the disk, where the tests can look at the API's */
const folder = process.env["SECURE_UPLOAD_DIR"];
const onDisk = (names: string[], count: number) => {
  if (folder && fs.existsSync(folder)) expect(names.filter((name) => fs.existsSync(path.join(folder, name)))).toHaveLength(count);
};

describe("Pictures of a bike and its label", () => {
  it("keeps one with its bike, small, upright and without where it was taken", async () => {
    const call = await callerFor("receiving.view", "receiving.edit");
    const { id, bikes } = await noteWith(call, 2);
    const before = (await call("GET", `/bike-receivings/${id}`)).body.data;

    const sent = await sendPhoto(call, id, bikes[0].id, phonePhoto, "image/jpeg");
    expect(sent.status).toBe(201);

    const note = (await call("GET", `/bike-receivings/${id}`)).body.data;
    expect(note.bikes.map((b: any) => b.label_photos.map((p: any) => p.id))).toEqual([[sent.body.data.id], []]);
    // It is not a picture of the paper, and doesn't make the note a changed one
    expect(note.files).toHaveLength(1);
    expect(note.updated_at).toBe(before.updated_at);

    const answer = await open(call, `/bike-receivings/${id}/files/${sent.body.data.id}`);
    expect(answer.headers.get("content-type")).toContain("image/jpeg");
    const picture = Buffer.from(await answer.arrayBuffer());
    const { width, height, exif, orientation } = await sharp(picture).metadata();
    expect([width, height, exif, orientation]).toEqual([1067, 1600, undefined, undefined]);
  });

  it("takes them only from those who receive bikes, and shows them to those who may see the note or the bike", async () => {
    const staff = await callerFor("receiving.view", "receiving.edit");
    const { id, bikes } = await noteWith(staff, 1);
    const viewer = await callerFor("receiving.view");
    expect((await sendPhoto(viewer, id, bikes[0].id)).status).toBe(403);
    const { id: photo } = (await sendPhoto(staff, id, bikes[0].id)).body.data;
    expect((await open(viewer, `/bike-receivings/${id}/files/${photo}`)).status).toBe(200);
    expect((await fetch(`${TEST_API_URL}/api/v1/bike-receivings/${id}/files/${photo}`)).status).toBe(401);

    const manager = await callerFor("receiving.view", "receiving.edit", "receiving.approve");
    const sent = (await staff("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    const approved = await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at });
    const bike = approved.body.data.bikes[0].motorcycle_id;

    const stock = await callerFor("inventory.view");
    const shown = (await stock("GET", `/motorcycles/${bike}`)).body.data;
    expect(shown.receiving.label_photos.map((p: any) => p.id)).toEqual([photo]);
    expect((await open(stock, `/motorcycles/${bike}/label-photos/${photo}`)).status).toBe(200);
    expect((await open(stock, `/bike-receivings/${id}/files/${photo}`)).status).toBe(403);
    expect((await open(viewer, `/motorcycles/${bike}/label-photos/${photo}`)).status).toBe(403);
    // Only of that very bike
    const other = await factories.createMotorcycle();
    expect((await open(stock, `/motorcycles/${other.id}/label-photos/${photo}`)).status).toBe(404);
  });

  it("keeps one of a bike that nobody scanned, and brings it along when its row turns out to be a scanned bike", async () => {
    const call = await callerFor();
    const { id, bikes } = await noteWith(call, 1, 0);
    const photo = (await sendPhoto(call, id, bikes[0].id)).body.data.id;
    // The paper said 1, the label says 7
    const scanned = (await call("POST", `/bike-receivings/${id}/scan`, { code: frame(7), method: "camera" })).body.data;
    expect(scanned.note.bikes[1].looks_like).toBe(bikes[0].id);
    const sent = await call("POST", `/bike-receivings/${id}/submit`, { on_paper: [{ id: scanned.scan.bike_id, paper_id: bikes[0].id }] });
    expect(sent.body.data.bikes.map((b: any) => [b.chassis_number, b.scan_method, b.label_photos.map((p: any) => p.id)])).toEqual([
      [frame(7), "camera", [photo]],
    ]);
  });

  it("refuses what is no picture, a bike that isn't there, and more than four", async () => {
    const call = await callerFor();
    const { id, bikes } = await noteWith(call, 1);
    const [bike] = bikes;
    expect((await sendPhoto(call, id, bike.id, Buffer.from("%PDF-1.4 x"), "application/pdf")).status).toBe(400);
    // Begins like a picture, and can't be opened
    expect((await sendPhoto(call, id, bike.id, phonePhoto.subarray(0, 400), "image/jpeg")).status).toBe(400);
    expect((await sendPhoto(call, id, "nothing")).status).toBe(404);
    const other = await call("POST", "/bike-receivings", { supplier_name: "Test Supplier", received_date: "2026-12-25" });
    expect((await sendPhoto(call, other.body.data.id, bike.id)).status).toBe(404);
    expect(await stored()).toEqual([]);

    for (let i = 0; i < 4; i++) expect((await sendPhoto(call, id, bike.id)).status).toBe(201);
    const refused = await sendPhoto(call, id, bike.id);
    expect([refused.status, refused.body.error]).toEqual([409, "เก็บรูปได้คันละ 4 รูป ลบรูปเก่าก่อน"]);
    expect(await stored()).toHaveLength(4);
  });

  it("still takes a late one after the note was sent on, without getting in the way of the approval", async () => {
    const staff = await callerFor("receiving.view", "receiving.edit");
    const manager = await callerFor("receiving.view", "receiving.edit", "receiving.approve");
    const { id, bikes } = await noteWith(staff, 1);
    const sent = (await staff("POST", `/bike-receivings/${id}/submit`, {})).body.data;
    expect((await sendPhoto(staff, id, bikes[0].id)).status).toBe(201);
    // The manager approves what they saw before it came
    const approved = await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: sent.updated_at });
    expect(approved.status).toBe(200);
    expect((await sendPhoto(staff, id, bikes[0].id)).status).toBe(201);

    const { id: cancelled, bikes: gone } = await noteWithOther(staff);
    await staff("POST", `/bike-receivings/${cancelled}/cancel`);
    expect((await sendPhoto(staff, cancelled, gone[0].id)).status).toBe(409);
  });

  /** Another truck, with a bike that isn't in stock yet */
  async function noteWithOther(call: Caller) {
    const opened = await call("POST", "/bike-receivings", { supplier_name: "Test Supplier", received_date: "2026-12-25" });
    const id = opened.body.data.id as string;
    const scanned = await call("POST", `/bike-receivings/${id}/scan`, { code: frame(900), method: "camera" });
    return { id, bikes: scanned.body.data.note.bikes as any[] };
  }

  it("lets staff delete one while they scan, and the manager until the approval", async () => {
    const staff = await callerFor("receiving.view", "receiving.edit");
    const manager = await callerFor("receiving.view", "receiving.edit", "receiving.approve");
    const { id, bikes } = await noteWith(staff, 1);
    const url = `/bike-receivings/${id}/bikes/${bikes[0].id}/photos`;
    const photos: string[] = [];
    for (let i = 0; i < 3; i++) photos.push((await sendPhoto(staff, id, bikes[0].id)).body.data.id);
    const names = await stored();
    onDisk(names, 3);

    const after = await staff("DELETE", `${url}/${photos[0]}`);
    expect(after.body.data.bikes[0].label_photos.map((p: any) => p.id)).toEqual(photos.slice(1));
    onDisk(names, 2);
    expect((await staff("DELETE", `${url}/${photos[0]}`)).status).toBe(404);

    await staff("POST", `/bike-receivings/${id}/submit`, {});
    expect((await staff("DELETE", `${url}/${photos[1]}`)).status).toBe(409);
    const left = await manager("DELETE", `${url}/${photos[1]}`);
    expect(left.status).toBe(200);
    await manager("POST", `/bike-receivings/${id}/approve`, { expected_updated_at: left.body.data.updated_at });
    expect((await manager("DELETE", `${url}/${photos[2]}`)).status).toBe(409);
  });

  it("deletes them with a scan that is taken back or a bike that is taken off the list", async () => {
    const call = await callerFor();
    const { id, bikes } = await noteWith(call, 2);
    const extra = (await call("POST", `/bike-receivings/${id}/scan`, { code: frame(77), method: "camera" })).body.data.note.bikes[2];
    const all = [...bikes, extra];
    await parallel(all.length, (i) => sendPhoto(call, id, all[i].id));
    const names = await stored();
    expect(names).toHaveLength(3);

    const back = await call("PUT", `/bike-receivings/${id}/bikes/${bikes[0].id}/received`, { received: false });
    expect(back.body.data.bikes[0].label_photos).toEqual([]);
    expect(await stored()).toHaveLength(2);
    await call("PUT", `/bike-receivings/${id}/bikes/${extra.id}/received`, { received: false });
    expect(await stored()).toHaveLength(1);
    expect((await call("DELETE", `/bike-receivings/${id}/bikes/${bikes[1].id}`)).status).toBe(200);
    expect(await stored()).toEqual([]);
    onDisk(names, 0);
  });
});
