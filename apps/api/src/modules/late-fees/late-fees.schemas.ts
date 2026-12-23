import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { LATE_FEE_PERIODS, LATE_FEE_TYPES, PERIODS_OF, type LateFeeTerms } from "./late-fee.js";

const twoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

// First due date that is charged, or the day a fee is worked out for
const feeDate = businessDate({ maxFutureDays: 3660 });

/** Highest percentage each period accepts. Catches a yearly rate typed as a daily one. */
const MAX_PERCENT = { day: 5, month: 30, year: 100, once: 100 } as const;

const fields = {
  type: z.enum(LATE_FEE_TYPES),
  value: z.coerce.number().positive().max(100_000).refine(twoDecimals, { message: "value can have at most 2 decimals" }),
  period: z.enum(LATE_FEE_PERIODS),
  grace_days: z.coerce.number().int().min(0).max(60).default(0),
};

function checkUnits(
  d: { type: LateFeeTerms["type"]; period: LateFeeTerms["period"]; value: number },
  ctx: z.RefinementCtx
) {
  if (!PERIODS_OF[d.type].includes(d.period)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["period"], message: `period ${d.period} is not available for ${d.type}` });
  }
  if (d.type === "percent" && d.value > MAX_PERCENT[d.period]) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: `value is at most ${MAX_PERCENT[d.period]}` });
  }
}

const capRate = z.coerce.number().positive().max(100).refine(twoDecimals);

export const lateFeeTermsSchema = z
  .object({ ...fields, cap_rate: capRate.nullable(), round_down: z.boolean() })
  .superRefine(checkUnits);

export type LateFeeTermsInput = z.infer<typeof lateFeeTermsSchema>;

/** Body of PUT /late-fees/default; null switches late fees off for new contracts */
export const saveDefaultSchema = z.object({ terms: lateFeeTermsSchema.nullable() });

/** Body of PUT /late-fees/contracts/:id; `from` = first due date that is charged, null = all */
export const saveContractTermsSchema = z.object({
  terms: lateFeeTermsSchema.nullable(),
  from: feeDate.nullable(),
});

export const applyDefaultSchema = z.object({ from: feeDate });

export const waiveSchema = z.object({
  installment_id: z.string().uuid(),
  amount: z.number().positive().refine(twoDecimals),
  reason: z.string().trim().min(3).max(500),
});

export const asOfSchema = z.object({ as_of: feeDate.optional() });

/** Query of GET /late-fees/preview: what the terms cost on one example installment */
export const previewQuerySchema = z
  .object({
    ...fields,
    // An absent parameter means no ceiling
    cap_rate: capRate.optional(),
    round_down: z.enum(["true", "false"]).transform((v) => v === "true"),
    amount: z.coerce.number().positive().max(9_999_999),
    days: z.coerce.number().int().min(1).max(3650),
  })
  .superRefine(checkUnits);

export function toTerms(input: LateFeeTermsInput): LateFeeTerms {
  return {
    type: input.type,
    value: input.value,
    period: input.period,
    graceDays: input.grace_days,
    capRate: input.cap_rate,
    roundDown: input.round_down,
  };
}
