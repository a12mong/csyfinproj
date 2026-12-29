import type { ContractStatus, InstallmentStatus, PaymentMethod } from "@prisma/client";
import type { prisma } from "./prisma.js";
import type { Tx } from "./locks.js";
import { httpError } from "./http-error.js";

/** Contracts whose money is still owed. */
export const LIVE_CONTRACT_STATUSES: ContractStatus[] = ["active", "defaulted"];

/** Installments not fully paid yet. */
export const OPEN_INSTALLMENT_STATUSES: InstallmentStatus[] = ["pending", "partially_paid", "overdue"];

export const PAYMENT_PURPOSES = [
  "installment",
  "late_fee",
  "down_payment",
  "motorcycle",
  "finance_payout",
  "commission",
  "promotion_fee",
  "addon",
  "wholesale",
  "booking_deposit",
  "transfer_fee",
] as const;
export type PaymentPurpose = (typeof PAYMENT_PURPOSES)[number];

/** Money the shop only holds for a customer: see modules/deposits */
export const HELD_PURPOSES: PaymentPurpose[] = ["booking_deposit", "transfer_fee"];
/** All other payments. Rows without a purpose are named: in SQL they are not "not equal" to anything */
export const NOT_HELD = { OR: [{ purpose: null }, { purpose: { notIn: HELD_PURPOSES } }] };

export const PURPOSE_LABELS: Record<PaymentPurpose, string> = {
  installment: "ค่างวด",
  late_fee: "ค่าปรับ",
  down_payment: "เงินดาวน์",
  motorcycle: "ค่ารถ",
  finance_payout: "ยอดจัดไฟแนนซ์",
  commission: "ค่าคอมมิชชัน",
  promotion_fee: "ค่าส่งเสริมการขาย",
  addon: "สินค้า/บริการเสริม",
  wholesale: "ชำระค่ารถขายส่ง",
  booking_deposit: "มัดจำจองรถ",
  transfer_fee: "ฝากค่าโอนเล่มทะเบียน",
};

const satang = (n: unknown) => Math.round(Number(n ?? 0) * 100);

/** What a payment was for. Rows made before the column existed are judged by their links and amount. */
export function effectivePurpose(
  payment: {
    purpose?: string | null;
    addonId?: string | null;
    installmentId?: string | null;
    isLateFee?: boolean;
    amount: unknown;
  },
  sale?: { paymentMethod: PaymentMethod; downPayment: unknown; commissionAmount?: unknown } | null
): PaymentPurpose {
  if (payment.purpose) return payment.purpose as PaymentPurpose;
  if (payment.isLateFee) return "late_fee";
  if (payment.addonId) return "addon";
  if (payment.installmentId || !sale) return "installment";
  if (sale.paymentMethod === "installment") return "down_payment";
  if (sale.paymentMethod === "cash") return "motorcycle";

  const amount = satang(payment.amount);
  if (satang(sale.commissionAmount) > 0 && amount === satang(sale.commissionAmount)) return "commission";
  if (satang(sale.downPayment) > 0 && amount === satang(sale.downPayment)) return "down_payment";
  return "finance_payout";
}

/** What a payment settles, in satang: the money that came in, and the tax its payer kept back for the shop. */
export const settledBy = (p: { amount: unknown; withheldTax?: unknown }): number => satang(p.amount) + satang(p.withheldTax);

export interface SaleReceivable {
  purpose: PaymentPurpose;
  addon_id: string | null;
  label: string;
  /** What the sale says should come in */
  expected: number;
  approved: number;
  /** Recorded, waiting for approval */
  pending: number;
  rejected: number;
  /** Not recorded yet: expected − approved − pending, never below 0 */
  outstanding: number;
}

/** What a sale should bring in outside the installments, and how far each item is. */
export async function saleReceivables(db: typeof prisma | Tx, saleId: string): Promise<SaleReceivable[]> {
  const sale = await db.sale.findUnique({
    where: { id: saleId },
    include: {
      saleAddons: { include: { addon: { select: { name: true } } }, orderBy: { createdAt: "asc" } },
      payments: { where: { installmentId: null }, include: { addon: { select: { name: true } } } },
    },
  });
  if (!sale) throw httpError(404, "ไม่พบรายการขาย");

  interface Row {
    purpose: PaymentPurpose;
    addonId: string | null;
    label: string;
    expected: number;
    approved: number;
    pending: number;
    rejected: number;
  }
  const rows = new Map<string, Row>();
  const rowOf = (purpose: PaymentPurpose, addonId: string | null, label = PURPOSE_LABELS[purpose]) => {
    const key = `${purpose}:${addonId ?? ""}`;
    let row = rows.get(key);
    if (!row) {
      row = { purpose, addonId, label, expected: 0, approved: 0, pending: 0, rejected: 0 };
      rows.set(key, row);
    }
    return row;
  };
  const expect = (purpose: PaymentPurpose, amount: unknown, addonId: string | null = null, label?: string) => {
    if (satang(amount) > 0) rowOf(purpose, addonId, label).expected += satang(amount);
  };

  if (sale.paymentMethod === "wholesale") {
    // Owed on the bill, together with its other motorcycles
  } else if (sale.paymentMethod === "cash") {
    expect("motorcycle", (satang(sale.totalPrice) - satang(sale.discountAmount)) / 100);
  } else {
    expect("down_payment", sale.downPayment);
    if (sale.paymentMethod === "finance_company") {
      expect("finance_payout", sale.financeAmount);
      expect("commission", sale.commissionAmount);
    }
  }
  for (const sa of sale.saleAddons) {
    if (sa.billingOption === "pay_separately") expect("addon", sa.priceAtSale, sa.addonId, sa.addon.name);
  }

  // Money recorded for something the sale does not expect still gets a row, so it is never hidden
  for (const p of sale.payments) {
    const purpose = effectivePurpose(p, sale);
    const row = rowOf(purpose, purpose === "addon" ? p.addonId : null, p.addon?.name);
    row[p.rejectedAt ? "rejected" : p.verified ? "approved" : "pending"] += settledBy(p);
    // Left with the shop on top of the price: as much as was handed over is expected
    if (purpose === "transfer_fee" && !p.rejectedAt) row.expected += satang(p.amount);
  }

  return [...rows.values()].map((r) => ({
    purpose: r.purpose,
    addon_id: r.addonId,
    label: r.label,
    expected: r.expected / 100,
    approved: r.approved / 100,
    pending: r.pending / 100,
    rejected: r.rejected / 100,
    outstanding: Math.max(0, r.expected - r.approved - r.pending) / 100,
  }));
}

/** Whether the sale's down payment is approved in full. A recorded one that still waits is not. */
export async function downPaymentSettled(db: typeof prisma | Tx, saleId: string): Promise<boolean> {
  const rows = await saleReceivables(db, saleId);
  return !rows.some((r) => r.purpose === "down_payment" && r.approved < r.expected);
}

/**
 * Payments of a contract; some hang only on an installment. The installments are
 * looked up first, so that the database finds the payments by their own columns
 * and doesn't read every payment of the shop.
 */
export async function ofContract(db: typeof prisma | Tx, contractId: string) {
  const installments = await db.installment.findMany({ where: { contractId }, select: { id: true } });
  return { OR: [{ contractId }, { installmentId: { in: installments.map((i) => i.id) } }] };
}

/** Money approved on a contract, late fees included. */
export async function approvedOnContract(db: typeof prisma | Tx, contractId: string): Promise<number> {
  const { _sum } = await db.payment.aggregate({
    where: { ...(await ofContract(db, contractId)), verified: true },
    _sum: { amount: true },
  });
  return Number(_sum.amount ?? 0);
}
