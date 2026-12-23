import { z } from "zod";

const flag = z
  .enum(["true", "false"])
  .transform((v) => v === "true")
  .optional();

export const listInstallmentsQuerySchema = z.object({
  sale_id: z.string().uuid().optional(),
  contract_id: z.string().uuid().optional(),
  status: z.enum(["pending", "paid", "overdue", "partially_paid"]).optional(),
  // Past the due date and not fully paid
  overdue: flag,
  // Still carrying a balance on a contract (or old sale) that is being paid
  open: flag,
  // Checked by parsePaging
  page: z.unknown(),
  limit: z.unknown(),
});

export type ListInstallmentsQuery = z.infer<typeof listInstallmentsQuerySchema>;
