import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";
import type { Tx } from "./locks.js";
import { httpError } from "./http-error.js";

// Running document numbers. Whoever holds the row of a series in system_settings
// is the only one giving out its numbers, until the transaction ends. The keys
// are not in SETTING_KEYS, so no screen lists them.

interface Series {
  lock: string;
  table: string;
  column: string;
}

const BILLS: Series = { lock: "lock.wholesale_bill_number", table: "wholesale_bills", column: "bill_number" };
const DEPOSITS: Series = { lock: "lock.deposit_number", table: "customer_deposits", column: "deposit_number" };
const INVOICE_ADJUSTMENTS: Series = {
  lock: "lock.invoice_adjustment_number",
  table: "tax_invoice_adjustments",
  column: "adjustment_number",
};
const PROMOTION_FEES: Series = { lock: "lock.promotion_fee_number", table: "promotion_fees", column: "fee_number" };
const RECEIPTS: Series = { lock: "lock.receipt_number", table: "receipts", column: "receipt_number" };

const ready = new Map<string, Promise<unknown>>();

/** The row must exist before it can be locked: made once per process, outside any transaction. */
function ensureLockRow(key: string): Promise<unknown> {
  let row = ready.get(key);
  if (!row) {
    row = prisma.$executeRaw`
      INSERT IGNORE INTO system_settings (\`key\`, value, updated_at) VALUES (${key}, '1', NOW(3))
    `.catch((err) => {
      ready.delete(key);
      throw err;
    });
    ready.set(key, row);
  }
  return row;
}

async function nextNumber(tx: Tx, { lock, table, column }: Series, prefix: string, start = 1): Promise<string> {
  await ensureLockRow(lock);
  const locked: unknown[] = await tx.$queryRaw`SELECT \`key\` FROM system_settings WHERE \`key\` = ${lock} FOR UPDATE`;
  // Someone emptied the settings table while the server was running
  if (locked.length === 0) {
    ready.delete(lock);
    throw httpError(503, "ระบบกำลังทำงานหนัก กรุณาลองใหม่");
  }
  // FOR UPDATE: a plain read would miss numbers committed after this transaction's snapshot
  const [name, field] = [Prisma.raw(`\`${table}\``), Prisma.raw(`\`${column}\``)];
  const [last] = await tx.$queryRaw<Array<{ number: string }>>`
    SELECT ${field} AS number FROM ${name} WHERE ${field} LIKE ${`${prefix}%`}
    ORDER BY CHAR_LENGTH(${field}) DESC, ${field} DESC LIMIT 1 FOR UPDATE`;
  const used = last ? parseInt(last.number.slice(prefix.length), 10) || 0 : 0;
  return `${prefix}${String(Math.max(used + 1, start)).padStart(4, "0")}`;
}

/** Last two digits of the Buddhist year of a date-only value */
const buddhistYear = (day: Date) => String(day.getUTCFullYear() + 543).slice(-2);
/** 6912: Buddhist year and month, as on the shop's own documents */
const yearMonth = (day: Date) => `${buddhistYear(day)}${String(day.getUTCMonth() + 1).padStart(2, "0")}`;

/** 6912S-0001 (ส่ง) */
export const nextBillNumber = (tx: Tx, day: Date) => nextNumber(tx, BILLS, `${yearMonth(day)}S-`);
/** 6912F-0001 (ฝาก) */
export const nextDepositNumber = (tx: Tx, day: Date) => nextNumber(tx, DEPOSITS, `${yearMonth(day)}F-`);

/** 6912P-0001 (promotion) */
export const nextPromotionFeeNumber = (tx: Tx, day: Date) => nextNumber(tx, PROMOTION_FEES, `${yearMonth(day)}P-`);

/** 6912A-0001 (adjustment of a sales tax invoice) */
export const nextInvoiceAdjustmentNumber = (tx: Tx, day: Date) => nextNumber(tx, INVOICE_ADJUSTMENTS, `${yearMonth(day)}A-`);

export const RECEIPT_NUMBER = /^(\d{2})W-(\d{4,6})$/;

/**
 * 69W-0001: Buddhist year, then running through the year. `first` is the number
 * set in the settings, to go on from the shop's receipt book; it only counts in
 * its own year.
 */
export function nextReceiptNumber(tx: Tx, day: Date, first: string | null): Promise<string> {
  const [, year, number] = RECEIPT_NUMBER.exec(first ?? "") ?? [];
  return nextNumber(tx, RECEIPTS, `${buddhistYear(day)}W-`, year === buddhistYear(day) ? Number(number) : 1);
}
