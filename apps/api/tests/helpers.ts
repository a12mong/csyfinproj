import jwt from "jsonwebtoken";
import type { AuthPayload } from "../src/middleware/auth";

const JWT_SECRET = process.env.JWT_SECRET ?? "change-me";

/** Where the API under test runs */
export const TEST_API_URL = process.env.TEST_API_URL ?? "http://localhost:4000";

export function generateToken(payload: Omit<AuthPayload, "sub"> & { sub?: string }, userId?: string): string {
  return jwt.sign(
    {
      sub: userId || "test-user-id",
      email: payload.email,
      role: payload.role,
      ...(payload.tv !== undefined && { tv: payload.tv }),
    },
    JWT_SECRET,
    { expiresIn: "8h" }
  );
}

export function createAuthHeader(token: string): { Authorization: string } {
  return { Authorization: `Bearer ${token}` };
}

export async function makeRequest(
  method: string,
  path: string,
  token?: string,
  body?: unknown
): Promise<Response> {
  const headers: HeadersInit = {
    "Content-Type": "application/json",
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const init: RequestInit = {
    method,
    headers,
  };

  if (body) {
    init.body = JSON.stringify(body);
  }

  return fetch(`${TEST_API_URL}${path}`, init);
}

export async function jsonResponse<T>(response: Response): Promise<T> {
  return response.json() as Promise<T>;
}

/** Run `fn` n times at the same moment. */
export function parallel<T>(n: number, fn: (index: number) => Promise<T>): Promise<T[]> {
  return Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
}

/** Today in Thailand, YYYY-MM-DD */
export function todayIso(): string {
  return new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/** 2026-12-26 as people read it: 26/12/2026 */
export const asRead = (iso: string): string => iso.split("-").reverse().join("/");

/** 1x1 PNG */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

/**
 * POST /payments as the payment screen sends it (multipart). Paid today in cash
 * unless `fields` says otherwise; `slip: true` attaches a small picture.
 */
export function postPayment(
  token: string,
  fields: Record<string, string | number | undefined>,
  options: { slip?: boolean } = {}
): Promise<Response> {
  const form = new FormData();
  for (const [key, value] of Object.entries({ payment_date: todayIso(), payment_channel: "cash", ...fields })) {
    if (value !== undefined) form.append(key, String(value));
  }
  if (options.slip) form.append("slip_image", new Blob([PNG], { type: "image/png" }), "slip.png");
  return fetch(`${TEST_API_URL}/api/v1/payments`, {
    method: "POST",
    headers: createAuthHeader(token),
    body: form,
  });
}

/** POST a form that can carry a slip (src/lib/form.ts): the fields as JSON, the picture beside them. */
export function postWithSlip(path: string, token: string, data: unknown): Promise<Response> {
  const form = new FormData();
  form.append("data", JSON.stringify(data));
  form.append("slip_image", new Blob([PNG], { type: "image/png" }), "slip.png");
  return fetch(`${TEST_API_URL}/api/v1${path}`, { method: "POST", headers: createAuthHeader(token), body: form });
}
