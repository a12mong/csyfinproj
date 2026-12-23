import express, { Router, type IRouter, type Request, type Response } from "express";
import crypto from "crypto";
import fs from "fs";
import path from "path";
import { createLinePayment } from "../payments/payments.service.js";
import { linkCustomerByCode } from "../customers/customers.service.js";
import { auditSystem } from "../../lib/audit.js";

export const lineWebhookRouter: IRouter = Router();

const UPLOAD_DIR = process.env.UPLOAD_DIR ?? "./uploads";
const LINE_CHANNEL_SECRET = process.env.LINE_CHANNEL_SECRET;
const LINE_CHANNEL_ACCESS_TOKEN = process.env.LINE_CHANNEL_ACCESS_TOKEN;
const IS_PRODUCTION = process.env.NODE_ENV === "production";
const MAX_LINE_IMAGE_BYTES = 10 * 1024 * 1024;

/** Max events handled per webhook request (LINE normally sends only a few). */
const MAX_EVENTS_PER_REQUEST = 50;

/** LINE message IDs are numeric strings. */
const LINE_MESSAGE_ID_RE = /^\d{1,32}$/;

/**
 * Validate the X-Line-Signature header against the raw request body.
 * Returns false for a missing or malformed signature; never throws.
 * Callers must handle the "no channel secret configured" case themselves.
 */
export function validateLineSignature(
  rawBody: Buffer,
  signature: string | undefined,
  channelSecret: string
): boolean {
  if (!signature || typeof signature !== "string") return false;

  const expected = Buffer.from(
    crypto.createHmac("sha256", channelSecret).update(rawBody).digest("base64"),
    "utf8"
  );
  const received = Buffer.from(signature, "utf8");

  // timingSafeEqual throws a RangeError when lengths differ — compare first.
  if (expected.length !== received.length) return false;
  return crypto.timingSafeEqual(expected, received);
}

/**
 * Download an image message content from the LINE Content API and save to disk.
 * Returns the local URL path, or undefined if download fails / no access token.
 */
async function downloadLineImage(messageId: string): Promise<string | undefined> {
  if (!LINE_CHANNEL_ACCESS_TOKEN) {
    console.warn("[LINE Webhook] LINE_CHANNEL_ACCESS_TOKEN not set — cannot download image");
    return undefined;
  }

  if (!LINE_MESSAGE_ID_RE.test(messageId)) {
    console.warn("[LINE Webhook] Ignoring image with malformed message id");
    return undefined;
  }

  try {
    const response = await fetch(
      `https://api-data.line.me/v2/bot/message/${messageId}/content`,
      {
        headers: { Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}` },
      }
    );

    if (!response.ok) {
      console.error(`[LINE Webhook] Failed to download image for message ${messageId}: ${response.status}`);
      return undefined;
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_LINE_IMAGE_BYTES) {
      console.warn(`[LINE Webhook] Image for message ${messageId} too large (${buffer.length} bytes)`);
      return undefined;
    }
    // Only store real JPEG/PNG content, with an extension chosen by us.
    let ext: string;
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      ext = ".jpg";
    } else if (
      buffer.length >= 4 &&
      buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    ) {
      ext = ".png";
    } else {
      console.warn(`[LINE Webhook] Content for message ${messageId} is not a JPEG/PNG image — not stored`);
      return undefined;
    }
    const filename = `line-${messageId}-${Date.now()}${ext}`;
    const filePath = path.join(UPLOAD_DIR, filename);

    if (!fs.existsSync(UPLOAD_DIR)) {
      fs.mkdirSync(UPLOAD_DIR, { recursive: true });
    }

    fs.writeFileSync(filePath, buffer);
    return `/uploads/${filename}`;
  } catch (err) {
    console.error("[LINE Webhook] Error downloading image:", err);
    return undefined;
  }
}

/**
 * Reply to a LINE message using the reply token (free, no push quota).
 */
async function replyLineMessage(replyToken: string, text: string): Promise<void> {
  if (!LINE_CHANNEL_ACCESS_TOKEN) return;
  try {
    await fetch("https://api.line.me/v2/bot/message/reply", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}`,
      },
      body: JSON.stringify({ replyToken, messages: [{ type: "text", text }] }),
    });
  } catch (err) {
    console.error("[LINE Webhook] Failed to reply:", err);
  }
}

/**
 * Fetch a LINE user's profile picture URL via the Messaging API.
 */
async function fetchLineProfilePicture(lineUserId: string): Promise<string | undefined> {
  if (!LINE_CHANNEL_ACCESS_TOKEN) return undefined;
  try {
    const res = await fetch(`https://api.line.me/v2/bot/profile/${lineUserId}`, {
      headers: { Authorization: `Bearer ${LINE_CHANNEL_ACCESS_TOKEN}` },
    });
    if (!res.ok) return undefined;
    const profile = (await res.json()) as { pictureUrl?: string };
    return profile.pictureUrl;
  } catch {
    return undefined;
  }
}

// Matches "LINK A1B2C3" / "link a1b2c3" / bare "A1B2C3" (6 chars, unambiguous alphabet)
const LINK_MESSAGE_RE = /^(?:LINK[\s:-]*)?([A-HJ-NP-Z2-9]{6})$/i;

/**
 * Handle a text message: if it carries a link code, bind the sender's LINE
 * account to the matching customer record and reply with the result.
 */
async function handleLinkTextMessage(
  text: string,
  lineUserId: string,
  replyToken: string | undefined
): Promise<boolean> {
  const match = text.trim().match(LINK_MESSAGE_RE);
  if (!match) return false;

  const code = match[1]!.toUpperCase();
  const pictureUrl = await fetchLineProfilePicture(lineUserId);
  const customer = await linkCustomerByCode(code, lineUserId, pictureUrl);

  if (customer) {
    console.log(`[LINE Webhook] Linked LINE user ${lineUserId} to customer ${customer.id}`);
    auditSystem({
      action: "link",
      entity: "customers",
      entityId: customer.id,
      // No name: the log outlives the erasure of a customer
      summary: "ลูกค้าเชื่อมบัญชี LINE ผ่านรหัสในแชท OA",
    });
    if (replyToken) {
      await replyLineMessage(
        replyToken,
        `เชื่อมต่อบัญชี LINE สำเร็จ! ✅\nคุณ ${customer.name} จะได้รับการแจ้งเตือนค่างวดและใบเสร็จผ่าน LINE นี้ และสามารถส่งสลิปโอนเงินเข้ามาในแชทนี้ได้เลยครับ 🏍️`
      );
    }
  } else {
    console.warn(`[LINE Webhook] Link code ${code} not found or expired (user ${lineUserId})`);
    if (replyToken) {
      await replyLineMessage(
        replyToken,
        `รหัสเชื่อมต่อไม่ถูกต้องหรือหมดอายุแล้ว ⚠️\nกรุณาติดต่อเจ้าหน้าที่เพื่อขอรหัสใหม่ หรือสแกน QR Code จากหน้าจอเจ้าหน้าที่อีกครั้งครับ`
      );
    }
  }
  return true;
}

// LINE Webhook types (minimal)
interface LineMessageEvent {
  type: "message";
  source: { type: string; userId?: string; groupId?: string; roomId?: string };
  message: { type: string; id: string; text?: string };
  replyToken?: string;
  timestamp: number;
}

interface LineWebhookPayload {
  destination: string;
  events: LineMessageEvent[];
}

/** One message: a link code, or the picture of a payment slip. Everything else is ignored. */
async function handleEvent(event: LineMessageEvent): Promise<void> {
  if (!event || event.type !== "message" || !event.message) return;

  const lineUserId = event.source?.userId;
  if (!lineUserId || typeof lineUserId !== "string") return;

  // Text messages: account-link codes ("LINK A1B2C3")
  if (event.message.type === "text" && typeof event.message.text === "string") {
    await handleLinkTextMessage(event.message.text, lineUserId, event.replyToken);
    return;
  }

  // Image messages: payment slips
  if (event.message.type !== "image") return;

  const messageId = event.message.id;
  if (typeof messageId !== "string" || !LINE_MESSAGE_ID_RE.test(messageId)) {
    console.warn("[LINE Webhook] Ignoring image event with malformed message id");
    return;
  }

  const slipImageUrl = await downloadLineImage(messageId);

  const result = await createLinePayment({
    lineUserId,
    lineMessageId: messageId,
    slipImageUrl,
  });

  if (result.result === "created") {
    console.log(
      `[LINE Webhook] Auto-created payment ${result.payment.id} for customer ${result.customer.id} installment ${result.installment.id}`
    );
  } else if (result.result === "no_installment") {
    console.warn(`[LINE Webhook] Slip from customer ${result.customer.id}, who has no open installment`);
    if (event.replyToken) {
      await replyLineMessage(event.replyToken, "ไม่พบงวดที่ค้างชำระ กรุณาติดต่อร้าน");
    }
  } else if (result.result === "unknown_sender") {
    console.warn(`[LINE Webhook] No customer is linked to LINE user ${lineUserId}`);
    // Only in a chat with the shop: pictures in a group are not slips
    if (event.replyToken && event.source.type === "user") {
      await replyLineMessage(
        event.replyToken,
        "บัญชี LINE นี้ยังไม่ได้เชื่อมกับข้อมูลลูกค้าของร้าน กรุณาแจ้งร้านเพื่อเชื่อมต่อก่อนส่งสลิป"
      );
    }
  }
}

/**
 * POST /api/v1/webhooks/line
 *
 * Receives LINE Messaging API webhook events.
 * When a user sends an image message, auto-creates an unverified Payment record
 * matched by the customer's line_id.
 *
 * Uses express.raw() middleware so the raw body is available for HMAC-SHA256 validation.
 */
lineWebhookRouter.post(
  "/",
  // Size-limited raw body parser: the signature is computed over the exact bytes.
  // (This router is mounted before express.json() in index.ts.)
  express.raw({ type: "*/*", limit: "1mb" }),
  async (req: Request, res: Response) => {
    try {
      const rawBody: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);

      if (!LINE_CHANNEL_SECRET) {
        if (IS_PRODUCTION) {
          console.error("[LINE Webhook] LINE_CHANNEL_SECRET not set — rejecting webhook in production");
          res.status(503).json({ error: "LINE webhook is not configured" });
          return;
        }
        console.warn("[LINE Webhook] LINE_CHANNEL_SECRET not set — skipping signature validation (dev only)");
      } else {
        const signatureHeader = req.headers["x-line-signature"];
        const signature = Array.isArray(signatureHeader) ? undefined : signatureHeader;
        if (!validateLineSignature(rawBody, signature, LINE_CHANNEL_SECRET)) {
          res.status(401).json({ error: "Invalid signature" });
          return;
        }
      }

      let payload: LineWebhookPayload | undefined;
      try {
        payload = JSON.parse(rawBody.toString("utf8")) as LineWebhookPayload;
      } catch {
        res.status(400).json({ error: "Invalid JSON body" });
        return;
      }

      if (!payload?.events || !Array.isArray(payload.events)) {
        // Webhook verification call from LINE (empty events)
        res.status(200).json({ ok: true });
        return;
      }

      const events = payload.events.slice(0, MAX_EVENTS_PER_REQUEST);
      if (payload.events.length > MAX_EVENTS_PER_REQUEST) {
        console.warn(
          `[LINE Webhook] Received ${payload.events.length} events — processing only the first ${MAX_EVENTS_PER_REQUEST}`
        );
      }

      for (const event of events) {
        try {
          await handleEvent(event);
        } catch (err) {
          // One bad event must not lose the others. LINE does not send an event
          // again by itself, so the customer has to
          console.error("[LINE Webhook] Event failed:", err);
          if (event?.replyToken) {
            const what = event.message?.type === "image" ? "ส่งสลิป" : "ส่งข้อความ";
            await replyLineMessage(event.replyToken, `ระบบขัดข้องชั่วคราว กรุณา${what}อีกครั้ง`);
          }
        }
      }

      res.status(200).json({ ok: true });
    } catch (err) {
      console.error("[LINE Webhook] Error handling webhook:", err);
      if (!res.headersSent) {
        res.status(500).json({ error: "Internal server error" });
      }
    }
  }
);
