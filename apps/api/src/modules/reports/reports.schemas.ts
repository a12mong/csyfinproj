import { z } from "zod";
import { businessDate } from "../../lib/dates.js";
import { REPORT_KEYS } from "./report.js";

/** Reports only look back; a month still running may be asked for to its last day. */
const day = businessDate({ minYear: 1990, maxFutureDays: 31 }).transform((iso) => new Date(`${iso}T00:00:00.000Z`));

/** Loading every movement of many years at once would tie up the server. */
const MAX_DAYS = 400;

export const periodSchema = z
  .object({ from: day, to: day })
  .refine(({ from, to }) => from <= to, "วันเริ่มต้องไม่หลังวันสิ้นสุด")
  .refine(({ from, to }) => to.getTime() - from.getTime() <= MAX_DAYS * 86_400_000, "เลือกช่วงได้ไม่เกิน 1 ปี");

const reportKey = z.enum(REPORT_KEYS, { errorMap: () => ({ message: "ไม่พบรายงานนี้" }) });

/** Several reports, in printing order, each once. */
export const reportListSchema = z
  .array(reportKey)
  .min(1, "กรุณาเลือกอย่างน้อยหนึ่งรายงาน")
  .transform((keys) => [...new Set(keys)]);

export const reportSetSchema = z.object({
  name: z
    .string({ required_error: "กรุณาตั้งชื่อชุด" })
    .trim()
    .min(1, "กรุณาตั้งชื่อชุด")
    .max(100, "ชื่อชุดยาวเกินไป (ไม่เกิน 100 ตัวอักษร)"),
  /** Whether the set is printed for one day or for a whole month */
  period: z.enum(["day", "month"], { errorMap: () => ({ message: "กรุณาเลือกรายวันหรือรายเดือน" }) }),
  reports: reportListSchema,
});

export type ReportSetInput = z.infer<typeof reportSetSchema>;
