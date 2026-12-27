import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { counterChannel, positiveBaht, shortText } from "../../lib/form.js";

const day = businessDate({ maxFutureDays: 0, maxPastDays: 365 });

/** Deposits a sale or a bill is paid with */
export const depositUses = z
  .array(z.object({ id: z.string().uuid(), amount: positiveBaht.optional() }))
  .max(20)
  .refine((rows) => new Set(rows.map((r) => r.id)).size === rows.length, "เลือกมัดจำซ้ำ")
  .default([]);

export const createDepositSchema = z
  .object({
    kind: z.enum(["booking", "transfer_fee"]),
    customer_id: z.string().uuid("กรุณาเลือกลูกค้า"),
    amount: positiveBaht,
    payment_channel: counterChannel.default("cash"),
    payment_date: day.optional(),
    /** Booking: the motorcycle to hold, or what the customer wants when it is not in stock yet */
    motorcycle_id: z.string().uuid().optional(),
    wanted: shortText(255),
    /** Transfer fee: the sale it belongs to */
    sale_id: z.string().uuid().optional(),
    notes: shortText(500),
  })
  .superRefine((d, ctx) => {
    if (d.kind === "booking" && !d.motorcycle_id && (d.wanted ?? "").length < 2) {
      ctx.addIssue({ code: "custom", path: ["wanted"], message: "กรุณาเลือกรถที่จอง หรือระบุรุ่นที่ลูกค้าต้องการ" });
    }
  });

export const updateDepositSchema = z.object({
  /** null = no longer holds a motorcycle */
  motorcycle_id: z.string().uuid().nullable().optional(),
  wanted: shortText(255),
  notes: shortText(500),
});

export const payoutSchema = z
  .object({
    kind: z.enum(["refund", "fee_paid", "kept"]),
    amount: positiveBaht,
    paid_on: day.optional(),
    channel: counterChannel.optional(),
    notes: shortText(500),
  })
  .superRefine((d, ctx) => {
    if (d.kind !== "kept" && !d.channel) {
      ctx.addIssue({ code: "custom", path: ["channel"], message: "กรุณาเลือกว่าจ่ายเป็นเงินสดหรือโอน" });
    }
    if (d.kind === "kept" && (d.notes ?? "").length < 3) {
      ctx.addIssue({ code: "custom", path: ["notes"], message: "กรุณาระบุเหตุผลที่ร้านเก็บเงินไว้" });
    }
  });

export const decidePayoutSchema = z.object({
  approved: z.boolean(),
  reason: shortText(500),
});

export const listDepositsSchema = z.object({
  /** "waiting" = money out that someone still has to approve here, also of deposits that are used up by it */
  state: z.enum(["open", "closed", "waiting", "all"]).default("open"),
  kind: z.enum(["booking", "transfer_fee"]).optional(),
  customer_id: z.string().uuid().optional(),
  q: z.string().trim().max(100).optional(),
});

export type CreateDepositInput = z.infer<typeof createDepositSchema> & { slip_image?: string };
export type UpdateDepositInput = z.infer<typeof updateDepositSchema>;
export type PayoutInput = z.infer<typeof payoutSchema> & { slip_image?: string };
export type DecidePayoutInput = z.infer<typeof decidePayoutSchema>;
export type ListDepositsInput = z.infer<typeof listDepositsSchema>;
