import type { Request, Response, NextFunction } from "express";
import { loginIdentifier } from "../modules/auth/auth.schemas.js";
import { prisma } from "./prisma.js";

// ─── PDPA masking helpers ─────────────────────────────────────────────────────

export function maskIdCard(id: string): string {
  if (!id || id.length < 6) return "*".repeat(id?.length ?? 0);
  return id.slice(0, 2) + "*".repeat(id.length - 5) + id.slice(-3);
}

export function maskPhone(phone: string): string {
  const digits = phone ?? "";
  if (digits.length < 5) return "*".repeat(digits.length);
  return digits.slice(0, 3) + "***" + digits.slice(-3);
}

export function maskEmail(email: string): string {
  const [local, domain] = (email ?? "").split("@");
  if (!domain) return "***";
  return (local ?? "").slice(0, 2) + "***@" + domain;
}

// Keys stripped or masked before anything is written to the audit trail
const STRIP_KEYS = new Set([
  "password",
  "newPassword",
  "new_password",
  "current_password",
  "passwordHash",
  "token",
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
  addons: "สินค้า/บริการเสริม",
  "delivery-notes": "ใบรับสินค้า",
  sales: "รายการขาย",
  customers: "ลูกค้า",
  contracts: "สัญญา",
  "contract-imports": "นำเข้าสัญญาจาก Excel",
  installments: "งวดชำระ",
  "late-fees": "ค่าปรับ",
  payments: "การรับชำระ",
  finance: "การเงิน",
  notifications: "การแจ้งเตือน",
  users: "ผู้ใช้งาน",
  roles: "role และสิทธิ์",
  settings: "การตั้งค่า",
  webhooks: "LINE webhook",
};

const ACTION_LABELS: Record<string, string> = {
  POST: "สร้าง/ดำเนินการ",
  PATCH: "แก้ไข",
  PUT: "แก้ไข",
  DELETE: "ลบ",
};

const AUTH_ACTIONS: Record<string, string> = {
  login: "เข้าสู่ระบบ",
  logout: "ออกจากระบบ",
  "change-password": "เปลี่ยนรหัสผ่าน",
};

/** What was done, where the method alone does not tell. */
function specialAction(segments: string[], body: unknown): string | null {
  if (segments[0] === "payments" && segments[2] === "verify") {
    const { verified } = (body ?? {}) as { verified?: unknown };
    if (typeof verified === "boolean") return verified ? "อนุมัติการรับชำระ" : "ปฏิเสธการรับชำระ";
  }
  return segments[0] === "auth" ? (AUTH_ACTIONS[segments[1] ?? ""] ?? null) : null;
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
  if (req.path === "/delivery-notes/read") {
    next();
    return;
  }

  const startedPath = req.path;
  // A new record's id is only in the answer
  let createdId: string | null = null;
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const id = (body as { data?: { id?: unknown } | null } | null | undefined)?.data?.id;
    if (res.statusCode === 201 && typeof id === "string") createdId = id.slice(0, 64);
    return originalJson(body);
  }) as Response["json"];

  res.on("finish", () => {
    try {
      const segments = startedPath.split("/").filter(Boolean);
      const entityKey = segments[0] ?? "unknown";
      // Pull a plausible entity id out of the path (uuid segment)
      const pathId = segments.find((s) => /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(s)) ?? null;
      const entityId = pathId ?? createdId;

      const entityLabel = ENTITY_LABELS[entityKey] ?? entityKey;
      const actionLabel = ACTION_LABELS[req.method] ?? req.method;
      const rest = segments.slice(1).filter((s) => s !== pathId).join("/");
      const suffix = rest ? ` (${rest})` : "";
      const ok = res.statusCode < 400;
      const what =
        specialAction(segments, req.body) ?? `${actionLabel}${entityLabel ? " " + entityLabel : ""}${suffix}`;
      const summary = `${what}${ok ? "" : " — ไม่สำเร็จ"}`;

      const body =
        req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)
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
            summary: summary.slice(0, 500),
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
      const { getSetting } = await import("../modules/settings/settings.service.js");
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
