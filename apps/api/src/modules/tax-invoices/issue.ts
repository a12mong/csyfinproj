import { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../../lib/dates.js";
import { satang } from "../../lib/money.js";
import { calculateVat } from "../../lib/vat.js";

// Not in SETTING_KEYS, so no screen lists it. Whoever holds this row is the only
// one giving out invoice numbers.
const LOCK_KEY = "lock.tax_invoice_number";

let lockRowReady: Promise<unknown> | null = null;

/**
 * Make sure the lock row exists, once per process and outside any transaction.
 * Also called when the server starts, so the first invoices don't wait for it.
 */
export function ensureInvoiceLockRow(): Promise<unknown> {
  lockRowReady ??= prisma.$executeRaw`
    INSERT IGNORE INTO system_settings (\`key\`, value, updated_at) VALUES (${LOCK_KEY}, '1', NOW(3))
  `.catch((err) => {
    lockRowReady = null;
    throw err;
  });
  return lockRowReady;
}

/**
 * Next number of the day (day in Thailand). It locks out every other invoice
 * until the transaction ends, so call it as the transaction's last locking step.
 */
export async function generateTaxInvoiceNumber(tx: any = prisma): Promise<string> {
  const prefix = `TXN-${todayInBangkok().toISOString().slice(0, 10).replace(/-/g, "")}-`;

  await ensureInvoiceLockRow();
  await tx.$queryRaw`SELECT \`key\` FROM system_settings WHERE \`key\` = ${LOCK_KEY} FOR UPDATE`;
  // A plain read would miss numbers committed after this transaction's snapshot.
  // By length first: -10000 comes after -9999.
  const last: Array<{ invoice_number: string }> = await tx.$queryRaw`
    SELECT invoice_number FROM tax_invoices
    WHERE invoice_number LIKE ${`${prefix}%`}
    ORDER BY CHAR_LENGTH(invoice_number) DESC, invoice_number DESC LIMIT 1 FOR UPDATE`;

  const lastSeq = last[0] ? parseInt(last[0].invoice_number.slice(prefix.length), 10) : 0;
  return `${prefix}${String((Number.isNaN(lastSeq) ? 0 : lastSeq) + 1).padStart(4, "0")}`;
}

export type InvoiceType = "motorcycle" | "commission" | "installment" | "addon" | "down_payment" | "wholesale" | "promotion_fee";

export async function createTaxInvoice(
  tx: any,
  options: {
    saleId?: string | null;
    paymentId?: string | null;
    customerId: string;
    wholesaleBillId?: string;
    promotionFeeId?: string;
    type: InvoiceType;
    /** Including VAT */
    totalAmount: number;
    /** Part of the total, as on the other side's document. Left out: worked out */
    vatAmount?: number;
  }
) {
  const { totalAmount } = options;
  const vatAmount = options.vatAmount ?? calculateVat(totalAmount, "included").vatAmount;
  const invoiceNumber = await generateTaxInvoiceNumber(tx);

  return await tx.taxInvoice.create({
    data: {
      invoiceNumber,
      saleId: options.saleId ?? null,
      paymentId: options.paymentId ?? null,
      wholesaleBillId: options.wholesaleBillId ?? null,
      promotionFeeId: options.promotionFeeId ?? null,
      customerId: options.customerId,
      type: options.type,
      amount: (satang(totalAmount) - satang(vatAmount)) / 100,
      vatAmount,
      totalAmount,
    },
  });
}
