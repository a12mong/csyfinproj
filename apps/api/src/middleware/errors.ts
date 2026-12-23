import type { Request, Response, NextFunction } from "express";
import { fromDatabaseText } from "../lib/http-error.js";

/**
 * Safety net for handlers that answer a caught error's own message: a 5xx whose
 * text comes from the database layer is logged and replaced, and gets the right
 * status when its cause is known (duplicate, value too long). Handlers should
 * use sendError, which does this from the error itself.
 */
export function hideDatabaseErrors(req: Request, res: Response, next: NextFunction): void {
  const originalJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    const text = (body as { error?: unknown } | null | undefined)?.error;
    const safe = res.statusCode >= 500 && typeof text === "string" ? fromDatabaseText(text) : null;
    if (!safe) return originalJson(body);
    console.error(`[API] ${req.method} ${req.originalUrl}:`, text);
    res.status(safe.status);
    return originalJson({ error: safe.message });
  }) as Response["json"];
  next();
}
