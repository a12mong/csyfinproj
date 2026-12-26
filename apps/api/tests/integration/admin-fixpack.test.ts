import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { testPrisma as prisma } from "../setup";
import { factories } from "../factories";
import { TEST_API_URL, generateToken, makeRequest, parallel, postPayment } from "../helpers";
import { DEFAULT_SHOP } from "../../src/lib/shop";
import type { User } from "@prisma/client";

const tokenOf = (user: User) => generateToken({ email: user.email, role: user.role, tv: user.tokenVersion }, user.id);
const adminToken = async () => tokenOf(await factories.createAdmin());
const errorOf = async (res: Response) => ((await res.json()) as { error: string }).error;
const signIn = (username: string, password: string) =>
  makeRequest("POST", "/api/v1/auth/login", undefined, { username, password });
/** The session cookie as a bearer token */
const cookieToken = (res: Response) => /token=([^;]+)/.exec(res.headers.getSetCookie().join(" "))![1]!;
const me = (token: string) => makeRequest("GET", "/api/v1/me", token).then((r) => r.status);

/** The newest audit row that fits; rows are written just after the answer went out */
async function auditRow(where: Record<string, unknown>) {
  for (let i = 0; i < 40; i++) {
    const row = await prisma.auditLog.findFirst({ where, orderBy: { createdAt: "desc" } });
    if (row) return row;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`no audit row ${JSON.stringify(where)}`);
}

describe("Settings", () => {
  it("refuses values outside each setting's rule and unknown keys", async () => {
    const token = await adminToken();
    const put = (key: string, value: unknown) => makeRequest("PUT", `/api/v1/settings/${key}`, token, { value });
    const bad: Array<[string, string]> = [
      ...["-1", "0", "", "29", "3651", "30.5", "9999999999", "๙๐"].map((v): [string, string] => ["audit_retention_days", v]),
      ...["-3", "0", "31", "2.5", ""].map((v): [string, string] => ["customer_erasure_lock_years", v]),
      ...["25", "abc", "1", ""].map((v): [string, string] => ["decimal_places", v]),
      ...["xx", "", "Buddhist"].map((v): [string, string] => ["date_format", v]),
      ...["ไม่ใช่ id !!", "shop", "@ab"].map((v): [string, string] => ["line_oa_basic_id", v]),
    ];
    for (const [key, value] of bad) {
      const res = await put(key, value);
      expect([key, value, res.status]).toEqual([key, value, 400]);
      expect(await errorOf(res)).toMatch(/^ค่าไม่ถูกต้อง: /);
    }
    for (const key of ["toString", "constructor", "lock.tax_invoice_number", "nothing"]) {
      expect((await put(key, "x")).status).toBe(404);
    }
    expect((await put("audit_retention_days", 90)).status).toBe(400);
    expect(await prisma.systemSetting.count({ where: { key: { in: ["toString", "constructor", "nothing"] } } })).toBe(0);
  });

  it("stores good values", async () => {
    const token = await adminToken();
    for (const [key, value, stored] of [
      ["audit_retention_days", " 030 ", "30"],
      ["customer_erasure_lock_years", "30", "30"],
      ["decimal_places", "2", "2"],
      ["date_format", "buddhist", "buddhist"],
      ["date_format", "gregorian", "gregorian"],
      ["line_oa_basic_id", "@400rbdse", "@400rbdse"],
      ["line_oa_basic_id", "", ""],
    ]) {
      const res = await makeRequest("PUT", `/api/v1/settings/${key}`, token, { value });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { data: { value: string } }).data.value).toBe(stored);
    }
  });
});

describe("Shop details", () => {
  const shop = {
    name: "ห้างหุ้นส่วนจำกัด ร้านทดสอบ",
    short_name: "หจก. ร้านทดสอบ <b>",
    branch: "สาขาที่ 00001",
    tax_id: "0-9940-00000-00-6",
    address: "1 ถนนทดสอบ\n  จังหวัดทดสอบ 10000",
    phone: "02-000-0000, 080-000-0000",
  };
  const put = (token: string, body: unknown) => makeRequest("PUT", "/api/v1/settings/shop", token, body);
  // Settings are not cleared between tests
  const forget = () => prisma.systemSetting.deleteMany({ where: { key: { startsWith: "shop_" } } });
  beforeEach(forget);
  afterAll(forget);

  it("starts with sample data and says so; only an admin changes it", async () => {
    const staff = tokenOf(await factories.createUser());
    const res = await makeRequest("GET", "/api/v1/settings/shop", staff);
    expect(((await res.json()) as any).data).toEqual({ ...DEFAULT_SHOP, sample_fields: ["name", "short_name", "tax_id", "address", "phone"] });
    expect((await put(staff, shop)).status).toBe(403);
    expect((await makeRequest("GET", "/api/v1/settings/shop")).status).toBe(401);
  });

  it("refuses what cannot go on a tax invoice", async () => {
    const token = await adminToken();
    for (const [change, error] of [
      [{ name: "  " }, "กรุณากรอกชื่อร้าน"],
      [{ address: undefined }, "กรุณากรอกที่อยู่"],
      [{ tax_id: DEFAULT_SHOP.tax_id }, "เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง"],
      [{ tax_id: "123" }, "เลขประจำตัวผู้เสียภาษีไม่ถูกต้อง"],
      [{ phone: "โทรมาได้" }, "เบอร์โทรศัพท์ไม่ถูกต้อง"],
      [{ address: "ก".repeat(301) }, "ที่อยู่ยาวเกินไป"],
    ] as const) {
      const res = await put(token, { ...shop, ...change });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toContain(error);
    }
    expect(await prisma.systemSetting.count({ where: { key: { startsWith: "shop_" } } })).toBe(0);
  });

  it("prints what was saved on tax invoices and contracts", async () => {
    const token = await adminToken();
    const saved = await put(token, shop);
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as any).data).toEqual({
      ...shop,
      tax_id: "0994000000006",
      address: "1 ถนนทดสอบ จังหวัดทดสอบ 10000",
      sample_fields: [],
    });
    await auditRow({ entity: "settings", summary: "แก้ไขข้อมูลร้าน" });

    const { contract } = await factories.createContractDeal(token);
    const paid = (await (await postPayment(token, { contract_id: contract.id, amount: 2500 })).json()) as any;
    await makeRequest("PATCH", `/api/v1/payments/${paid.data.id}/verify`, token, { verified: true });
    const invoice = await prisma.taxInvoice.findFirstOrThrow();
    const html = async (path: string) => (await makeRequest("GET", `/api/v1${path}`, token)).text();
    const paper = await html(`/payments/invoices/${invoice.id}/print`);
    for (const text of [`${shop.name} (สาขาที่ 00001)`, "0994000000006", "1 ถนนทดสอบ จังหวัดทดสอบ 10000", shop.phone, "ผู้มีอำนาจลงนาม หจก. ร้านทดสอบ &lt;b&gt;"]) {
      expect(paper).toContain(text);
    }
    const full = await html(`/contracts/${contract.id}/print/full`);
    const cover = await html(`/contracts/${contract.id}/print/cover`);
    expect(full).toContain("สำนักงานตั้งอยู่เลขที่ 1 ถนนทดสอบ จังหวัดทดสอบ 10000");
    for (const page of [paper, full, cover]) {
      expect(page).toContain(shop.name);
      expect(page).not.toContain("ประเสริฐยนต์");
      expect(page).not.toContain("ข้อมูลตัวอย่าง");
    }
  });
});

describe("Passwords and sessions", () => {
  it("ends the open session when an admin resets the password", async () => {
    const token = await adminToken();
    const user = await factories.createUser({ username: "reset-me" });
    const session = cookieToken(await signIn("reset-me", "Test1234!"));
    expect(await me(session)).toBe(200);

    const path = `/api/v1/users/${user.id}/reset-password`;
    for (const newPassword of ["short", "        "]) {
      const res = await makeRequest("PATCH", path, token, { newPassword });
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toMatch(/^รหัสผ่านใหม่: ต้อง/);
    }
    expect(await me(session)).toBe(200);

    expect((await makeRequest("PATCH", path, token, { newPassword: "Another1234" })).status).toBe(200);
    expect(await me(session)).toBe(401);
    expect((await signIn("reset-me", "Test1234!")).status).toBe(401);
    // Signed in right after the reset, within the same second
    expect(await me(cookieToken(await signIn("reset-me", "Another1234")))).toBe(200);
  });

  it("lets a user change their own password and keeps only that session", async () => {
    await factories.createUser({ username: "changer", role: "viewer" });
    const here = cookieToken(await signIn("changer", "Test1234!"));
    const elsewhere = cookieToken(await signIn("changer", "Test1234!"));
    const change = (current_password: string, new_password: string, token?: string) =>
      makeRequest("POST", "/api/v1/auth/change-password", token, { current_password, new_password });

    expect((await change("Test1234!", "Brandnew123")).status).toBe(401);
    const wrong = await change("nope", "Brandnew123", here);
    expect(wrong.status).toBe(400);
    expect(await errorOf(wrong)).toBe("รหัสผ่านปัจจุบันไม่ถูกต้อง");
    expect((await change("Test1234!", "1234567", here)).status).toBe(400);
    expect((await change("Test1234!", "          ", here)).status).toBe(400);
    expect(await me(here)).toBe(200);

    const done = await change("Test1234!", "Brandnew123", here);
    expect(done.status).toBe(200);
    expect(await me(cookieToken(done))).toBe(200);
    expect(await me(here)).toBe(401);
    expect(await me(elsewhere)).toBe(401);
    expect((await signIn("changer", "Test1234!")).status).toBe(401);
    expect((await signIn("changer", "Brandnew123")).status).toBe(200);

    const row = await auditRow({ summary: "เปลี่ยนรหัสผ่าน", statusCode: 200 });
    expect(JSON.stringify(row.changes)).not.toMatch(/Test1234|Brandnew/);
  });

  it("limits wrong sign-ins per account and does not count correct ones", async () => {
    await factories.createUser({ username: "limited", email: "limited@test.local" });
    await factories.createUser({ username: "colleague" });
    for (let i = 0; i < 12; i++) expect((await signIn("limited", "Test1234!")).status).toBe(200);
    const wrong = await parallel(10, (i) => signIn(i % 2 ? "LIMITED" : "limited@test.local", "nope"));
    expect(wrong.map((r) => r.status)).toEqual(Array(10).fill(401));

    const refused = await signIn("limited", "Test1234!");
    expect(refused.status).toBe(429);
    expect(await errorOf(refused)).toContain("กรุณารอ 15 นาที");
    expect((await signIn("colleague", "Test1234!")).status).toBe(200);
  });

  it("limits wrong sign-ins per address over all names, but not good ones", async () => {
    // A server of its own: the limit would hold for the other tests' address too
    const { authRouter } = await import("../../src/modules/auth/auth.router");
    const server = express().use(express.json(), authRouter).listen(0);
    try {
      const url = `http://localhost:${(server.address() as AddressInfo).port}/login`;
      const post = (username: string, password: string) =>
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
      await factories.createUser({ username: "honest" });
      // A few at a time: a sign-in counts until it has been answered
      for (let i = 0; i < 6; i++) {
        const good = await parallel(5, () => post("honest", "Test1234!"));
        expect(good.map((r) => r.status)).toEqual(Array(5).fill(200));
      }

      const wrong = await parallel(100, (i) => post(`guess${i}`, "nope"));
      expect(wrong.map((r) => r.status)).toEqual(Array(100).fill(401));
      const refused = await post("guess100", "nope");
      expect(refused.status).toBe(429);
      expect(await errorOf(refused)).toContain("กรุณารอ 15 นาที");
    } finally {
      server.close();
    }
  }, 60_000);
});

describe("Users", () => {
  it("answers duplicates in Thai", async () => {
    const token = await adminToken();
    const a = await factories.createUser({ email: "a@test.local", username: "user-a" });
    await factories.createUser({ email: "b@test.local", username: "user-b" });
    const email = await makeRequest("PATCH", `/api/v1/users/${a.id}`, token, { email: "b@test.local" });
    expect([email.status, await errorOf(email)]).toEqual([409, "อีเมลนี้ถูกใช้แล้ว"]);
    const username = await makeRequest("PATCH", `/api/v1/users/${a.id}`, token, { username: "user-b" });
    expect([username.status, await errorOf(username)]).toEqual([409, "ชื่อผู้ใช้นี้ถูกใช้แล้ว"]);
    expect((await makeRequest("PATCH", `/api/v1/users/${a.id}`, token, { email: "a@test.local" })).status).toBe(200);
  });

  it("shows and filters by the assigned role, and keeps it on an edit without a role change", async () => {
    const token = await adminToken();
    const [viewer, cashier] = [await factories.createRole([], "Viewer"), await factories.createRole([], "Cashier")];
    const user = await factories.createUser({ role: "viewer", roleId: viewer.id });
    const legacy = await factories.createUser({ role: "viewer" });
    await factories.createUser({ roleId: cashier.id });

    const edited = await makeRequest("PATCH", `/api/v1/users/${user.id}`, token, { name: "New Name", role_id: viewer.id });
    expect(await edited.json()).toMatchObject({ data: { name: "New Name", roleId: viewer.id, roleName: "Viewer", role: "viewer" } });

    const list = await makeRequest("GET", `/api/v1/users?role_id=${viewer.id}`, token);
    const { data } = (await list.json()) as { data: Array<{ id: string }> };
    expect(data.map((u) => u.id).sort()).toEqual([user.id, legacy.id].sort());

    const moved = await makeRequest("PATCH", `/api/v1/users/${user.id}`, token, { role_id: cashier.id });
    expect(await moved.json()).toMatchObject({ data: { roleName: "Cashier", role: "staff" } });
  });
});

describe("Roles", () => {
  it("refuses a sub-role under a system role and a name in use", async () => {
    const token = await adminToken();
    const system = await prisma.role.create({ data: { name: "Admin", isSystem: true } });
    const role = await factories.createRole([], "Cashier");
    await factories.createRole([], "Manager");

    const sub = await makeRequest("POST", "/api/v1/roles", token, { name: "Sub", parent_id: system.id });
    expect([sub.status, await errorOf(sub)]).toEqual([400, "สร้างบทบาทย่อยใต้ Admin ไม่ได้"]);
    expect((await makeRequest("POST", "/api/v1/roles", token, { name: "Sub", parent_id: role.id })).status).toBe(201);

    const rename = (name: string) => makeRequest("PATCH", `/api/v1/roles/${role.id}`, token, { name });
    const taken = await rename("Manager");
    expect([taken.status, await errorOf(taken)]).toEqual([409, 'มี role ชื่อ "Manager" อยู่แล้ว']);
    expect((await rename("   ")).status).toBe(400);
    expect(await (await rename(" Till ")).json()).toMatchObject({ data: { name: "Till" } });
  });

  it("gives the import right to a role", async () => {
    const token = await adminToken();
    const role = await factories.createRole([]);
    const user = tokenOf(await factories.createUser({ roleId: role.id }));
    const template = () => fetch(`${TEST_API_URL}/api/v1/contract-imports/template`, { headers: { Authorization: `Bearer ${user}` } });
    expect((await template()).status).toBe(403);
    const entries = [{ page: "contracts", action: "import", allow: true }];
    expect((await makeRequest("PUT", `/api/v1/roles/${role.id}/permissions`, token, { entries })).status).toBe(200);
    expect((await template()).status).toBe(200);
  });
});

describe("Audit log", () => {
  it("tells approval from rejection and names the new record", async () => {
    const admin = await factories.createAdmin();
    const token = tokenOf(admin);
    const { contract } = await factories.createContractDeal(token);
    const verify = async (body: Record<string, unknown>) => {
      const paid = await postPayment(token, { contract_id: contract.id, amount: 100 });
      const { id } = ((await paid.json()) as { data: { id: string } }).data;
      expect(await auditRow({ entityId: id, action: "post" })).toMatchObject({ entity: "payments", userId: admin.id, statusCode: 201 });
      expect((await makeRequest("PATCH", `/api/v1/payments/${id}/verify`, token, body)).status).toBe(200);
      return (await auditRow({ entityId: id, action: "patch" })).summary;
    };
    expect(await verify({ verified: true })).toBe("อนุมัติการรับชำระ");
    expect(await verify({ verified: false, notes: "สลิปไม่ชัด" })).toBe("ปฏิเสธการรับชำระ");
  });

  it("names who signed in, and what was typed when it failed", async () => {
    const user = await factories.createUser({ username: "signer", email: "signer@test.local" });
    expect((await signIn("signer", "Test1234!")).status).toBe(200);
    expect(await auditRow({ userId: user.id })).toMatchObject({ entity: "auth", userName: "signer@test.local", summary: "เข้าสู่ระบบ" });
    expect((await signIn("signer-typo", "Test1234!")).status).toBe(401);
    expect(await auditRow({ userName: "signer-typo" })).toMatchObject({ userId: null, summary: "เข้าสู่ระบบ — ไม่สำเร็จ", statusCode: 401 });
  });

  it("filters by the day in Thailand and refuses bad filters", async () => {
    const token = await adminToken();
    const add = (id: string, at: string) =>
      prisma.auditLog.create({ data: { id, action: "post", entity: "tz-test", summary: id, createdAt: new Date(at) } });
    await prisma.auditLog.deleteMany({ where: { entity: "tz-test" } });
    await add("before", "2026-01-09T16:59:59Z");
    await add("first", "2026-01-09T17:00:00Z");
    await add("last", "2026-01-10T16:59:59Z");
    await add("after", "2026-01-10T17:00:00Z");
    const get = (query: string) => makeRequest("GET", `/api/v1/audit-logs?${query}`, token);
    const res = await get("entity=tz-test&date_from=2026-01-10&date_to=2026-01-10");
    expect(((await res.json()) as { data: Array<{ id: string }> }).data.map((l) => l.id)).toEqual(["last", "first"]);
    for (const query of ["date_from=2026-13-45", "date_to=x", "page=0", "page=-1", "user[]=a"]) {
      expect([query, (await get(query)).status]).toEqual([query, 400]);
    }
    expect((await get("date_from=0001-01-01&date_to=&user=&entity=")).status).toBe(200);
  });
});
