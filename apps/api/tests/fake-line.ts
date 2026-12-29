import { createServer, type IncomingMessage } from "node:http";
import crypto from "node:crypto";

// LINE's servers for the tests. The API under test finds them through LINE_API_URL.

export interface FakeChannel {
  id: string;
  secret: string;
  token: string;
  /** Seconds the token still lasts */
  expiresIn: number;
  basicId: string;
  premiumId?: string;
  name: string;
  webhook: { endpoint: string; active: boolean } | null;
}

/** A made-up channel. The values look like LINE's, and are new for every test */
export const madeUpChannel = (id: string, more: Partial<FakeChannel> = {}): FakeChannel => ({
  id,
  secret: crypto.randomBytes(16).toString("hex"),
  token: crypto.randomBytes(128).toString("base64"),
  expiresIn: 3_138_007_490,
  basicId: `@${id}test`,
  name: `ร้านทดสอบ ${id}`,
  webhook: null,
  ...more,
});

export const signatureOf = (body: string, secret: string) => crypto.createHmac("sha256", secret).update(body).digest("base64");

const readBody = async (req: IncomingMessage) => {
  const parts: Buffer[] = [];
  for await (const part of req) parts.push(part as Buffer);
  return Buffer.concat(parts).toString("utf8");
};

export async function startFakeLine(url: string) {
  const channels: FakeChannel[] = [];
  /** Every call, such as "POST /v2/bot/message/push 1001": the last word is whose token it carried */
  const calls: string[] = [];
  const state = { down: false };

  const answerTo = async (method: string, path: string, channel: FakeChannel | undefined, body: string): Promise<[number, unknown]> => {
    const form = new URLSearchParams(body);
    switch (`${method} ${path}`) {
      case "POST /v2/oauth/verify": {
        const found = channels.find((c) => c.token === form.get("access_token"));
        return found
          ? [200, { client_id: found.id, expires_in: found.expiresIn, scope: "P CM" }]
          : [400, { error: "invalid_request", error_description: "access token expired" }];
      }
      case "POST /oauth2/v3/token": {
        const found = channels.find((c) => c.id === form.get("client_id") && c.secret === form.get("client_secret"));
        return found && form.get("grant_type") === "client_credentials"
          ? [200, { token_type: "Bearer", access_token: "short-lived", expires_in: 900 }]
          : [400, { error: "invalid_client", error_description: "invalid client_secret" }];
      }
    }
    if (!channel) return [401, { message: "Authentication failed" }];
    switch (`${method} ${path}`) {
      case "GET /v2/bot/info":
        return [200, { userId: "U1", basicId: channel.basicId, premiumId: channel.premiumId, displayName: channel.name }];
      case "GET /v2/bot/channel/webhook/endpoint":
        return channel.webhook ? [200, channel.webhook] : [404, { message: "Not found" }];
      case "POST /v2/bot/channel/webhook/test": {
        // As LINE does: an empty call, signed with the secret of the channel
        const empty = JSON.stringify({ destination: "U1", events: [] });
        const res = await fetch(channel.webhook!.endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-line-signature": signatureOf(empty, channel.secret) },
          body: empty,
        });
        return [200, { success: res.ok, statusCode: res.status, reason: res.ok ? "OK" : "ERROR_STATUS_CODE", detail: String(res.status) }];
      }
      case "POST /v2/bot/message/push":
      case "POST /v2/bot/message/reply":
        return [200, {}];
    }
    return [404, { message: "Not found" }];
  };

  const server = createServer(async (req, res) => {
    const body = await readBody(req);
    const channel = channels.find((c) => req.headers.authorization === `Bearer ${c.token}`);
    calls.push([req.method, req.url, channel?.id].filter(Boolean).join(" "));
    const [status, answer] = state.down ? [503, {}] : await answerTo(req.method!, req.url!, channel, body);
    res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(answer));
  });
  await new Promise<void>((ready) => server.listen(Number(new URL(url).port), "127.0.0.1", ready));

  return {
    channels,
    calls,
    state,
    /** Between two tests */
    reset() {
      channels.length = calls.length = 0;
      state.down = false;
    },
    stop: () => new Promise((done) => server.close(done)),
  };
}
