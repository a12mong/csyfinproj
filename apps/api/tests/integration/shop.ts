import type { Motorcycle } from "@prisma/client";
import { factories } from "../factories";
import { TEST_API_URL, createAuthHeader, generateToken, makeRequest, postPayment, postWithSlip } from "../helpers";

/* eslint-disable @typescript-eslint/no-explicit-any */

const STAFF = ["sales.view", "sales.edit", "payments.view", "payments.edit", "cash_drawer.view", "cash_drawer.edit"];
const MANAGER = [...STAFF, "payments.approve_payment", "cash_drawer.approve_cash", "finance.view"];

/** Someone who works with the API. Without permissions: an admin. */
export async function worker(permissions: string[] | null, name: string) {
  const user = permissions
    ? await factories.createUser({ name, roleId: (await factories.createRole(permissions)).id })
    : await factories.createAdmin({ name });
  const token = generateToken({ email: user.email, role: user.role }, user.id);
  const answer = async (res: Response) => ({ status: res.status, body: (await res.json()) as any });

  const call = async (method: string, path: string, body?: unknown) =>
    answer(await makeRequest(method, `/api/v1${path}`, token, body));
  const checked = async (what: string, result: ReturnType<typeof answer>) => {
    const { status, body } = await result;
    if (status >= 400) throw new Error(`${what} ${status}: ${JSON.stringify(body)}`);
    return body;
  };
  return {
    id: user.id,
    name,
    token,
    call,
    /** The whole answer, after checking that the call worked */
    done: (method: string, path: string, body?: unknown) => checked(`${method} ${path}`, call(method, path, body)),
    withSlip: async (path: string, body: unknown) => answer(await postWithSlip(path, token, body)),
    pay: async (fields: Record<string, string | number | undefined>, slip = false) =>
      answer(await postPayment(token, fields, { slip })),
    verify: (id: string, verified = true, more = {}) => call("PATCH", `/payments/${id}/verify`, { verified, ...more }),
    page: async (path: string) => {
      const res = await fetch(`${TEST_API_URL}/api/v1${path}`, { headers: createAuthHeader(token) });
      return { status: res.status, html: await res.text() };
    },
  };
}
export type Worker = Awaited<ReturnType<typeof worker>>;

/** The people of a shop: staff may not approve, the manager not their own entries, the admin everything. */
export async function openShop() {
  const [admin, manager, staff] = await Promise.all([
    worker(null, "ผู้ดูแล"),
    worker(MANAGER, "ผู้จัดการ"),
    worker(STAFF, "พนักงาน"),
  ]);
  const approveAll = async (where: { sale_id?: string }) => {
    const { data } = await manager.done("GET", `/payments?verified=false&limit=100${where.sale_id ? `&sale_id=${where.sale_id}` : ""}`);
    for (const p of data) {
      const { status, body } = await manager.verify(p.id);
      if (status >= 400) throw new Error(`approve ${p.purpose} ${status}: ${JSON.stringify(body)}`);
    }
  };
  return { admin, manager, staff, approveAll, viewer: await worker(["dashboard.view"], "คนนอก") };
}
export type Shop = Awaited<ReturnType<typeof openShop>>;

export const bikes = async (n: number, data?: Partial<Motorcycle>): Promise<Motorcycle[]> => {
  const made: Motorcycle[] = [];
  for (let i = 0; i < n; i++) made.push(await factories.createMotorcycle(data));
  return made;
};
