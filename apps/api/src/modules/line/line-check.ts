import { httpError } from "../../lib/http-error.js";
import { getSetting } from "../settings/index.js";
import { askLine } from "./line-api.js";
import { lineCredentials, saveLineCredentials } from "./line-credentials.js";

// Asks LINE itself whether the values work. None of the questions reaches a
// customer: the test of the webhook is an empty call from LINE to this API.

/**
 * failed = LINE says no. warning = works but needs a look, or LINE gave no answer.
 * skipped = can't be asked before the token works
 */
export type StepState = "ok" | "warning" | "failed" | "skipped";

export interface Step {
  key: "token" | "secret" | "account" | "webhook";
  state: StepState;
  text: string;
}
type Finding = Omit<Step, "key">;

interface Channel {
  id: string;
  /** Days until the token stops working. Null when that is far away */
  daysLeft: number | null;
  name: string;
  /** The @ids people add the account by; the premium one is bought */
  basicIds: string[];
}

const ok = (text: string): Finding => ({ state: "ok", text });
const warning = (text: string): Finding => ({ state: "warning", text });
const failed = (text: string): Finding => ({ state: "failed", text });

const NO_ANSWER = warning("LINE ไม่ตอบ กรุณาลองใหม่อีกครั้ง");
const MISSING = failed("ยังไม่มีค่า");
const NEEDS_TOKEN: Finding = { state: "skipped", text: "ต้องมี Channel Access Token ที่ใช้ได้ก่อน" };
const TOKEN_REFUSED = failed("LINE ไม่รับ Channel Access Token นี้ อาจคัดลอกไม่ครบ หมดอายุ หรือมีการออก token ใหม่แทนแล้ว");
/** LINE only answers for the long-lived kind, which the Console gives, and the old short-lived one */
const TOKEN_SHORT = failed("Channel Access Token นี้ไม่ใช่แบบ long-lived จะใช้ได้ไม่เกิน 30 วัน กรุณาใช้ token จากแท็บ Messaging API");

/** A long-lived token has no end worth telling. The other kinds last 30 days at most */
const SOON_DAYS = 60;

const text = (value: unknown) => (typeof value === "string" ? value : "");

/** The channel that the token belongs to, or why it can't be told */
async function findChannel(token: string): Promise<{ channel: Channel } | { trouble: Finding }> {
  const [kept, bot] = await Promise.all([
    askLine("/v2/oauth/verify", { form: { access_token: token } }),
    askLine("/v2/bot/info", { token }),
  ]);
  if (!kept || !bot) return { trouble: NO_ANSWER };
  if (bot.status !== 200) return { trouble: TOKEN_REFUSED };
  const id = text(kept.body.client_id);
  if (kept.status !== 200 || !id) return { trouble: TOKEN_SHORT };
  const days = Math.floor(Number(kept.body.expires_in) / 86_400);
  return {
    channel: {
      id,
      daysLeft: Number(kept.body.expires_in) > 0 && days < SOON_DAYS ? days : null,
      name: text(bot.body.displayName),
      basicIds: [text(bot.body.basicId), text(bot.body.premiumId)].filter(Boolean),
    },
  };
}

/**
 * Null when the secret is that of the channel. LINE has no question for this, but it
 * only gives a token to who knows the secret. The one it gives here is thrown
 * away: it ends by itself after 15 minutes, and has no effect on the shop's.
 */
async function secretTrouble(channelId: string, secret: string): Promise<Finding | null> {
  const answer = await askLine("/oauth2/v3/token", {
    form: { grant_type: "client_credentials", client_id: channelId, client_secret: secret },
  });
  if (!answer) return NO_ANSWER;
  if (answer.status === 200) return null;
  return failed(`Channel Secret ไม่ใช่ของ channel เดียวกับ token (Channel ID ${channelId}) ต้องใช้คู่ที่มาจาก channel เดียวกัน`);
}

/** The QR code for linking customers is made from the ID in the settings */
async function accountStep({ name, basicIds }: Channel): Promise<Finding> {
  const account = `${name} (${basicIds.join(", ")})`;
  const inSettings = (await getSetting("line_oa_basic_id"))?.trim();
  if (!inSettings || basicIds.some((id) => id.toLowerCase() === inSettings.toLowerCase())) return ok(account);
  return warning(`ค่าที่ใช้อยู่เป็นของ ${account} แต่ช่อง LINE OA Basic ID เป็น ${inSettings} QR เชื่อมบัญชีจะพาลูกค้าไปผิดบัญชี`);
}

const sameUrl = (a: string, b: string) => {
  const plain = (url: string) => (URL.canParse(url) ? new URL(url).href.replace(/\/+$/, "") : url);
  return plain(a) === plain(b);
};

/** Whether what customers send arrives here */
async function webhookStep(token: string, webhookUrl: string): Promise<Finding> {
  const set = await askLine("/v2/bot/channel/webhook/endpoint", { token });
  if (!set) return NO_ANSWER;
  const endpoint = text(set.body.endpoint);
  if (set.status !== 200 || !endpoint) return failed("ยังไม่ได้ใส่ Webhook URL ใน LINE Developers Console");
  if (!sameUrl(endpoint, webhookUrl)) return failed(`LINE ส่งข้อมูลไปที่ ${endpoint} ไม่ใช่ระบบนี้`);
  if (set.body.active !== true) return failed("ยังไม่ได้เปิด Use webhook ใน LINE Developers Console");

  const test = await askLine("/v2/bot/channel/webhook/test", { token, method: "POST" });
  if (!test || test.status !== 200) return warning("Webhook URL ถูกต้องแล้ว แต่ LINE ยังไม่ยอมส่งข้อมูลทดสอบ กรุณาลองใหม่ภายหลัง");
  if (test.body.success === true) return ok("LINE ส่งข้อมูลเข้าระบบได้");
  if (test.body.statusCode === 401) return failed("LINE ส่งข้อมูลมาถึงแล้ว แต่ระบบไม่รับ เพราะ Channel Secret ไม่ตรง");
  const why = [text(test.body.reason), test.body.statusCode].filter(Boolean).join(" ");
  return failed(`LINE ส่งข้อมูลทดสอบเข้าระบบไม่สำเร็จ${why && ` (${why})`}`);
}

/** The values in use, checked with LINE one by one */
export async function checkLine(webhookUrl: string): Promise<{ steps: Step[] }> {
  const { token, secret } = await lineCredentials();
  const found = token ? await findChannel(token) : { trouble: MISSING };
  if ("trouble" in found) {
    return {
      steps: [
        { key: "token", ...found.trouble },
        { key: "secret", ...(secret ? NEEDS_TOKEN : MISSING) },
        { key: "account", ...NEEDS_TOKEN },
        { key: "webhook", ...NEEDS_TOKEN },
      ],
    };
  }
  const { channel } = found;
  const [secretFound, account, webhook] = await Promise.all([
    secret ? secretTrouble(channel.id, secret) : MISSING,
    accountStep(channel),
    webhookStep(token!, webhookUrl),
  ]);
  const { daysLeft } = channel;
  return {
    steps: [
      {
        key: "token",
        ...(daysLeft === null ? ok("ใช้ได้") : warning(`ใช้ได้ แต่จะหมดอายุในอีก ${daysLeft} วัน ควรเปลี่ยนเป็นแบบ long-lived`)),
      },
      { key: "secret", ...(secretFound ?? ok(`ตรงกับ Channel ID ${channel.id}`)) },
      { key: "account", ...account },
      { key: "webhook", ...webhook },
    ],
  };
}

/**
 * Save what the shop typed in. A value left out stays as it is now, for a token that
 * was issued again. Only a pair that LINE accepts is saved, so a wrong paste
 * can't cut the shop off from its customers.
 */
export async function changeLineCredentials(typed: { token?: string; secret?: string }): Promise<void> {
  const inUse = await lineCredentials();
  const token = typed.token ?? inUse.token;
  const secret = typed.secret ?? inUse.secret;
  if (!token || !secret) throw httpError(400, "กรุณาใส่ทั้ง Channel Access Token และ Channel Secret");

  const found = await findChannel(token);
  const trouble = "trouble" in found ? found.trouble : await secretTrouble(found.channel.id, secret);
  if (trouble) throw httpError(trouble.state === "failed" ? 400 : 502, `ยังไม่ได้บันทึก: ${trouble.text}`);
  await saveLineCredentials(token, secret);
}
