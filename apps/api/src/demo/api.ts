import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Application } from "express";
import jwt from "jsonwebtoken";

/** A person of the shop, as their account is in the database */
export interface Staff {
  id: string;
  username: string;
  email: string;
  role: string;
  tokenVersion: number;
  can: Record<string, boolean>;
}

/** Any answer of the API. The loader reads a few known fields, checked by running it. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Json = any;

export class ApiError extends Error {
  constructor(
    readonly status: number,
    call: string,
    answer: string
  ) {
    super(`${call} answered ${status}: ${answer}`);
  }
}

export interface Attachment {
  field: string;
  image: Buffer;
}

// The real one, kept from before the network is closed
const localFetch = globalThis.fetch;

/** The API itself, in this process, used the way its web pages use it. */
export class Api {
  private constructor(
    private readonly server: http.Server,
    private readonly base: string,
    private readonly secret: string
  ) {}

  static async start(app: Application, secret: string): Promise<Api> {
    const server = http.createServer(app);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return new Api(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`, secret);
  }

  stop(): void {
    this.server.close();
    this.server.closeAllConnections();
  }

  get(who: Staff, path: string): Promise<Json> {
    return this.call(who, "GET", path);
  }

  /** JSON; with a file, a form that carries the JSON in `data` (see lib/form.ts) */
  send(who: Staff, method: "POST" | "PUT" | "PATCH", path: string, body: object = {}, file?: Attachment): Promise<Json> {
    if (!file) {
      return this.call(who, method, path, JSON.stringify(body), { "Content-Type": "application/json" });
    }
    return this.sendForm(who, path, { data: JSON.stringify(body) }, file);
  }

  post(who: Staff, path: string, body?: object, file?: Attachment): Promise<Json> {
    return this.send(who, "POST", path, body, file);
  }

  /** A form with plain fields */
  sendForm(who: Staff, path: string, fields: Record<string, string | number | undefined>, ...files: Attachment[]): Promise<Json> {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) if (value !== undefined) form.append(key, String(value));
    for (const { field, image } of files) {
      const isWorkbook = image.subarray(0, 2).toString() === "PK";
      const type = isWorkbook ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" : "image/png";
      form.append(field, new Blob([new Uint8Array(image)], { type }), isWorkbook ? "file.xlsx" : "file.png");
    }
    return this.call(who, "POST", path, form);
  }

  private async call(
    who: Staff,
    method: string,
    path: string,
    body?: string | FormData,
    headers: Record<string, string> = {}
  ): Promise<Json> {
    // Signed for each call: the simulated clock jumps by hours
    const token = jwt.sign({ sub: who.id, email: who.email, role: who.role, tv: who.tokenVersion }, this.secret, {
      expiresIn: "8h",
    });
    const res = await localFetch(this.base + path, {
      method,
      headers: { ...headers, Authorization: `Bearer ${token}` },
      ...(body !== undefined && { body }),
    });
    const text = await res.text();
    if (!res.ok) throw new ApiError(res.status, `${method} ${path.replace(/[0-9a-f-]{36}/g, ":id")}`, text.slice(0, 500));
    const answer = JSON.parse(text) as Json;
    return answer?.data !== undefined && answer.total === undefined ? answer.data : answer;
  }
}
