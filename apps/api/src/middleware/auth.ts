import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { prisma } from "../lib/prisma.js";

export interface AuthPayload {
  sub: string;
  email: string;
  role: "admin" | "staff" | "viewer";
  /** Assigned Role row (role tree). Filled from the DB by requireAuth. */
  roleId?: string | null;
  /** users.token_version when the token was made; a token without it counts as 0 */
  tv?: number;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

const JWT_SECRET = (() => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    console.error("FATAL: JWT_SECRET environment variable must be set and at least 32 characters long. Exiting.");
    process.exit(1);
  }
  return secret;
})();

const SESSION_EXPIRED = "เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่";
const FORBIDDEN = "ไม่มีสิทธิ์ทำรายการนี้";
const INTERNAL_ERROR = "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่";

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  // Accept token from Authorization header (API clients) or HttpOnly cookie (web app)
  const token = authHeader?.startsWith("Bearer ")
    ? authHeader.slice(7)
    : (req.cookies as Record<string, string | undefined>)?.token;

  if (!token) {
    res.status(401).json({ error: "กรุณาเข้าสู่ระบบ" });
    return;
  }
  let payload: AuthPayload;
  try {
    payload = jwt.verify(token, JWT_SECRET) as AuthPayload;
  } catch {
    res.status(401).json({ error: SESSION_EXPIRED });
    return;
  }
  if (!payload || typeof payload.sub !== "string") {
    res.status(401).json({ error: SESSION_EXPIRED });
    return;
  }

  // Verify the user account is still active, and take role/roleId from the
  // DB rather than the token so a demotion takes effect immediately (the JWT
  // can live for 8h). requireRole / requirePermission read req.user.role.
  prisma.user.findUnique({
    where: { id: payload.sub },
    select: { active: true, role: true, roleId: true, tokenVersion: true },
  })
    .then((user) => {
      if (!user || !user.active) {
        res.status(401).json({ error: "บัญชีนี้ถูกปิดใช้งานหรือไม่มีอยู่แล้ว" });
        return;
      }
      // Raised when the password is reset or changed: sessions opened before end
      if ((payload.tv ?? 0) !== user.tokenVersion) {
        res.status(401).json({ error: SESSION_EXPIRED });
        return;
      }
      req.user = { ...payload, role: user.role, roleId: user.roleId };
      next();
    })
    .catch(() => {
      res.status(500).json({ error: INTERNAL_ERROR });
    });
}

export function requireRole(...roles: Array<"admin" | "staff" | "viewer">) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "กรุณาเข้าสู่ระบบ" });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: FORBIDDEN });
      return;
    }
    next();
  };
}

type PermissionPage =
  | "dashboard"
  | "inventory"
  | "receiving"
  | "sales"
  | "customers"
  | "contracts"
  | "finance"
  | "payments"
  | "settings"
  | "cash_drawer";

/**
 * Resolve the effective permission map for the requesting user, using their
 * assigned Role (tree with inheritance) and falling back to the legacy enum
 * for users not yet assigned a Role row. Admins always get everything.
 */
export async function resolveUserPermissions(
  userId: string,
  enumRole: "admin" | "staff" | "viewer"
): Promise<Record<string, boolean>> {
  const { getEffectivePermissions, legacyEnumPermissions } = await import(
    "../modules/roles/roles.service.js"
  );
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { roleId: true },
  });
  if (user?.roleId) {
    return getEffectivePermissions(user.roleId);
  }
  return legacyEnumPermissions(enumRole);
}

/** A role-tree permission, e.g. "payments.view" */
export type PermissionKey = `${PermissionPage}.${string}`;

/** Whether the signed-in user has the permission. False when nobody is signed in. */
export async function userCan(req: Request, key: PermissionKey): Promise<boolean> {
  if (!req.user) return false;
  const perms = await resolveUserPermissions(req.user.sub, req.user.role);
  return perms[key] === true;
}

/**
 * Middleware that lets a user through who has at least one of the permissions.
 * Must be used AFTER requireAuth.
 */
export function requireAnyPermission(...keys: PermissionKey[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: "กรุณาเข้าสู่ระบบ" });
      return;
    }

    resolveUserPermissions(req.user.sub, req.user.role)
      .then((perms) => {
        if (!keys.some((key) => perms[key])) {
          res.status(403).json({ error: `${FORBIDDEN} (${keys.join(", ")})` });
          return;
        }
        next();
      })
      .catch(() => {
        res.status(500).json({ error: INTERNAL_ERROR });
      });
  };
}

/** Middleware that checks one role-tree permission. Must be used AFTER requireAuth. */
export function requirePermission(page: PermissionPage, action: string) {
  return requireAnyPermission(`${page}.${action}`);
}
