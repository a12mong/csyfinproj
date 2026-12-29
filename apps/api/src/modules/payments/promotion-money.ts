import { randomUUID } from "node:crypto";
import type { Prisma, PromotionFee } from "@prisma/client";
import { httpError } from "../../lib/http-error.js";
import { FRESH_READS, lockPromotionFee, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { satang } from "../../lib/money.js";
import { prisma } from "../../lib/prisma.js";
import { settledBy } from "../../lib/sale-receivables.js";
import { ADJUSTMENTS, createTaxInvoice, currentFigures, figures, type Figures } from "../tax-invoices/index.js";

// Commissions that a finance company pays in one sum for a month (table promotion_fees),
// for the sales that promotion-sales.ts ties to it. It has one tax invoice at most, made when the shop asks for it, as
// companies often want it before they pay, or else when the first money is approved.
//
// Nothing of what is owed is stored. It is what the tax invoice is for today, adjustments
// included, because that is what the company pays; before there is one, what was typed.

/** Include this with a fee for feeFiguresOf */
export const feeLedger = {
  payments: { where: { rejectedAt: null }, select: { amount: true, withheldTax: true, verified: true } },
  taxInvoice: { select: { id: true, invoiceNumber: true, issuedAt: true, amount: true, vatAmount: true, ...ADJUSTMENTS } },
} satisfies Prisma.PromotionFeeInclude;
type Ledger = Pick<Prisma.PromotionFeeGetPayload<{ include: typeof feeLedger }>, "amount" | "vatAmount" | "taxInvoice"> & {
  payments: Array<{ amount: unknown; withheldTax: unknown; verified: boolean }>;
};

export interface FeeFigures extends Figures {
  /** Tax that the company kept back counts as paid */
  approved: number;
  /** Recorded, waiting for approval */
  pending: number;
  /** Not recorded yet */
  outstanding: number;
}

/** Of a fee and its payments that were not rejected. */
export function feeFiguresOf({ amount, vatAmount, taxInvoice, payments }: Ledger): FeeFigures {
  const owed = taxInvoice ? currentFigures(taxInvoice) : figures(amount, vatAmount);
  const paid = (verified: boolean) =>
    payments.filter((p) => p.verified === verified).reduce((sum, p) => sum + settledBy(p), 0);
  const [approved, pending] = [paid(true), paid(false)];
  return {
    ...owed,
    approved: approved / 100,
    pending: pending / 100,
    outstanding: Math.max(0, satang(owed.total) - approved - pending) / 100,
  };
}

/** The same, read in a transaction that holds the lock on the fee */
export const feeFigures = async (tx: Tx, id: string): Promise<FeeFigures> =>
  feeFiguresOf(await tx.promotionFee.findUniqueOrThrow({ where: { id }, include: feeLedger }));

/**
 * The one tax invoice of a fee, for all of it. The caller holds the lock on the fee,
 * and locks nothing afterwards (see createTaxInvoice).
 */
export async function issueFeeInvoice(tx: Tx, { id, customerId, amount, vatAmount }: PromotionFee): Promise<void> {
  const { total, vat } = figures(amount, vatAmount);
  await createTaxInvoice(tx, { promotionFeeId: id, customerId, type: "promotion_fee", totalAmount: total, vatAmount: vat });
}

/** The first money of a fee without a tax invoice was approved: this is when it needs one. */
export async function invoiceOnceReceived(tx: Tx, fee: PromotionFee): Promise<void> {
  if ((await tx.taxInvoice.count({ where: { promotionFeeId: fee.id } })) === 0) await issueFeeInvoice(tx, fee);
}

/** What reached the bank: see feeMoneySchema of the promotion fees */
export interface FeeMoneyInput {
  received_on: string;
  amount: number;
  withheld_tax: number;
  notes?: string;
  slip_image?: string;
}

/** A transfer for a fee, all of it or a part. It waits for approval like any other money. */
export async function receiveFeeMoney(id: string, input: FeeMoneyInput, userId: string): Promise<{ warnings: string[] }> {
  const receive = async (tx: Tx) => {
    const fee = await lockPromotionFee(tx, id);
    if (fee.cancelledAt) throw httpError(409, "รายการนี้ถูกยกเลิกแล้ว บันทึกเงินเข้าไม่ได้");
    const { outstanding } = await feeFigures(tx, id);
    if (outstanding <= 0) throw httpError(409, "รายการนี้บันทึกเงินเข้าครบแล้ว (รวมที่รออนุมัติ)");
    const settles = settledBy({ amount: input.amount, withheldTax: input.withheld_tax });
    if (settles > satang(outstanding)) {
      const invoiced = (await tx.taxInvoice.count({ where: { promotionFeeId: id } })) > 0;
      throw httpError(
        400,
        `ยอดที่เข้าบัญชีรวมภาษีที่ถูกหัก ${(settles / 100).toFixed(2)} บาท มากกว่าที่ค้าง ${outstanding.toFixed(2)} บาท ถ้ายอดที่ตั้งไว้ผิด ให้${invoiced ? "ปรับยอดใบกำกับภาษี" : "แก้ยอดของรายการนี้"}ก่อน`
      );
    }
    const paymentDate = new Date(input.received_on);
    const isTwice =
      (await tx.payment.count({ where: { promotionFeeId: id, amount: input.amount, paymentDate, rejectedAt: null } })) > 0;
    await tx.payment.create({
      data: {
        promotionFeeId: id,
        purpose: "promotion_fee",
        amount: input.amount,
        withheldTax: input.withheld_tax || null,
        paymentDate,
        paymentChannel: "bank_transfer",
        slipImageUrl: input.slip_image ?? null,
        notes: input.notes ?? null,
        recordedByUserId: userId,
        batchId: randomUUID(),
      },
    });
    return { warnings: isTwice ? ["มีเงินโอนยอดเดียวกันของวันเดียวกันบันทึกไว้แล้ว โปรดตรวจว่าไม่ได้บันทึกซ้ำ"] : [] };
  };
  return retryOnDeadlock(() => prisma.$transaction(receive, FRESH_READS));
}
