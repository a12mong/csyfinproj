import type { Request, Response, NextFunction } from "express";
import { resolveUserPermissions } from "./auth.js";
import { applyResponsePolicy, type ResponsePolicy } from "./response-policy.js";

const STRICTEST: ResponsePolicy = { maskPii: true, hideCost: true };

/**
 * Express middleware: wraps res.json so every JSON payload is passed through
 * the policy. Permission is resolved at send time (after requireAuth has
 * populated req.user). Unauthenticated/public responses get the strictest one.
 */
export function pdpaResponseMask(req: Request, res: Response, next: NextFunction): void {
  const originalJson = res.json.bind(res);

  res.json = ((body: unknown) => {
    const send = (policy: ResponsePolicy) => {
      let safe: unknown;
      try {
        safe = applyResponsePolicy(body, policy);
      } catch (err) {
        // Never fall back to the unprotected body
        console.error("[PDPA] response policy error:", err);
        res.status(500);
        safe = { error: "เกิดข้อผิดพลาดในระบบ กรุณาลองใหม่" };
      }
      originalJson(safe);
    };

    if (!req.user) {
      send(STRICTEST);
      return res;
    }

    resolveUserPermissions(req.user.sub, req.user.role)
      .then(
        (perms) => ({
          maskPii: !perms["customers.view_pii"],
          hideCost: !perms["inventory.view_cost_price"],
        }),
        () => STRICTEST
      )
      .then(send)
      .catch(next);

    return res;
  }) as Response["json"];

  next();
}
