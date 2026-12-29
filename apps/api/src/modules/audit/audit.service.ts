import type { Request, Response, NextFunction } from "express";
import { loginIdentifier } from "../auth/index.js";
import { getSetting, isSettingKey, SETTING_KEYS } from "../settings/index.js";
import { maskEmail, maskIdCard, maskPhone } from "../../lib/mask.js";
import { prisma } from "../../lib/prisma.js";

// Keys stripped or masked before anything is written to the audit trail
const STRIP_KEYS = new Set([
  "password",
  "newPassword",
  "new_password",
  "current_password",
  "passwordHash",
  "token",
  "channel_access_token",
  "channel_secret",
]);
const MASK_RULES: Record<string, (v: string) => string> = {
  idCardNumber: maskIdCard,
  id_card_number: maskIdCard,
  phone: maskPhone,
  email: maskEmail,
  lineId: () => "U***",
  line_id: () => "U***",
};

export function maskForAudit(value: unknown, depth = 0): unknown {
  if (depth > 4 || value == null) return value;
  if (Array.isArray(value)) return value.map((v) => maskForAudit(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (STRIP_KEYS.has(k)) {
        out[k] = "[ซ่อน]";
      } else if (k in MASK_RULES && typeof v === "string") {
        out[k] = MASK_RULES[k]!(v);
      } else {
        out[k] = maskForAudit(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

// ─── Entity naming (Thai) from URL path ───────────────────────────────────────

const ENTITY_LABELS: Record<string, string> = {
  auth: "การเข้าสู่ระบบ",
  motorcycles: "รถจักรยานยนต์",
  "bike-cards": "รหัสรุ่นรถ",
  addons: "สินค้า/บริการเสริม",
  "delivery-notes": "ใบรับสินค้า",
  "bike-receivings": "ใบรับรถ",
  "purchase-invoices": "ใบกำกับภาษีซื้อ",
  "tax-invoices": "ใบกำกับภาษีขาย",
  "invoice-categories": "หมวดการปรับยอดใบกำกับ",
  sales: "รายการขาย",
  "wholesale-bills": "บิลขายส่ง",
  "promotion-fees": "ค่าส่งเสริมการขาย",
  deposits: "มัดจำและเงินฝาก",
  receipts: "ใบเสร็จรับเงิน",
  customers: "ลูกค้า",
  contracts: "สัญญา",
  "contract-imports": "นำเข้าสัญญาจาก Excel",
  installments: "งวดชำระ",
  "late-fees": "ค่าปรับ",
  payments: "การรับชำระ",
  finance: "การเงิน",
  "cash-drawer": "รายการเบ็ดเตล็ด",
  notifications: "การแจ้งเตือน",
  "line-account": "การเชื่อมต่อ LINE",
  users: "ผู้ใช้งาน",
  roles: "บทบาท",
  settings: "การตั้งค่า",
  reports: "รายงาน",
  webhooks: "LINE webhook",
};

const ACTION_LABELS: Record<string, string> = {
  POST: "สร้าง/ดำเนินการ",
  PATCH: "แก้ไข",
  PUT: "แก้ไข",
  DELETE: "ลบ",
};

/** What each route with its own meaning does, `:id` standing for any record id. */
const ROUTE_ACTIONS: Record<string, string> = {
  "POST auth/login": "เข้าสู่ระบบ",
  "POST auth/logout": "ออกจากระบบ",
  "POST auth/change-password": "เปลี่ยนรหัสผ่าน",
  "POST auth/register": "สร้างผู้ใช้งาน",
  "PUT users/:id/permissions": "กำหนดสิทธิ์เฉพาะผู้ใช้",
  "PATCH users/:id/reset-password": "ตั้งรหัสผ่านใหม่ให้ผู้ใช้",
  "PATCH users/:id/reactivate": "เปิดใช้งานผู้ใช้อีกครั้ง",
  // The account is switched off, not deleted
  "DELETE users/:id": "ปิดใช้งานผู้ใช้",
  "PUT roles/:id/permissions": "กำหนดสิทธิ์ของบทบาท",
  "POST bike-cards": "เพิ่มรหัสรุ่นรถ",
  "PUT bike-cards/:id": "แก้รหัสรุ่นรถ",
  "DELETE bike-cards/:id": "ลบรหัสรุ่นรถ",
  "PUT motorcycles/prices": "ตั้งราคาขายรถ",
  "POST bike-receivings": "เปิดใบรับรถ",
  "POST bike-receivings/:id/files": "เพิ่มรูปใบส่งของ",
  "POST bike-receivings/:id/bikes": "เพิ่มรถในใบรับ",
  "PATCH bike-receivings/:id/bikes": "แก้ข้อมูลรถในใบรับ",
  "DELETE bike-receivings/:id/bikes/:id": "ลบรถออกจากใบรับ",
  "POST bike-receivings/:id/bikes/:id/photos": "เพิ่มรูปรถในใบรับ",
  "DELETE bike-receivings/:id/bikes/:id/photos/:id": "ลบรูปรถในใบรับ",
  "POST bike-receivings/:id/submit": "ส่งใบรับรถให้ผู้จัดการ",
  "POST bike-receivings/:id/return": "ส่งใบรับรถกลับให้ตรวจใหม่",
  "POST bike-receivings/:id/approve": "อนุมัติรถเข้าสต็อก",
  "POST bike-receivings/:id/cancel": "ยกเลิกใบรับรถ",
  "POST purchase-invoices/:id/cancel": "ยกเลิกใบกำกับภาษีซื้อ",
  "POST purchase-invoices/:id/files": "แนบไฟล์ใบกำกับภาษีซื้อ",
  "POST tax-invoices/:id/adjustments": "ปรับยอดใบกำกับภาษีขาย",
  "POST tax-invoices/:id/adjustments/:id/reverse": "ยกเลิกการปรับยอดใบกำกับภาษีขาย",
  "POST customers/:id/line-link-code": "ออกรหัสเชื่อม LINE ใหม่",
  "POST customers/:id/link-line": "เชื่อม LINE",
  "POST customers/:id/unlink-line": "ยกเลิกการเชื่อม LINE",
  "POST customers/:id/anonymize": "ปกปิดข้อมูลลูกค้า",
  "POST customers/:id/documents": "เพิ่มเอกสารลูกค้า",
  "PUT contracts/:id/schedule": "แก้ตารางค่างวด",
  "POST contracts/:id/generate-installments": "สร้างตารางค่างวด",
  "POST contract-imports": "นำเข้าสัญญาจาก Excel",
  "POST contract-imports/preview": "ตรวจไฟล์สัญญาก่อนนำเข้า",
  "PATCH contract-imports/incomplete/:id": "เติมข้อมูลสัญญานำเข้า",
  "PUT late-fees/default": "ตั้งค่าปรับเริ่มต้น",
  "POST late-fees/apply-default": "ใช้ค่าปรับเริ่มต้นกับสัญญาที่ยังไม่ได้ตั้ง",
  "PUT late-fees/contracts/:id": "ตั้งค่าปรับของสัญญา",
  "POST late-fees/contracts/:id/waive": "ยกเว้นค่าปรับ",
  "POST payments": "บันทึกการรับชำระ",
  "POST sales/:id/finance-money": "บันทึกเงินที่ไฟแนนซ์โอนเข้า",
  "PUT sales/:id/commission": "ระบุค่าคอมจากไฟแนนซ์",
  "POST sales/commission-transfers": "บันทึกเงินโอนค่าคอมหลายคัน",
  "POST wholesale-bills": "ออกบิลขายส่ง",
  "POST wholesale-bills/:id/cancel": "ยกเลิกบิลขายส่งหรือรถในบิล",
  "POST wholesale-bills/:id/tax-invoice": "ออกใบกำกับภาษีของบิลขายส่ง",
  "POST promotion-fees": "บันทึกค่าส่งเสริมการขายจากไฟแนนซ์",
  "PUT promotion-fees/:id": "แก้ค่าส่งเสริมการขายจากไฟแนนซ์",
  "POST promotion-fees/:id/tax-invoice": "ออกใบกำกับภาษีค่าส่งเสริมการขาย",
  "POST promotion-fees/:id/money": "บันทึกเงินค่าส่งเสริมการขายเข้าบัญชี",
  "POST promotion-fees/:id/cancel": "ยกเลิกค่าส่งเสริมการขาย",
  "POST deposits": "รับเงินมัดจำหรือเงินฝาก",
  "POST receipts": "ออกใบเสร็จรับเงิน",
  "POST receipts/:id/void": "ยกเลิกใบเสร็จรับเงิน",
  "POST cash-drawer/start": "ตั้งยอดเงินเริ่มต้นในเก๊ะ",
  "POST cash-drawer/entries": "บันทึกเงินเข้าออกเก๊ะ",
  "PATCH cash-drawer/entries/:id": "แก้ไขรายการเงินในเก๊ะ",
  "POST cash-drawer/counts": "ส่งยอดนับเงินในเก๊ะ",
  "POST finance/reminders/bulk": "ส่งแจ้งเตือนค่างวดหลายราย",
  "POST finance/reminders/:id": "ส่งแจ้งเตือนค่างวด",
  "PUT settings/shop": "แก้ไขข้อมูลร้าน",
  "POST reports/sets": "สร้างชุดรายงาน",
  "PUT reports/sets/:id": "แก้ไขชุดรายงาน",
  "DELETE reports/sets/:id": "ลบชุดรายงาน",
  "PUT line-account": "เปลี่ยน Channel Access Token / Channel Secret ของ LINE",
  "DELETE line-account": "กลับไปใช้ค่า LINE เริ่มต้นของระบบ",
  "POST line-account/check": "เช็คการเชื่อมต่อ LINE",
  "POST notifications/send-reminders": "ส่งแจ้งเตือนค่างวดที่ใกล้ครบกำหนด",
  "POST notifications/send-greeting": "ส่งข้อความทักทายทาง LINE",
};

/** A record closed, cancelled or received is saved by the same route as any other edit. */
const STATUS_ACTIONS: Record<string, string> = {
  "sales cancelled": "ยกเลิกรายการขาย",
  "sales completed": "ปิดรายการขาย",
  "contracts cancelled": "ยกเลิกสัญญา",
  "contracts completed": "ปิดสัญญา",
  "contracts defaulted": "ตั้งสัญญาเป็นผิดนัดชำระ",
  "contracts active": "เปิดสัญญากลับเป็นกำลังผ่อน",
  "delivery-notes verified": "ตรวจรับเข้าสต็อก",
  "delivery-notes cancelled": "ยกเลิกใบรับสินค้า",
};

const DEPOSIT_ACTIONS: Record<string, string> = {
  refund: "คืนเงินมัดจำหรือเงินฝาก",
  fee_paid: "จ่ายค่าโอนเล่มแทนลูกค้า",
  kept: "ร้านเก็บเงินมัดจำไว้",
};

const PLAIN_ACTIONS: Record<string, string> = { POST: "สร้าง", PATCH: "แก้ไข", PUT: "แก้ไข", DELETE: "ลบ" };

const RECORD_ID = /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i;

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => (value && typeof value === "object" ? (value as Fields) : {});
const textOf = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, 100) : "");

export interface AuditCall {
  method: string;
  /** Path under /api/v1, split at the slashes */
  segments: string[];
  body?: unknown;
  statusCode: number;
  /** `data` of a successful answer */
  data?: unknown;
}

function actionText({ method, segments, body }: AuditCall): string {
  const entity = segments[0] ?? "unknown";
  const label = ENTITY_LABELS[entity] ?? entity;
  const route = segments.map((s) => (RECORD_ID.test(s) ? ":id" : s)).join("/");
  const sent = fieldsOf(body);

  if (route === "payments/:id/verify" && typeof sent.verified === "boolean") {
    return sent.verified ? "อนุมัติการรับชำระ" : "ปฏิเสธการรับชำระ";
  }
  if (entity === "cash-drawer" && segments.at(-1) === "decide" && typeof sent.approved === "boolean") {
    const what = segments[1] === "counts" ? "ยอดนับเงินในเก๊ะ" : "รายการเงินในเก๊ะ";
    return `${sent.approved ? "อนุมัติ" : segments[1] === "counts" ? "ตีกลับ" : "ปฏิเสธ"}${what}`;
  }
  if (route === "deposits/:id/payouts") return DEPOSIT_ACTIONS[textOf(sent.kind)] ?? "จ่ายเงินฝากลูกค้า";
  if (route === "deposits/:id/payouts/:id/decide" && typeof sent.approved === "boolean") {
    return `${sent.approved ? "อนุมัติ" : "ปฏิเสธ"}การจ่ายเงินฝากลูกค้า`;
  }
  if (route === "bike-receivings/:id/scan") return `สแกนรับรถ ${textOf(sent.code)}`;
  if (route === "bike-receivings/:id/bikes/:id/received") {
    return sent.received === true ? "เทียบเลขกับตัวรถแล้วหนึ่งคัน" : "ยกเลิกการสแกนรถหนึ่งคัน";
  }
  if (route === "bike-receivings/:id/bikes/:id/missing") {
    return sent.missing === true ? "บันทึกว่ารถหนึ่งคันไม่ได้มา" : "บันทึกว่ารถหนึ่งคันมาแล้ว";
  }
  if (entity === "purchase-invoices" && (method === "PUT" || route === entity) && sent.confirm === true) {
    return "ยืนยันใบกำกับภาษีซื้อและบันทึกต้นทุนรถ";
  }
  if (route === "addons/:id" && method === "PATCH") {
    const { stock_delta: delta, stock_qty: counted, expected_stock_qty: before } = sent;
    if (typeof delta === "number") return `ปรับสต็อก ${delta > 0 ? "+" : ""}${delta}`;
    if (typeof counted === "number") return `ตั้งสต็อกเป็น ${counted}${typeof before === "number" ? ` (เดิม ${before})` : ""}`;
  }
  const special =
    (method === "PATCH" && route === `${entity}/:id` && STATUS_ACTIONS[`${entity} ${textOf(sent.status)}`]) ||
    ROUTE_ACTIONS[`${method} ${route}`];
  if (special) return special;
  if (entity === "settings" && isSettingKey(segments[1] ?? "")) return `${PLAIN_ACTIONS[method]}${label}`;

  const plain = route === entity || route === `${entity}/:id`;
  if (plain && ENTITY_LABELS[entity] && PLAIN_ACTIONS[method]) return `${PLAIN_ACTIONS[method]}${label}`;
  const rest = segments.slice(1).filter((s) => !RECORD_ID.test(s)).join("/");
  return `${ACTION_LABELS[method] ?? method} ${label}${rest ? ` (${rest})` : ""}`;
}

/** Document numbers and names that staff know the record by; only the fields named here. */
function referenceFrom(entity: string, source: Fields): string {
  const contract = fieldsOf(source.contract);
  const invoice = fieldsOf(Array.isArray(source.taxInvoices) ? source.taxInvoices[0] : undefined);
  const parts = [
    textOf(source.contractNumber ?? source.contract_number ?? contract.contractNumber),
    textOf(source.noteNumber ?? source.note_number ?? fieldsOf(source.note).note_number),
    textOf(source.invoiceNumber ?? source.invoice_number ?? invoice.invoiceNumber),
    textOf(source.doc_number),
    textOf(source.bill_number),
    textOf(source.fee_number),
    textOf(source.deposit_number),
    textOf(source.receipt_number),
  ];
  if (entity === "addons") parts.push([textOf(source.sku), textOf(source.name)].filter(Boolean).join(" "));
  if (entity === "roles" || entity === "users" || entity === "reports" || entity === "invoice-categories") parts.push(textOf(source.name));
  if (entity === "motorcycles" || entity === "sales") {
    const bike = entity === "sales" ? fieldsOf(source.motorcycle) : source;
    const { brand, model, color, chassisNumber, chassis_number, engineNumber, engine_number } = bike;
    parts.push([brand, model, color, chassisNumber ?? chassis_number, engineNumber ?? engine_number].map(textOf).filter(Boolean).join(" "));
  }
  return [...new Set(parts.filter(Boolean))].join(" · ");
}

function referenceText({ segments, body, data }: AuditCall): string {
  const [entity = "unknown", second = ""] = segments;
  // The log outlives the erasure of a customer: never who it was
  if (entity === "customers" || entity === "auth" || segments[2] === "verify") return "";
  if (entity === "settings") return isSettingKey(second) ? SETTING_KEYS[second].label : "";
  return referenceFrom(entity, fieldsOf(data)) || referenceFrom(entity, fieldsOf(body));
}

/** One Thai line: what was done, to which record, and whether it failed. */
export function describeAudit(call: AuditCall): string {
  const reference = referenceText(call);
  const failed = call.statusCode >= 400 ? " — ไม่สำเร็จ" : "";
  return `${actionText(call)}${reference && ` · ${reference}`}`.slice(0, 500 - failed.length) + failed;
}

/** Who did it. A sign-in that failed has no user, only what was typed. */
function actorName(req: Request, segments: string[]): string | null {
  if (req.user) return req.user.email;
  if (segments[0] !== "auth" || segments[1] !== "login") return null;
  return loginIdentifier(req.body).slice(0, 255) || null;
}

/**
 * Express middleware: records every mutating API call (POST/PATCH/PUT/DELETE)
 * into audit_logs after the response finishes. Request bodies are PDPA-masked
 * before storage. Fire-and-forget — never blocks or fails the request.
 */
export function auditTap(req: Request, res: Response, next: NextFunction): void {
  if (!["POST", "PATCH", "PUT", "DELETE"].includes(req.method)) {
    next();
    return;
  }
  // LINE webhook is high-volume machine traffic; linking is logged separately
  if (req.path.startsWith("/webhooks/")) {
    next();
    return;
  }

  // Reads a document into the form without saving anything
  if (req.path === "/delivery-notes/read" || req.path === "/purchase-invoices/read") {
    next();
    return;
  }

  // The customer page asks for the link code that works now each time it opens
  if (/^\/customers\/[^/]+\/line-link-code$/.test(req.path) && fieldsOf(req.body).renew !== true) {
    next();
    return;
  }

  const startedPath = req.path;
  // Numbers and names for the summary, and a new record's id, are only in the answer
  let answer: unknown;
  let createdId: string | null = null;
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.statusCode < 300) answer = fieldsOf(body).data;
    const { id } = fieldsOf(answer);
    if (res.statusCode === 201 && typeof id === "string") createdId = id.slice(0, 64);
    return originalJson(body);
  }) as Response["json"];

  res.on("finish", () => {
    try {
      const segments = startedPath.split("/").filter(Boolean);
      const entityKey = segments[0] ?? "unknown";
      // Pull a plausible entity id out of the path (uuid segment)
      const pathId = segments.find((s) => RECORD_ID.test(s)) ?? null;
      const entityId = pathId ?? createdId;

      const summary = describeAudit({
        method: req.method,
        segments,
        body: req.body,
        statusCode: res.statusCode,
        data: answer,
      });

      // A refused setting may be something else, such as LINE's token pasted into the wrong box
      const refusedSetting = entityKey === "settings" && res.statusCode >= 400;
      const body =
        !refusedSetting && req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)
          ? (maskForAudit(req.body) as object)
          : undefined;

      prisma.auditLog
        .create({
          data: {
            userId: req.user?.sub ?? null,
            userName: actorName(req, segments),
            action: req.method.toLowerCase(),
            entity: entityKey.slice(0, 60),
            entityId,
            summary,
            changes: body as never,
            ipAddress:
              (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() ??
              req.socket?.remoteAddress ??
              null,
            statusCode: res.statusCode,
          },
        })
        .catch((err) => console.error("[Audit] failed to write log:", err));
    } catch (err) {
      console.error("[Audit] tap error:", err);
    }
  });
  next();
}

/** Direct audit entry for system events (e.g. LINE webhook account link). */
export async function auditSystem(entry: {
  action: string;
  entity: string;
  entityId?: string;
  summary: string;
}) {
  try {
    await prisma.auditLog.create({
      data: {
        action: entry.action.slice(0, 20),
        entity: entry.entity.slice(0, 60),
        entityId: entry.entityId ?? null,
        summary: entry.summary.slice(0, 500),
      },
    });
  } catch (err) {
    console.error("[Audit] failed to write system log:", err);
  }
}

// ─── Retention cleanup ────────────────────────────────────────────────────────

/**
 * Delete audit logs older than the configured retention period.
 * Runs at boot and then every 24 hours.
 */
export function startAuditRetentionJob() {
  const run = async () => {
    try {
      // Never less than the setting's own minimum: a bad value stored earlier must not empty the log
      const days = Math.max(30, parseInt((await getSetting("audit_retention_days")) ?? "365") || 365);
      const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const result = await prisma.auditLog.deleteMany({
        where: { createdAt: { lt: cutoff } },
      });
      if (result.count > 0) {
        console.log(`[Audit] retention cleanup removed ${result.count} logs (> ${days} days)`);
      }
    } catch (err) {
      console.error("[Audit] retention job error:", err);
    }
  };
  run();
  setInterval(run, 24 * 60 * 60 * 1000);
}
