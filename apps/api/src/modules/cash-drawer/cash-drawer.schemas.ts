import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { CASH_CATEGORIES, PARTS_SALES, categoryOf } from "./categories.js";

const INVALID_AMOUNT = "จำนวนเงินไม่ถูกต้อง";

/** Baht with at most 2 decimals */
const money = z
  .number({ required_error: INVALID_AMOUNT, invalid_type_error: INVALID_AMOUNT })
  .nonnegative(INVALID_AMOUNT)
  .max(9_999_999.99, INVALID_AMOUNT)
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, { message: INVALID_AMOUNT });

const text = (max: number) => z.string().trim().max(max, `ข้อความยาวเกิน ${max} ตัวอักษร`).optional();
const drawerDay = businessDate({ maxFutureDays: 0, maxPastDays: 365 });

// ─── Money in and out ─────────────────────────────────────────────────────────

const lineFields = z.object({
  category: z.enum(CASH_CATEGORIES.filter((c) => !c.fromDeposits).map((c) => c.key) as [string, ...string[]], {
    errorMap: () => ({ message: "กรุณาเลือกประเภทรายการ" }),
  }),
  description: text(255),
  reference: text(100),
  amount: money,
  // Parts sales only: what the customers transferred to the bank
  transfer_amount: money.default(0),
});

type Line = z.output<typeof lineFields>;

function checkLine(line: Line, ctx: z.RefinementCtx) {
  const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
  const isParts = line.category === PARTS_SALES;
  if (line.amount + line.transfer_amount <= 0) issue("amount", "กรุณาระบุจำนวนเงินมากกว่า 0");
  else if (!isParts && line.transfer_amount > 0) issue("transfer_amount", "เงินโอนกรอกได้เฉพาะยอดขายอะไหล่");
  if (categoryOf(line.category)?.needsDescription && (line.description ?? "").length < 2) {
    issue("description", "กรุณาระบุว่าเป็นค่าอะไร");
  }
}

export const entryLineSchema = lineFields.superRefine(checkLine);
export type EntryLine = z.output<typeof entryLineSchema>;

export const createEntriesSchema = z
  .object({
    date: drawerDay,
    lines: z.array(entryLineSchema).min(1, "กรุณาเพิ่มอย่างน้อย 1 รายการ").max(50, "บันทึกได้ครั้งละไม่เกิน 50 รายการ"),
    // Only matters on a day whose drawer was already counted: false = it happened
    // before the count and was forgotten, so it belongs to that count
    after_count: z.boolean().default(true),
  })
  .refine((d) => new Set(d.lines.map((l) => categoryOf(l.category)!.direction)).size === 1, {
    message: "เงินเข้าและเงินออกต้องบันทึกแยกกัน",
    path: ["lines"],
  });
export type CreateEntriesInput = z.output<typeof createEntriesSchema>;

/** Rows as the approver saw them: one that was changed meanwhile is not approved unseen */
const seenEntries = z.array(z.object({ id: z.string().uuid(), updated_at: z.string().datetime() })).max(500);

export const decideEntriesSchema = z.object({
  entries: seenEntries.min(1),
  approved: z.boolean(),
  reason: text(500),
});
export type DecideEntriesInput = z.output<typeof decideEntriesSchema>;

// ─── Counting ─────────────────────────────────────────────────────────────────

/** Worth of each note and coin in satang */
export const DENOMINATIONS = {
  "1000": 100_000,
  "500": 50_000,
  "100": 10_000,
  "50": 5_000,
  "20": 2_000,
  "10": 1_000,
  "5": 500,
  "2": 200,
  "1": 100,
  "0.5": 50,
  "0.25": 25,
} as const;

const countedFields = {
  counted: money,
  denominations: z
    .record(z.enum(Object.keys(DENOMINATIONS) as [keyof typeof DENOMINATIONS]), z.number().int().min(0).max(100_000))
    .nullish(),
  notes: text(500),
  // Every payment the form listed, and whether staff ticked it. One that came in or
  // was approved while counting is noticed instead of being left out
  payments: z
    .array(z.object({ id: z.string().uuid(), verified: z.boolean(), included: z.boolean() }))
    .max(5000),
};

function checkPieces(d: { counted: number; denominations?: Partial<Record<keyof typeof DENOMINATIONS, number>> | null }) {
  if (!d.denominations) return true;
  const satang = Object.entries(d.denominations).reduce(
    (sum, [key, pieces]) => sum + DENOMINATIONS[key as keyof typeof DENOMINATIONS] * (pieces ?? 0),
    0
  );
  return satang === Math.round(d.counted * 100);
}
const PIECES_WRONG = { message: "จำนวนธนบัตรและเหรียญรวมแล้วไม่เท่ากับยอดที่นับได้", path: ["counted"] };

export const startSchema = z
  .object({
    ...countedFields,
    // Customers' cash approved so far, as the form got it: more of it means more cash than was counted
    approved_before: z.string().max(60),
  })
  .refine(checkPieces, PIECES_WRONG);
export type StartInput = z.output<typeof startSchema>;

export const submitCountSchema = z
  .object({
    ...countedFields,
    date: drawerDay,
    // What the form showed should be there
    expected: z.number(),
    // Why an approved cash payment is not in the drawer
    left_out_reason: text(500),
  })
  .refine(checkPieces, PIECES_WRONG);
export type SubmitCountInput = z.output<typeof submitCountSchema>;

export const decideCountSchema = z.discriminatedUnion("approved", [
  z.object({
    approved: z.literal(true),
    expected: z.number(),
    // The rows still pending in this count, which are approved with it
    entries: seenEntries.default([]),
    // Payments rejected since the count whose cash was in the drawer when it was
    // counted. They stay in it, and leave the drawer in the next one
    kept_payment_ids: z.array(z.string().uuid()).max(500).default([]),
  }),
  z.object({
    approved: z.literal(false),
    reason: z.string({ required_error: "กรุณาระบุเหตุผล" }).trim().min(3, "กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร").max(500),
  }),
]);
export type DecideCountInput = z.output<typeof decideCountSchema>;

// ─── Reading ──────────────────────────────────────────────────────────────────

export const roundQuerySchema = z.object({ date: drawerDay.optional() });

export const historyQuerySchema = z.object({
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "เดือนไม่ถูกต้อง").optional(),
});
