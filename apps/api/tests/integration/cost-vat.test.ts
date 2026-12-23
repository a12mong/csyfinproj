import { describe, it, expect } from "vitest";
import { factories } from "../factories";
import { testPrisma } from "../setup";
import { generateToken, makeRequest } from "../helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

async function setup() {
  const user = await factories.createAdmin();
  const token = generateToken({ email: user.email, role: "admin" }, user.id);
  return async (method: string, path: string, body?: unknown) => {
    const res = await makeRequest(method, `/api/v1${path}`, token, body);
    return { status: res.status, body: (await res.json()) as any };
  };
}

describe("VAT of cost prices in stock", () => {
  it("is stored beside a part's cost and cleared when only the cost changes", async () => {
    const call = await setup();
    const part = { name: "Bolt", type: "part", price: 60 };
    const { id } = (await call("POST", "/addons", { ...part, cost_price: 46.73, cost_vat: 3.27 })).body.data;
    const stored = async () => {
      const a = await testPrisma.addon.findUniqueOrThrow({ where: { id } });
      return [Number(a.costPrice), a.costVat === null ? null : Number(a.costVat)];
    };
    expect(await stored()).toEqual([46.73, 3.27]);

    await call("PATCH", `/addons/${id}`, { price: 65 });
    expect(await stored()).toEqual([46.73, 3.27]);
    await call("PATCH", `/addons/${id}`, { cost_vat: 3.28 });
    expect(await stored()).toEqual([46.73, 3.28]);
    await call("PATCH", `/addons/${id}`, { cost_price: 50 });
    expect(await stored()).toEqual([50, null]);
  });

  it("is stored beside a motorcycle's cost, and stays unknown when not given", async () => {
    const call = await setup();
    const bike = (n: number, extra: object) => ({
      model: "TEST155",
      year: 2026,
      chassis_number: `TESTFRAME${n}`,
      engine_number: `TESTENGINE${n}`,
      color: "Blue",
      cost_price: 84100,
      selling_price: 95000,
      ...extra,
    });
    expect((await call("POST", "/motorcycles", bike(1, { cost_vat: 5887 }))).body.data.costVat).toBe(5887);
    expect((await call("POST", "/motorcycles", bike(2, {}))).body.data.costVat).toBeNull();
  });
});
