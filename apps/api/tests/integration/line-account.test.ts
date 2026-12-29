import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { User } from "@prisma/client";
import { seal } from "../../src/lib/secret-box";
import { factories } from "../factories";
import { madeUpChannel, signatureOf, startFakeLine, type FakeChannel } from "../fake-line";
import { generateToken, makeRequest, TEST_API_URL } from "../helpers";
import { testPrisma as prisma } from "../setup";

/* eslint-disable @typescript-eslint/no-explicit-any */

// The API under test and these tests are started with the same LINE_API_URL, on a free
// port of this machine, and with the same LINE_CHANNEL_ACCESS_TOKEN and LINE_CHANNEL_SECRET:
// made-up ones that stand for those of the deploy. See tests/README.md
const { LINE_API_URL, LINE_CHANNEL_ACCESS_TOKEN: deployToken, LINE_CHANNEL_SECRET: deploySecret } = process.env;
const WEBHOOK_PATH = "/api/v1/webhooks/line";

describe.skipIf(!LINE_API_URL || !deployToken || !deploySecret)("The shop's LINE account", () => {
  let line: Awaited<ReturnType<typeof startFakeLine>>;
  let admin: string;
  let deploy: FakeChannel;
  let shop: FakeChannel;

  const tokenOf = (user: User) => generateToken({ email: user.email, role: user.role }, user.id);
  const call = async (method: string, path = "", body?: unknown, as = admin) => {
    const res = await makeRequest(method, `/api/v1/line-account${path}`, as, body);
    const text = await res.text();
    return { status: res.status, text, body: JSON.parse(text) as any };
  };
  const save = (values: { token?: string; secret?: string }, as?: string) =>
    call("PUT", "", { channel_access_token: values.token ?? "", channel_secret: values.secret ?? "" }, as);
  const check = async () =>
    Object.fromEntries((await call("POST", "/check")).body.data.steps.map((s: any) => [s.key, s])) as Record<
      "token" | "secret" | "account" | "webhook",
      { state: string; text: string }
    >;
  const row = () => prisma.systemSetting.findUnique({ where: { key: "line_credentials" } });
  /** What LINE sends, signed with the secret */
  const webhook = (secret: string) => {
    const body = JSON.stringify({ destination: "U1", events: [] });
    return fetch(`${TEST_API_URL}${WEBHOOK_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-line-signature": signatureOf(body, secret) },
      body,
    }).then((r) => r.status);
  };
  const greet = async () => {
    const customer = await factories.createCustomer({ lineId: `U${"a".repeat(32)}`, isLineLinked: true });
    const res = await makeRequest("POST", "/api/v1/notifications/send-greeting", admin, { customer_id: customer.id });
    return { status: res.status, error: ((await res.json()) as any).error as string | undefined };
  };

  beforeAll(async () => {
    line = await startFakeLine(LINE_API_URL!);
  });
  afterAll(() => line.stop());

  beforeEach(async () => {
    admin = tokenOf(await factories.createAdmin());
    const { webhook_url } = (await call("GET")).body.data;
    deploy = madeUpChannel("1000", { token: deployToken, secret: deploySecret, webhook: { endpoint: webhook_url, active: true } });
    shop = madeUpChannel("2000", { webhook: { endpoint: webhook_url, active: true } });
    line.channels.push(deploy, shop);
  });
  afterEach(async () => {
    line.reset();
    await prisma.systemSetting.deleteMany({ where: { key: { in: ["line_credentials", "line_oa_basic_id"] } } });
  });

  it("is the deploy's until the shop saves its own, and again after going back", async () => {
    expect((await call("GET")).body.data).toMatchObject({ source: "deploy", saved_at: null, has_token: true, has_secret: true, deploy_complete: true });
    expect([await webhook(deploy.secret), await webhook(shop.secret)]).toEqual([200, 401]);
    await greet();
    expect(line.calls.at(-1)).toBe("POST /v2/bot/message/push 1000");

    const saved = await save(shop);
    expect(saved).toMatchObject({ status: 200, body: { data: { source: "shop", has_token: true, has_secret: true } } });
    expect(new Date(saved.body.data.saved_at).getTime()).toBeGreaterThan(Date.now() - 10_000);
    // From the next message on, without starting the API again
    expect([await webhook(deploy.secret), await webhook(shop.secret)]).toEqual([401, 200]);
    await greet();
    expect(line.calls.at(-1)).toBe("POST /v2/bot/message/push 2000");

    expect((await call("DELETE")).body.data).toMatchObject({ source: "deploy", saved_at: null });
    expect(await row()).toBeNull();
    expect([await webhook(deploy.secret), await webhook(shop.secret)]).toEqual([200, 401]);
  });

  it("never gives the values away: not in an answer, the settings, the audit log or the database", async () => {
    await save(shop);
    await save({ token: shop.token.slice(0, 60), secret: shop.secret });
    // Into the wrong boxes of the API
    await makeRequest("PUT", "/api/v1/settings/line_oa_basic_id", admin, { value: shop.token });
    await makeRequest("PUT", "/api/v1/settings/line_credentials", admin, { value: shop.secret });
    await new Promise((r) => setTimeout(r, 300)); // the audit log is written after the answer

    const answers = [
      (await call("GET")).text,
      (await call("POST", "/check")).text,
      await makeRequest("GET", "/api/v1/settings", admin).then((r) => r.text()),
      await makeRequest("GET", "/api/v1/audit-logs", admin).then((r) => r.text()),
      JSON.stringify(await prisma.auditLog.findMany({ where: { entity: { in: ["line-account", "settings"] } } })),
      JSON.stringify(await prisma.systemSetting.findMany()),
    ];
    for (const text of answers) {
      for (const part of [shop.secret, shop.token.slice(0, 30), deploy.secret, deploy.token.slice(0, 30)]) expect(text).not.toContain(part);
    }
    expect(answers[3]).toContain("เปลี่ยน Channel Access Token / Channel Secret ของ LINE");
  });

  it("saves only what LINE accepts, and keeps what was there", async () => {
    const refused = async (values: { token?: string; secret?: string }, status: number, message: RegExp) => {
      const { status: got, body } = await save(values);
      expect([got, body.error]).toEqual([status, expect.stringMatching(message)]);
    };
    await refused({}, 400, /กรุณาใส่/);
    await refused({ token: "สั้น" }, 400, /^Channel Access Token ไม่ถูกต้อง/);
    await refused({ token: "x".repeat(281) }, 400, /^Channel Access Token ไม่ถูกต้อง/);
    await refused({ secret: "not-a-secret" }, 400, /^Channel Secret ไม่ถูกต้อง/);
    // One channel's token with another's secret
    await refused({ token: shop.token }, 400, /ไม่ใช่ของ channel เดียวกับ token \(Channel ID 2000\)/);
    await refused({ secret: shop.secret }, 400, /Channel ID 1000/);
    await refused({ token: madeUpChannel("3000").token, secret: shop.secret }, 400, /LINE ไม่รับ Channel Access Token นี้/);
    line.state.down = true;
    await refused(shop, 502, /ยังไม่ได้บันทึก: LINE ไม่ตอบ/);
    expect(await row()).toBeNull();
    expect((await call("GET")).body.data.source).toBe("deploy");
  });

  it("changes one value and keeps the other of the same channel", async () => {
    await save(shop);
    shop.token = madeUpChannel("2000").token; // issued again in the Console
    expect((await check()).token.state).toBe("failed");
    expect((await save({ token: ` ${shop.token}\n` })).status).toBe(200);
    const steps = await check();
    expect([steps.token.state, steps.secret.state]).toEqual(["ok", "ok"]);
    expect(await webhook(shop.secret)).toBe(200);
  });

  it("checks each part with LINE and sends nobody a message", async () => {
    await save(shop);
    line.calls.length = 0;
    expect(await check()).toMatchObject({
      token: { state: "ok" },
      secret: { state: "ok", text: "ตรงกับ Channel ID 2000" },
      account: { state: "ok", text: "ร้านทดสอบ 2000 (@2000test)" },
      webhook: { state: "ok" },
    });
    expect(line.calls.filter((c) => c.includes("/message/"))).toEqual([]);

    shop.expiresIn = 10 * 86_400;
    shop.webhook!.active = false;
    await prisma.systemSetting.create({ data: { key: "line_oa_basic_id", value: "@another" } });
    expect(await check()).toMatchObject({
      token: { state: "warning", text: expect.stringContaining("10 วัน") },
      account: { state: "warning", text: expect.stringContaining("@another") },
      webhook: { state: "failed", text: expect.stringContaining("Use webhook") },
    });
    shop.webhook = { endpoint: "https://elsewhere.example.com/api/v1/webhooks/line", active: true };
    expect((await check()).webhook).toMatchObject({ state: "failed", text: expect.stringContaining("elsewhere.example.com") });
    shop.webhook = null;
    expect((await check()).webhook.state).toBe("failed");

    // LINE knows another secret now: its call arrives, and the API refuses it
    shop.webhook = { ...deploy.webhook! };
    shop.secret = madeUpChannel("2000").secret;
    expect(await check()).toMatchObject({ secret: { state: "failed" }, webhook: { state: "failed", text: expect.stringContaining("Channel Secret") } });

    line.state.down = true;
    expect(Object.values(await check()).map((s) => s.state)).toEqual(["warning", "skipped", "skipped", "skipped"]);
  });

  it("takes no other account's place when the saved values can't be opened", async () => {
    await prisma.systemSetting.create({ data: { key: "line_credentials", value: seal("{}", "sealed under another name") } });
    expect((await call("GET")).body.data).toMatchObject({ source: "unreadable", has_token: false, has_secret: false });
    expect(await webhook(deploy.secret)).toBe(503);
    line.calls.length = 0;
    expect(await greet()).toMatchObject({ status: 502, error: expect.stringContaining("อ่านค่า LINE ที่บันทึกไว้ไม่ได้") });
    expect(line.calls).toEqual([]);
    expect((await save(shop)).body.data.source).toBe("shop");
  });

  it("can be changed by an admin only; who sees the settings may check it", async () => {
    const role = await factories.createRole(["settings.view"]);
    const manager = tokenOf(await factories.createUser({ roleId: role.id }));
    expect((await call("GET", "", undefined, manager)).status).toBe(200);
    expect((await call("POST", "/check", undefined, manager)).status).toBe(200);
    expect((await save(shop, manager)).status).toBe(403);
    expect((await call("DELETE", "", undefined, manager)).status).toBe(403);

    const nobody = tokenOf(await factories.createUser({ roleId: (await factories.createRole([])).id }));
    expect((await call("GET", "", undefined, nobody)).status).toBe(403);
    expect((await call("POST", "/check", undefined, nobody)).status).toBe(403);
    expect((await fetch(`${TEST_API_URL}/api/v1/line-account`)).status).toBe(401);
  });
});
