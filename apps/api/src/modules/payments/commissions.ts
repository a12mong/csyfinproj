import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { todayInBangkok } from "../../lib/dates.js";
import { httpError } from "../../lib/http-error.js";
import { FRESH_READS, lockSales, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import { prisma } from "../../lib/prisma.js";
import { satang, sumOf } from "../../lib/money.js";
import { expectAmount, financeRefusal, financeRows, refuseCovered, takeCommission, type Arrived } from "./finance-money.js";

// What a finance company pays for a sale is often known only weeks later, on its
// statement or with the transfer itself. Until then the sale says that it waits
// (commissionAwaited). A stated amount is a payment that is expected, like the rest
// of the price. Neither counts as income before the money is here. Some companies pay
// one sum for a month instead: see promotion-sales.ts.

/** What is known of a commission that has not come in: see commissionStateSchema of the sales */
export type CommissionStateInput = { state: "awaited" | "none" } | { state: "known"; amount: number };

/** One transfer with the commissions of several sales: see commissionTransferSchema of the sales */
export interface CommissionTransferInput {
  received_on: string;
  received_total: number;
  withheld_tax: number;
  sales: Array<{ id: string; commission: number }>;
  slip_image?: string;
}

/** Payments that a finance company still has to send: see isExpected in finance-money.ts */
const EXPECTED = { verified: false, rejectedAt: null, batchId: null } satisfies Prisma.PaymentWhereInput;

/** Sales whose commission is still to come, whether its amount is known or not */
export const WAITING = {
  paymentMethod: "finance_company",
  status: { not: "cancelled" },
  OR: [{ commissionAwaited: true }, { payments: { some: { ...EXPECTED, purpose: "commission" } } }],
} satisfies Prisma.SaleWhereInput;

const person = { select: { id: true, name: true } } as const;
const DAY_MS = 86_400_000;

/** Those sales by finance company, in each the one that has waited longest first. */
export async function commissionsWaiting() {
  const sales = await prisma.sale.findMany({
    where: WAITING,
    select: {
      id: true,
      saleDate: true,
      financeReferenceNumber: true,
      customer: person,
      invoiceCustomer: person,
      motorcycle: {
        select: { brand: true, model: true, modelVersion: true, color: true, chassisNumber: true, engineNumber: true },
      },
      payments: { where: { ...EXPECTED, purpose: { in: ["finance_payout", "commission"] } }, select: { purpose: true, amount: true } },
    },
    orderBy: [{ saleDate: "asc" }, { createdAt: "asc" }, { id: "asc" }],
  });

  const today = todayInBangkok().getTime();
  const rows = sales.map(({ payments, invoiceCustomer, ...sale }) => {
    const expected = (purpose: string) => sumOf(payments.filter((p) => p.purpose === purpose), (p) => p.amount);
    return {
      company: invoiceCustomer ?? sale.customer,
      sale: {
        ...sale,
        daysWaiting: Math.max(0, Math.round((today - sale.saleDate.getTime()) / DAY_MS)),
        /** Null: not known yet */
        commission: expected("commission") || null,
        /** The rest of the price, when that is not here either */
        payoutWaiting: expected("finance_payout"),
      },
    };
  });
  const companies = new Map(rows.map(({ company }) => [company.id, company]));
  return {
    data: [...companies.values()].map((company) => ({
      company,
      sales: rows.filter((r) => r.company.id === company.id).map((r) => r.sale),
    })),
    total: rows.length,
  };
}

/** Say what is known of a commission before it comes in: that it waits, how much it will be, or that there is none. */
export async function stateCommission(saleId: string, input: CommissionStateInput, userId: string): Promise<void> {
  const state = async (tx: Tx) => {
    const [sale] = await lockSales(tx, [saleId]);
    const refused = financeRefusal(sale!);
    if (refused) throw httpError(409, refused);
    await refuseCovered(tx, sale!);
    const { waiting, received } = await financeRows(tx, sale!, "commission");
    if (received > 0) {
      throw httpError(409, "ค่าคอมของรถคันนี้เข้าบัญชีแล้ว ถ้าเข้าเพิ่มให้บันทึกเป็นเงินไฟแนนซ์เข้า ถ้ายอดผิดให้ปฏิเสธที่หน้ารับชำระ");
    }

    if (input.state === "known") await expectAmount(tx, sale!, "commission", input.amount, userId, waiting[0]);
    // Only a note of what was to come, never money: nothing refers to it
    else await tx.payment.deleteMany({ where: { id: { in: waiting.map((p) => p.id) } } });
    await tx.sale.update({
      where: { id: saleId },
      data: {
        commissionAmount: input.state === "known" ? input.amount : null,
        commissionAwaited: input.state === "awaited",
      },
    });
  };
  await retryOnDeadlock(() => prisma.$transaction(state, FRESH_READS));
}

/**
 * One transfer with the commissions of several sales. Each sale gets a payment of
 * its own, with its own approval and tax invoice; the batch keeps them together for
 * the slip and the receipt. The company withholds tax from the total, so each sale
 * bears its share of it.
 */
export async function receiveCommissions(input: CommissionTransferInput, userId: string) {
  const commissionOf = new Map(input.sales.map((s) => [s.id, satang(s.commission)]));
  const total = [...commissionOf.values()].reduce((sum, amount) => sum + amount, 0);
  const withheld = satang(input.withheld_tax);
  const arrives = total - withheld;
  if (arrives !== satang(input.received_total)) {
    throw httpError(
      400,
      `ค่าคอมของทุกคันรวมกันหลังหักภาษี ${(arrives / 100).toFixed(2)} บาท ไม่ตรงกับยอดที่เข้าบัญชี ${input.received_total.toFixed(2)} บาท`
    );
  }
  const batchId = randomUUID();
  const arrived: Arrived = {
    paymentDate: new Date(input.received_on),
    paymentChannel: "bank_transfer",
    slipImageUrl: input.slip_image ?? null,
    recordedByUserId: userId,
    batchId,
  };

  const receive = async (tx: Tx) => {
    const ids = [...commissionOf.keys()];
    const sales = await lockSales(tx, ids);
    for (const sale of sales) await refuseCovered(tx, sale);
    const waiting = await tx.sale.findMany({ where: { AND: [{ id: { in: ids } }, WAITING] }, select: { id: true } });
    const settled = sales.find((s) => !waiting.some((w) => w.id === s.id));
    if (settled) {
      const { chassisNumber } = await tx.motorcycle.findUniqueOrThrow({ where: { id: settled.motorcycleId } });
      throw httpError(409, `รถเลขตัวถัง ${chassisNumber} ไม่ได้รอค่าคอมแล้ว อาจมีคนบันทึกหรือยกเลิกไปก่อน กรุณาเปิดรายการใหม่`);
    }
    const payers = [...new Set(sales.map((s) => s.invoiceCustomerId ?? s.customerId))];
    if (payers.length > 1) throw httpError(400, "เงินโอนหนึ่งครั้งมาจากไฟแนนซ์เดียว กรุณาแยกบันทึกตามบริษัท");

    // Rounded on the running total, so that the shares always add up to the tax
    const taxUpTo = (commissions: number) => Math.round((withheld * commissions) / total);
    let before = 0;
    for (const sale of sales) {
      const commission = commissionOf.get(sale.id)!;
      const tax = taxUpTo(before + commission) - taxUpTo(before);
      before += commission;
      await takeCommission(tx, sale, { amount: (commission - tax) / 100, withheldTax: tax / 100 || undefined }, arrived);
    }

    const sameDay = await tx.payment.groupBy({
      by: ["batchId"],
      where: {
        AND: [{ batchId: { not: null } }, { batchId: { not: batchId } }],
        paymentDate: arrived.paymentDate,
        rejectedAt: null,
        purpose: { in: ["finance_payout", "commission"] },
        sale: { OR: [{ invoiceCustomerId: payers[0] }, { invoiceCustomerId: null, customerId: payers[0] }] },
      },
      _sum: { amount: true },
    });
    return sameDay.some((batch) => satang(batch._sum.amount) === arrives);
  };
  const isTwice = await retryOnDeadlock(() => prisma.$transaction(receive, FRESH_READS));
  return {
    data: { batch_id: batchId, sales: commissionOf.size, received_total: arrives / 100 },
    ...(isTwice && { warnings: ["มีเงินโอนยอดเดียวกันของไฟแนนซ์นี้ในวันเดียวกันบันทึกไว้แล้ว โปรดตรวจว่าไม่ได้บันทึกซ้ำ"] }),
  };
}
