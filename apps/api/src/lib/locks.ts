import { Prisma, type Contract, type Customer, type CustomerDeposit, type PromotionFee, type Sale, type WholesaleBill } from "@prisma/client";
import type { prisma } from "./prisma.js";
import { httpError } from "./http-error.js";

export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// Row locks held until the transaction ends. A lock must be the transaction's
// FIRST statement: MySQL takes the snapshot for plain reads at the first plain
// read, so reads made after the lock see what others committed while we waited.
//
// Order, always the same so transactions cannot wait for each other in a circle:
//   1. lockSales     (create contract, cancel sale)
//      lockBill      (wholesale bill: its payments, taking motorcycles off it)
//      lockPromotionFee  (what a finance company pays for a month: its payments, its invoice)
//   2. lockContract  (payments, contract status, schedule edit, late fees)
//      lockDeposits  (money customers left; after the drawer's lock, where that one is needed)
//   3. lockCustomer  (LINE slips only, as the only lock)
//      lockInvoice   (adjusting a tax invoice only, as the only lock before its running number)
//   4. row updates   (payments, installments, sales of the contract, add-ons by id, motorcycles)
//   5. running numbers (lib/doc-number.ts), and as the very last the tax invoice
//      number (createTaxInvoice), after which nothing new is locked
// After lockSales, contracts are only read or inserted, never locked.
//
// A transaction that locks twice (a sale and then the deposits used for it) can't
// have both locks first. It runs with FRESH_READS: every read sees what others
// have committed by then, so what it reads after a lock is current all the same.

/** For transactions that take a second lock after reading. Every read must come after the lock it relies on. */
export const FRESH_READS = { isolationLevel: "ReadCommitted", maxWait: 10_000, timeout: 60_000 } as const;

/** Lock the sales and return them fresh, sorted by id. 404 when one does not exist. */
export async function lockSales(tx: Tx, ids: string[]): Promise<Sale[]> {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length === 0) return [];
  await tx.$queryRaw`SELECT id FROM sales WHERE id IN (${Prisma.join(sorted)}) ORDER BY id FOR UPDATE`;
  const sales = await tx.sale.findMany({ where: { id: { in: sorted } }, orderBy: { id: "asc" } });
  if (sales.length !== sorted.length) throw httpError(404, "ไม่พบรายการขาย");
  return sales;
}

/** Lock one contract and return it fresh. 404 when it does not exist. */
export async function lockContract(tx: Tx, id: string): Promise<Contract> {
  await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${id} FOR UPDATE`;
  const contract = await tx.contract.findUnique({ where: { id } });
  if (!contract) throw httpError(404, "ไม่พบสัญญา");
  return contract;
}

/** Lock one customer and return them fresh. 404 when they do not exist. */
export async function lockCustomer(tx: Tx, id: string): Promise<Customer> {
  await tx.$queryRaw`SELECT id FROM customers WHERE id = ${id} FOR UPDATE`;
  const customer = await tx.customer.findUnique({ where: { id } });
  if (!customer) throw httpError(404, "ไม่พบลูกค้า");
  return customer;
}

/** Lock one wholesale bill and return it fresh. 404 when it does not exist. */
export async function lockBill(tx: Tx, id: string): Promise<WholesaleBill> {
  await tx.$queryRaw`SELECT id FROM wholesale_bills WHERE id = ${id} FOR UPDATE`;
  const bill = await tx.wholesaleBill.findUnique({ where: { id } });
  if (!bill) throw httpError(404, "ไม่พบบิลขายส่ง");
  return bill;
}

/** Lock one promotion fee and return it fresh. 404 when it does not exist. */
export async function lockPromotionFee(tx: Tx, id: string): Promise<PromotionFee> {
  await tx.$queryRaw`SELECT id FROM promotion_fees WHERE id = ${id} FOR UPDATE`;
  const fee = await tx.promotionFee.findUnique({ where: { id } });
  if (!fee) throw httpError(404, "ไม่พบรายการค่าส่งเสริมการขาย");
  return fee;
}

/** Lock one tax invoice. 404 when it does not exist. */
export async function lockInvoice(tx: Tx, id: string): Promise<void> {
  const found: unknown[] = await tx.$queryRaw`SELECT id FROM tax_invoices WHERE id = ${id} FOR UPDATE`;
  if (found.length === 0) throw httpError(404, "ไม่พบใบกำกับภาษี");
}

/** Lock deposits and return them fresh, sorted by id. 404 when one does not exist. */
export async function lockDeposits(tx: Tx, ids: string[]): Promise<CustomerDeposit[]> {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length === 0) return [];
  await tx.$queryRaw`SELECT id FROM customer_deposits WHERE id IN (${Prisma.join(sorted)}) ORDER BY id FOR UPDATE`;
  const deposits = await tx.customerDeposit.findMany({ where: { id: { in: sorted } }, orderBy: { id: "asc" } });
  if (deposits.length !== sorted.length) throw httpError(404, "ไม่พบรายการเงินฝาก");
  return deposits;
}

/** MySQL ended this transaction to break a deadlock. Nothing of it was saved. */
function isDeadlock(err: unknown): boolean {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown };
  // P2010: the statement was a raw query, so only the text says what went wrong
  return code === "P2034" || (code === "P2010" && /\b1213\b|deadlock/i.test(String(message)));
}

/**
 * Run a transaction again when it lost a deadlock. The order above cannot rule
 * them out: a foreign key locks the row it points at, e.g. an invoice its
 * customer and its sale. `run` may do nothing outside the transaction.
 */
export async function retryOnDeadlock<T>(run: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (!isDeadlock(err) || attempt >= attempts) throw err;
    }
  }
}
