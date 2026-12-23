import { Prisma, type Contract, type Customer, type Sale } from "@prisma/client";
import type { prisma } from "./prisma.js";
import { httpError } from "./http-error.js";

export type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

// Row locks held until the transaction ends. A lock must be the transaction's
// FIRST statement: MySQL takes the snapshot for plain reads at the first plain
// read, so reads made after the lock see what others committed while we waited.
//
// Order, always the same so transactions cannot wait for each other in a circle:
//   1. lockSales     (create contract, cancel sale)
//   2. lockContract  (payments, contract status, schedule edit, late fees)
//   3. lockCustomer  (LINE slips only, as the only lock)
//   4. row updates   (payments, installments, sales of the contract, add-ons by id, motorcycles)
//   5. the tax invoice number (createTaxInvoice), after which nothing new is locked
// After lockSales, contracts are only read or inserted, never locked.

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
