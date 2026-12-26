import { z } from "zod";
import type { Request } from "express";
import { userCan } from "../middleware/auth.js";
import { httpError } from "./http-error.js";

export const COST_VAT_TOO_HIGH = "ยอด VAT มากกว่าราคาทุน";

/** Zod refinement: VAT is part of a purchase, so it can never be more than the cost before VAT. */
export function checkCostVat(input: { cost_price?: number; cost_vat?: number | null }, ctx: z.RefinementCtx): void {
  if (input.cost_price !== undefined && input.cost_vat != null && input.cost_vat > input.cost_price) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["cost_vat"], message: COST_VAT_TOO_HIGH });
  }
}

/** The same check for a VAT figure sent alone, against the stored cost. */
export function assertCostVat(input: { cost_price?: number; cost_vat?: number | null }, storedCost: number): void {
  if (input.cost_price === undefined && input.cost_vat != null && input.cost_vat > storedCost) {
    throw httpError(400, COST_VAT_TOO_HIGH);
  }
}

export const canEditCost = async (req: Request): Promise<boolean> =>
  (await userCan(req, "inventory.view_cost_price")) && (await userCan(req, "inventory.edit_cost_price"));

/**
 * Request body of a stock item. Costs sent by someone who may not change them are
 * left out, and so are those of someone who may not see them: their screen never
 * showed the stored cost, so it can only be wrong.
 */
export async function bodyWithAllowedCost(req: Request): Promise<unknown> {
  const body: unknown = req.body;
  if (typeof body !== "object" || body === null || Array.isArray(body)) return body;
  if (await canEditCost(req)) return body;
  const allowed: Record<string, unknown> = { ...body };
  delete allowed["cost_price"];
  delete allowed["cost_vat"];
  return allowed;
}

/**
 * Prisma data for a change of cost price (before VAT) and its VAT. A new cost
 * without a VAT figure clears the old one, which belonged to the old cost.
 */
export function costUpdate(input: { cost_price?: number; cost_vat?: number | null }) {
  return {
    ...(input.cost_price !== undefined && { costPrice: input.cost_price }),
    ...((input.cost_price !== undefined || input.cost_vat !== undefined) && {
      costVat: input.cost_vat ?? null,
    }),
  };
}
