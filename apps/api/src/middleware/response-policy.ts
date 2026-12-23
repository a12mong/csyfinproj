import { maskIdCard } from "../lib/audit.js";

/**
 * Response policy, applied to every JSON response no matter which endpoint or
 * how deeply a field is nested, so single routes never need to handle it:
 *
 * - ID card numbers are masked unless the user has `customers.view_pii`
 * - cost prices are left out unless the user has `inventory.view_cost_price`
 * - the LINE link code is left out for everyone: whoever knows it can link the
 *   customer to their own LINE account. The endpoint that makes one answers it
 *   as `code` / `expires_at`.
 */
const PII_FIELD_MASKS: Record<string, (v: string) => string> = {
  idCardNumber: maskIdCard,
  id_card_number: maskIdCard,
  // เพิ่ม field อื่นในอนาคตได้ที่นี่ เช่น:
  // phone: maskPhone,
};
const COST_FIELDS = new Set(["costPrice", "cost_price", "costVat", "cost_vat"]);
const SECRET_FIELDS = new Set([
  "lineLinkCode",
  "line_link_code",
  "lineLinkCodeExpiresAt",
  "line_link_code_expires_at",
]);

export interface ResponsePolicy {
  maskPii: boolean;
  hideCost: boolean;
}

// Only stops runaway recursion; real responses are far shallower
const MAX_DEPTH = 50;

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return (
    typeof v === "object" &&
    v !== null &&
    (v.constructor === Object || Object.getPrototypeOf(v) === null)
  );
}

/**
 * Apply the policy to a response body. Only plain objects/arrays are traversed —
 * Dates, Prisma Decimals, Buffers etc. pass through untouched so JSON
 * serialization stays identical apart from the protected fields.
 */
export function applyResponsePolicy(value: unknown, policy: ResponsePolicy, depth = 0): unknown {
  if (value == null) return value;
  if (depth > MAX_DEPTH) throw new Error("Response is nested too deeply");

  if (Array.isArray(value)) {
    return value.map((v) => applyResponsePolicy(v, policy, depth + 1));
  }

  if (isPlainObject(value)) {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_FIELDS.has(k) || (policy.hideCost && COST_FIELDS.has(k))) {
        changed = true;
      } else if (policy.maskPii && k in PII_FIELD_MASKS && typeof v === "string" && v.length > 0) {
        out[k] = PII_FIELD_MASKS[k]!(v);
        changed = true;
      } else {
        const next = applyResponsePolicy(v, policy, depth + 1);
        if (next !== v) changed = true;
        out[k] = next;
      }
    }
    return changed ? out : value;
  }

  return value;
}
