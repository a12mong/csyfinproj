import type { PromotionFee } from "@prisma/client";
import { httpError } from "../../lib/http-error.js";
import { lockPromotionFee, lockSales, type Tx } from "../../lib/locks.js";
import { WAITING } from "./commissions.js";
import { financeRows } from "./finance-money.js";

// Sales whose commission is in one sum for a month (Sale.promotionFeeId). The company
// doesn't say how much of it is for which motorcycle, so such a sale has no commission of
// its own: it leaves the list of those that wait, and none can be stated or recorded for
// it (see refuseCovered). Taken out again, or when the sum is called off, it waits as
// before, for an amount nobody knows. A cancelled sale keeps its place: the company may
// want its share back, and then the tax invoice is adjusted.

/** Ids of the sales in a fee, those that were cancelled left out */
export async function salesOfFee(tx: Tx, id: string): Promise<string[]> {
  const sales = await tx.sale.findMany({ where: { promotionFeeId: id, status: { not: "cancelled" } }, select: { id: true } });
  return sales.map((s) => s.id);
}

/**
 * Locks a fee, and before it every sale that will change with it: those in it now and
 * those in `added`. The caller's first statement, in a transaction with FRESH_READS.
 */
async function lockWithSales(tx: Tx, id: string, added: string[] = []): Promise<PromotionFee> {
  const locked = await lockSales(tx, [...(await salesOfFee(tx, id)), ...added]);
  const fee = await lockPromotionFee(tx, id);
  // Someone else put one in while we waited for the fee
  if ((await salesOfFee(tx, id)).some((sale) => !locked.some((s) => s.id === sale))) {
    throw httpError(409, "มีคนแก้รถในรายการนี้ไปก่อน กรุณาเปิดรายการใหม่อีกครั้ง");
  }
  return fee;
}

const FREED = { promotionFeeId: null, commissionAwaited: true, commissionAmount: null } as const;

/** The fee is being called off: its sales wait for a commission again. Answers the locked fee. */
export async function freeSales(tx: Tx, id: string): Promise<PromotionFee> {
  const fee = await lockWithSales(tx, id);
  await tx.sale.updateMany({ where: { promotionFeeId: id, status: { not: "cancelled" } }, data: FREED });
  return fee;
}

/**
 * Makes `saleIds` the sales whose commission is in the fee. New ones must wait for a
 * commission of the same company; the others wait again. For a new fee the caller has
 * locked the sales already, before the fee's number.
 */
export async function assignSales(tx: Tx, fee: PromotionFee | string, saleIds: string[]): Promise<void> {
  const { id, customerId, cancelledAt } = typeof fee === "string" ? await lockWithSales(tx, fee, saleIds) : fee;
  if (cancelledAt) throw httpError(409, "รายการนี้ถูกยกเลิกแล้ว");
  const now = await salesOfFee(tx, id);
  const added = saleIds.filter((sale) => !now.includes(sale));

  const sales = await tx.sale.findMany({ where: { id: { in: added } }, include: { motorcycle: { select: { chassisNumber: true } } } });
  const waiting = await tx.sale.findMany({ where: { AND: [{ id: { in: added } }, WAITING] }, select: { id: true } });
  for (const sale of sales) {
    const { chassisNumber } = sale.motorcycle;
    if ((sale.invoiceCustomerId ?? sale.customerId) !== customerId) {
      throw httpError(400, `รถเลขตัวถัง ${chassisNumber} ไม่ได้ขายผ่านไฟแนนซ์นี้`);
    }
    if (!waiting.some((w) => w.id === sale.id)) {
      throw httpError(409, `รถเลขตัวถัง ${chassisNumber} ไม่ได้รอค่าคอมแล้ว อาจมีคนบันทึกหรือยกเลิกไปก่อน กรุณาเปิดรายการใหม่`);
    }
    // Only a note of what was to come, never money: nothing refers to it
    const { waiting: expected } = await financeRows(tx, sale, "commission");
    await tx.payment.deleteMany({ where: { id: { in: expected.map((p) => p.id) } } });
  }
  await tx.sale.updateMany({
    where: { id: { in: added } },
    data: { promotionFeeId: id, commissionAwaited: false, commissionAmount: null },
  });
  await tx.sale.updateMany({ where: { id: { in: now.filter((sale) => !saleIds.includes(sale)) } }, data: FREED });
}
