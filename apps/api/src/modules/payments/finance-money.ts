import { randomUUID } from "node:crypto";
import type { Payment, Sale } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";
import { FRESH_READS, lockSales, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { effectivePurpose, PURPOSE_LABELS, settledBy } from "../../lib/sale-receivables.js";
import { satang, sumOf } from "../../lib/money.js";

type FinancePurpose = "finance_payout" | "commission";

/** What a finance company transferred: see financeMoneySchema of the sales */
export interface FinanceMoneyInput {
  received_on: string;
  payout: number;
  commission: number;
  withheld_tax: number;
  slip_image?: string;
}

export const isFinanceMoney = (purpose: string): purpose is FinancePurpose =>
  purpose === "finance_payout" || purpose === "commission";

/** Money the finance company still has to send: the row has no day of its own yet. */
export const isExpected = (purpose: string, p: Pick<Payment, "batchId" | "verified" | "rejectedAt">) =>
  isFinanceMoney(purpose) && p.batchId === null && !p.verified && !p.rejectedAt;

/** Why money of a finance company can't be stated or recorded for this sale, or null. */
export function financeRefusal(sale: Sale): string | null {
  if (sale.paymentMethod !== "finance_company") return "รายการขายนี้ไม่ได้ขายผ่านไฟแนนซ์";
  return sale.status === "cancelled" ? "รายการขายนี้ถูกยกเลิกแล้ว" : null;
}

/** A commission that is part of a sum for the month is never paid by itself as well. */
export async function refuseCovered(tx: Tx, sale: Sale): Promise<void> {
  if (!sale.promotionFeeId) return;
  const { feeNumber } = await tx.promotionFee.findUniqueOrThrow({ where: { id: sale.promotionFeeId }, select: { feeNumber: true } });
  throw httpError(
    409,
    `ค่าคอมของรถคันนี้รวมอยู่ในค่าส่งเสริมการขาย ${feeNumber} แล้ว ถ้าไฟแนนซ์จ่ายแยก ให้เอารถออกจากรายการนั้นก่อน`
  );
}

export async function financeRows(tx: Tx, sale: Sale, purpose: FinancePurpose) {
  const live = (await tx.payment.findMany({ where: { saleId: sale.id, rejectedAt: null } })).filter(
    (p) => effectivePurpose(p, sale) === purpose
  );
  const waiting = live.filter((p) => isExpected(purpose, p));
  const arrived = live.filter((p) => !waiting.includes(p));
  return { waiting, received: arrived.reduce((sum, p) => sum + settledBy(p), 0) };
}

/** List `amount` as still to come, in the row that waits already or in a new one. */
export async function expectAmount(tx: Tx, sale: Sale, purpose: FinancePurpose, amount: number, userId: string, waiting?: Payment) {
  if (waiting) {
    await tx.payment.update({ where: { id: waiting.id }, data: { amount } });
    return;
  }
  await tx.payment.create({
    data: {
      saleId: sale.id,
      purpose,
      amount,
      paymentDate: sale.saleDate,
      paymentChannel: "bank_transfer",
      recordedByUserId: userId,
    },
  });
}

/** Columns that every row of one transfer shares */
export type Arrived = Pick<Payment, "paymentDate" | "paymentChannel" | "slipImageUrl" | "recordedByUserId" | "batchId">;

interface Money {
  amount: number;
  withheldTax?: number;
}

/** Date the row that waits, or add one, for the amount that came in */
async function arrive(tx: Tx, saleId: string, purpose: FinancePurpose, money: Money, arrived: Arrived, waiting?: Payment) {
  if (waiting) await tx.payment.update({ where: { id: waiting.id }, data: { ...arrived, purpose, ...money } });
  else await tx.payment.create({ data: { ...arrived, saleId, purpose, ...money } });
}

/** A commission is in the bank: whatever was agreed on, the sale takes over what the company paid, with the tax it kept back. */
export async function takeCommission(tx: Tx, sale: Sale, money: Money, arrived: Arrived): Promise<void> {
  await refuseCovered(tx, sale);
  const { waiting, received } = await financeRows(tx, sale, "commission");
  await arrive(tx, sale.id, "commission", money, arrived, waiting[0]);
  const commissionAmount = (received + settledBy(money)) / 100;
  await tx.sale.update({ where: { id: sale.id }, data: { commissionAmount, commissionAwaited: false } });
}

/**
 * A payment of the finance company was just rejected. The rest of the price is
 * still owed, so it is waited for again. A commission is too when it was the only
 * one; otherwise the sale's commission goes back to what really came in.
 */
export async function afterFinanceRejection(tx: Tx, sale: Sale, rejected: Payment, userId: string): Promise<void> {
  const purpose = effectivePurpose(rejected, sale);
  if (!isFinanceMoney(purpose) || sale.status === "cancelled") return;
  const { waiting, received } = await financeRows(tx, sale, purpose);
  if (purpose === "finance_payout") {
    const due = satang(sale.financeAmount) - received;
    if (due > 0) await expectAmount(tx, sale, purpose, due / 100, userId, waiting[0]);
    return;
  }
  const neverCame = rejected.batchId === null;
  if (neverCame || received > 0) {
    await tx.sale.update({ where: { id: sale.id }, data: { commissionAmount: received > 0 ? received / 100 : null } });
  } else {
    await expectAmount(tx, sale, purpose, settledBy(rejected) / 100, userId, waiting[0]);
  }
}

/**
 * A sale through a finance company lists what the company owes the shop: the rest
 * of the price and perhaps a commission. Nobody knows the day yet, so those rows
 * have no batch. Here the transfer has arrived: the rows get the day and the
 * amount really received, and then wait for approval like any other payment.
 * Less than the rest of the price leaves a row for the difference. A commission may
 * also come without one: often nobody knows the amount before (see commissions.ts).
 */
export async function receiveFinanceMoney(saleId: string, input: FinanceMoneyInput, userId: string) {
  const batchId = randomUUID();
  const receive = async (tx: Tx) => {
    const [sale] = await lockSales(tx, [saleId]);
    const refused = financeRefusal(sale!);
    if (refused) throw httpError(409, refused);

    const arrived: Arrived = {
      paymentDate: new Date(input.received_on),
      paymentChannel: "bank_transfer",
      slipImageUrl: input.slip_image ?? null,
      recordedByUserId: userId,
      batchId,
    };

    if (input.payout > 0) {
      const { waiting, received } = await financeRows(tx, sale!, "finance_payout");
      const due = satang(sale!.financeAmount) - received;
      if (due <= 0) throw httpError(409, "บันทึกยอดจัดไฟแนนซ์ของรายการขายนี้ครบแล้ว");
      const left = due - satang(input.payout);
      if (left < 0) {
        throw httpError(
          400,
          `${PURPOSE_LABELS.finance_payout}ค้างรับ ${(due / 100).toFixed(2)} บาท ส่วนที่เกินให้ใส่ในช่องค่าคอมมิชชัน`
        );
      }
      await arrive(tx, saleId, "finance_payout", { amount: input.payout }, arrived, waiting[0]);
      if (left > 0) await expectAmount(tx, sale!, "finance_payout", left / 100, userId);
    }
    if (input.commission > 0) {
      await takeCommission(tx, sale!, { amount: input.commission, withheldTax: input.withheld_tax || undefined }, arrived);
    }

    const total = satang(input.payout) + satang(input.commission);
    const payments = await tx.payment.findMany({ where: { saleId, rejectedAt: null, batchId: { not: batchId } } });
    const twice = [...new Set(payments.map((p) => p.batchId))].some((batch) => {
      const rows = payments.filter((p) => p.batchId === batch && p.paymentDate.getTime() === arrived.paymentDate.getTime());
      return batch !== null && rows.length > 0 && satang(sumOf(rows, (p) => p.amount)) === total;
    });
    return { warnings: twice ? ["มีเงินโอนยอดเดียวกันของวันเดียวกันบันทึกไว้แล้ว โปรดตรวจว่าไม่ได้บันทึกซ้ำ"] : [] };
  };
  return retryOnDeadlock(() => prisma.$transaction(receive, FRESH_READS));
}
