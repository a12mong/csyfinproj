import { lineCredentials } from "./line-credentials.js";

// LINE's servers. LINE_API_URL puts another one in their place, for tests only.
const API = process.env.LINE_API_URL || "https://api.line.me";
/** Pictures and files that customers sent */
const DATA_API = process.env.LINE_API_URL || "https://api-data.line.me";

/** A call to the Messaging API with the token in use. Null when there is none */
export async function lineFetch(path: string, init: RequestInit = {}): Promise<Response | null> {
  const { token } = await lineCredentials();
  if (!token) return null;
  // fetch would refuse it too, with the token in the error that callers write to the log
  if (/[^\x21-\x7e]/.test(token)) throw new Error("The Channel Access Token holds characters that no token has");
  const host = path.endsWith("/content") ? DATA_API : API;
  return fetch(`${host}${path}`, { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } });
}

export interface LineAnswer {
  status: number;
  body: Record<string, unknown>;
}

const PATIENCE_MS = 10_000;

/**
 * What LINE says to a question about the channel. Null when it gave no answer:
 * unreachable, busy, or asked too often. The error itself is not logged, since it
 * can hold what was sent.
 */
export async function askLine(path: string, how: { token?: string; form?: Record<string, string>; method?: "GET" | "POST" }): Promise<LineAnswer | null> {
  try {
    const res = await fetch(`${API}${path}`, {
      method: how.method ?? (how.form ? "POST" : "GET"),
      headers: how.token ? { Authorization: `Bearer ${how.token}` } : undefined,
      body: how.form && new URLSearchParams(how.form),
      signal: AbortSignal.timeout(PATIENCE_MS),
    });
    if (res.status === 429 || res.status >= 500) return null;
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
  } catch {
    return null;
  }
}
