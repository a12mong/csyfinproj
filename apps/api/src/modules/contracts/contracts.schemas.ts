import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { lateFeeTermsSchema } from "../late-fees/late-fees.schemas.js";
import { MAX_RATE, ROUNDING_STEPS, type RoundingStep } from "./installment-schedule.js";

export const contractStatusEnum = z.enum(["active", "completed", "defaulted", "cancelled"]);

export const interestMethodEnum = z.enum(["flat_monthly", "declining_balance"]);

const roundingStep = z.coerce
  .number()
  .refine((v): v is RoundingStep => (ROUNDING_STEPS as readonly number[]).includes(v), {
    message: `installment_rounding must be one of ${ROUNDING_STEPS.join(", ")}`,
  });

const twoDecimals = (v: number) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;

const interestRate = z.coerce
  .number()
  .nonnegative()
  // The column keeps two decimals; a third would be dropped after the maths used it
  .refine(twoDecimals, { message: "interest_rate can have at most 2 decimals" });

// Staff may date a contract a little ahead, or key in an old one
const startDate = businessDate({ minYear: 2000, maxFutureDays: 366 });

const numInstallments = z.coerce.number().int().positive().max(120);

function checkRateUnit(
  data: { interest_method: z.infer<typeof interestMethodEnum>; interest_rate: number },
  ctx: z.RefinementCtx
) {
  const max = MAX_RATE[data.interest_method];
  if (data.interest_rate > max) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `interest_rate for ${data.interest_method} is at most ${max}`,
      path: ["interest_rate"],
    });
  }
}

export const createContractSchema = z
  .object({
    customer_id: z.string().uuid(),
    // Optional when sale_ids are provided — auto-summed from linked sales' financeAmount
    total_principal: z.number().positive().optional(),
    // No default: the rate means % per month for one method and % per year for the other
    interest_method: interestMethodEnum,
    interest_rate: interestRate,
    installment_rounding: roundingStep.optional(),
    num_installments: numInstallments,
    start_date: startDate,
    notes: z.string().optional(),
    // null = no late fee; left out = the shop's default terms
    late_fee: lateFeeTermsSchema.nullable().optional(),
    sale_ids: z.array(z.string().uuid()).optional().default([]),
    generate_installments: z.boolean().optional().default(true),
  })
  .superRefine((data, ctx) => {
    checkRateUnit(data, ctx);
    if (!data.total_principal && (!data.sale_ids || data.sale_ids.length === 0)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "total_principal is required when no sale_ids are provided",
        path: ["total_principal"],
      });
    }
  });

/** Query of GET /contracts/schedule-preview */
export const previewScheduleSchema = z
  .object({
    total_principal: z.coerce.number().positive().max(9_999_999_999),
    interest_method: interestMethodEnum,
    interest_rate: interestRate,
    installment_rounding: roundingStep.optional(),
    num_installments: numInstallments,
    start_date: startDate,
  })
  .superRefine(checkRateUnit);

/** Query of GET /contracts/:id/schedule/preview. Without monthly_amount the standard amount is used. */
export const previewScheduleEditSchema = z.object({
  num_installments: numInstallments,
  first_due_date: z.string().date(),
  monthly_amount: z.coerce.number().positive().refine(twoDecimals).optional(),
});

/** Body of PUT /contracts/:id/schedule */
export const editScheduleSchema = z.object({
  num_installments: numInstallments,
  first_due_date: z.string().date(),
  monthly_amount: z.number().positive().refine(twoDecimals, {
    message: "monthly_amount can have at most 2 decimals",
  }),
  reason: z.string().trim().min(3).max(500),
  /** `updatedAt` of the contract the form was opened with */
  expected_updated_at: z.string().datetime({ offset: true }).optional(),
});

export const updateContractSchema = z.object({
  status: contractStatusEnum.optional(),
  notes: z.string().optional(),
});

export const listContractsQuerySchema = z.object({
  customer_id: z.string().uuid().optional(),
  sale_id: z.string().uuid().optional(),
  /** One status or several: active,defaulted */
  status: z
    .string()
    .transform((s) => s.split(",").map((v) => v.trim()).filter(Boolean))
    .pipe(z.array(contractStatusEnum))
    .optional()
    .transform((list) => (list?.length ? list : undefined)),
  q: z.string().trim().optional(),
});

// After superRefine, total_principal may still be undefined when sale_ids are present
// The service resolves it from linked sales in that case
export type CreateContractInput = z.infer<typeof createContractSchema>;
export type UpdateContractInput = z.infer<typeof updateContractSchema>;
export type ListContractsQuery = z.infer<typeof listContractsQuerySchema>;
export type PreviewScheduleInput = z.infer<typeof previewScheduleSchema>;
export type PreviewScheduleEditInput = z.infer<typeof previewScheduleEditSchema>;
export type EditScheduleInput = z.infer<typeof editScheduleSchema>;
