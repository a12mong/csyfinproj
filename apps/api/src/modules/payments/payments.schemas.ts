import { z } from "zod";

export const paymentChannelEnum = z.enum(["cash", "bank_transfer", "line"]);

// Multipart/form-data body schema — amount comes in as string, coerce to number
// Either installment_id or contract_id must be provided (not both required)
export const createPaymentBodySchema = z
  .object({
    installment_id: z.string().uuid().optional(),
    contract_id: z.string().uuid().optional(),
    sale_id: z.string().uuid().optional(),
    // Goes to the installments. 0 only when just a late fee is being paid
    amount: z.coerce.number().nonnegative(),
    // Goes to the late fees that have built up by payment_date, oldest first
    late_fee_amount: z.coerce.number().nonnegative().max(9_999_999.99).default(0),
    payment_date: z.string().date(),
    payment_channel: paymentChannelEnum.default("cash"),
    notes: z.string().optional(),
  })
  .refine((d) => d.installment_id || d.contract_id || d.sale_id, {
    message: "Either installment_id, contract_id, or sale_id is required",
    path: ["installment_id"],
  })
  .refine((d) => d.amount > 0 || d.late_fee_amount > 0, {
    message: "amount must be more than 0",
    path: ["amount"],
  })
  .refine((d) => d.late_fee_amount === 0 || d.installment_id || d.contract_id, {
    message: "late_fee_amount needs a contract",
    path: ["late_fee_amount"],
  });

export const verifyPaymentSchema = z.object({
  verified: z.boolean(),
  notes: z.string().optional(),
  // Required when approving a slip that was saved without an amount (LINE slips)
  amount: z.coerce.number().positive().max(9_999_999_999.99).optional(),
});

export const listPaymentsQuerySchema = z.object({
  installment_id: z.string().uuid().optional(),
  contract_id: z.string().uuid().optional(),
  contract_number: z.string().optional(),
  sale_id: z.string().uuid().optional(),
  payment_channel: paymentChannelEnum.optional(),
  verified: z
    .string()
    .optional()
    .transform((v) => {
      if (v === "true") return true;
      if (v === "false") return false;
      return undefined;
    }),
  date: z.string().date().optional(),
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().positive().max(100).default(20),
});

export type CreatePaymentInput = Omit<z.infer<typeof createPaymentBodySchema>, "late_fee_amount"> & {
  late_fee_amount?: number;
  slip_image?: string;
};
export type VerifyPaymentInput = z.infer<typeof verifyPaymentSchema>;
export type ListPaymentsQuery = z.infer<typeof listPaymentsQuerySchema>;

// Narrowed type after refine — at least one of installment_id/contract_id is present
export type CreatePaymentInputResolved = CreatePaymentInput &
  ({ installment_id: string; contract_id?: string } | { installment_id?: string; contract_id: string });
