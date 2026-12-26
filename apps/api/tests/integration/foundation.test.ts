import { describe, expect, it } from "vitest";
import { testPrisma as prisma } from "../setup";
import { factories } from "../factories";
import { TEST_API_URL, generateToken, makeRequest, parallel, postPayment } from "../helpers";
import { createTaxInvoice } from "../../src/modules/payments/invoices.service";
import { lockContract, lockSales } from "../../src/lib/locks";
import type { User } from "@prisma/client";

const tokenOf = (user: User, tv?: number) => generateToken({ email: user.email, role: user.role, tv }, user.id);

describe("Foundation", () => {
  it("gives simultaneous tax invoices distinct, consecutive numbers", async () => {
    const customer = await factories.createCustomer();
    const invoices = await parallel(8, () =>
      prisma.$transaction(
        async (tx) => {
          // A plain read first, so the transaction's snapshot is older than the other invoices
          await tx.taxInvoice.count();
          return createTaxInvoice(tx, { customerId: customer.id, type: "installment", totalAmount: 107 });
        },
        { maxWait: 10_000, timeout: 20_000 }
      )
    );
    const day = new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10).replace(/-/g, "");
    expect(invoices.map((i) => i.invoiceNumber).sort()).toEqual(
      Array.from({ length: 8 }, (_, i) => `TXN-${day}-000${i + 1}`)
    );
    expect(Number(invoices[0]!.vatAmount)).toBe(7);
  });

  it("goes on after number 9999", async () => {
    const customer = await factories.createCustomer();
    const make = () => prisma.$transaction((tx) => createTaxInvoice(tx, { customerId: customer.id, type: "addon", totalAmount: 1 }));
    const first = await make();
    await prisma.taxInvoice.update({ where: { id: first.id }, data: { invoiceNumber: first.invoiceNumber.replace(/\d{4}$/, "9999") } });
    expect((await make()).invoiceNumber).toMatch(/-10000$/);
    expect((await make()).invoiceNumber).toMatch(/-10001$/);
  });

  it("approves several payments of one contract at the same moment", async () => {
    const token = tokenOf(await factories.createAdmin());
    const { contract } = await factories.createContractDeal(token);
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) {
      const res = await postPayment(token, { contract_id: contract.id, amount: 100 + i }, { slip: i === 0 });
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { data: { id: string } }).data.id);
    }
    const answers = await parallel(4, (i) => makeRequest("PATCH", `/api/v1/payments/${ids[i]}/verify`, token, { verified: true }));
    expect(answers.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    expect(new Set((await prisma.taxInvoice.findMany()).map((i) => i.invoiceNumber)).size).toBe(4);
  });

  it("ends sessions made before the token version was raised", async () => {
    const user = await factories.createUser();
    const old = tokenOf(user);
    expect((await makeRequest("GET", "/api/v1/me", old)).status).toBe(200);
    expect((await makeRequest("GET", "/api/v1/me", tokenOf(user, 0))).status).toBe(200);

    await prisma.user.update({ where: { id: user.id }, data: { tokenVersion: 1 } });
    const refused = await makeRequest("GET", "/api/v1/me", old);
    expect(refused.status).toBe(401);
    expect(await refused.json()).toEqual({ error: "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่" });
    expect((await makeRequest("GET", "/api/v1/me", tokenOf(user, 1))).status).toBe(200);
  });

  it("leaves cost prices and LINE link codes out for a viewer", async () => {
    const admin = tokenOf(await factories.createAdmin());
    const viewer = tokenOf(await factories.createUser({ role: "viewer" }));
    const { customer, sale } = await factories.createContractDeal(admin);
    await prisma.customer.update({ where: { id: customer.id }, data: { lineLinkCode: "TESTCODE" } });
    await factories.createAddon({ costPrice: 123 as never });

    for (const path of ["/addons", "/sales", `/sales/${sale.id}`, `/motorcycles`, `/customers/${customer.id}`]) {
      const res = await makeRequest("GET", `/api/v1${path}`, viewer);
      expect(res.status).toBe(200);
      expect(await res.text()).not.toMatch(/cost_?(Price|Vat)|line_?link_?code/i);
    }
    expect(await (await makeRequest("GET", `/api/v1/sales/${sale.id}`, admin)).text()).toContain('"costPrice"');
    expect(await (await makeRequest("GET", `/api/v1/customers/${customer.id}`, admin)).text()).not.toContain("TESTCODE");
  });

  it("answers a duplicate without database text", async () => {
    const token = tokenOf(await factories.createAdmin());
    const bike = await factories.createMotorcycle();
    const res = await makeRequest("POST", "/api/v1/motorcycles", token, {
      model: "ทดสอบ", year: 2026, color: "แดง", cost_price: 1, selling_price: 2,
      chassis_number: bike.chassisNumber, engine_number: "ENGINE-OTHER",
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "ข้อมูลซ้ำ: เลขตัวถัง" });
  });

  it("refuses a user without the right in Thai", async () => {
    const role = await factories.createRole(["receiving.view"]);
    const user = await factories.createUser({ roleId: role.id });
    const res = await makeRequest("GET", "/api/v1/payments", tokenOf(user));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toContain("ไม่มีสิทธิ์");
  });

  it("serves the print script and font without a sign-in", async () => {
    const res = await fetch(`${TEST_API_URL}/api/v1/static/print.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/javascript");
    expect(await res.text()).toContain("window.print()");

    const font = (name: string) => fetch(`${TEST_API_URL}/api/v1/static/fonts/${name}`);
    const thai = await font("sarabun-thai-400-normal.woff2");
    expect([thai.status, thai.headers.get("content-type")]).toEqual([200, "font/woff2"]);
    for (const name of ["sarabun-thai-300-normal.woff2", "..%2Fpackage.json"]) expect((await font(name)).status).toBe(404);
  });

  it("makes a second transaction wait for a locked contract and then read what the first wrote", async () => {
    const token = tokenOf(await factories.createAdmin());
    const { contract, sale } = await factories.createContractDeal(token);
    // Each adds one to a number it read: without the lock, additions get lost
    await parallel(5, () =>
      prisma.$transaction(
        async (tx) => {
          const fresh = await lockContract(tx, contract.id);
          await tx.contract.update({ where: { id: contract.id }, data: { lateFeeGraceDays: fresh.lateFeeGraceDays + 1 } });
        },
        { maxWait: 10_000, timeout: 20_000 }
      )
    );
    expect((await prisma.contract.findUniqueOrThrow({ where: { id: contract.id } })).lateFeeGraceDays).toBe(5);

    await prisma.$transaction(async (tx) => {
      expect((await lockSales(tx, [sale.id, sale.id])).map((s) => s.id)).toEqual([sale.id]);
      expect(await lockSales(tx, [])).toEqual([]);
    });
    await expect(prisma.$transaction((tx) => lockSales(tx, ["missing"]))).rejects.toMatchObject({ statusCode: 404 });
  });
});
