import type { Prisma } from "@prisma/client";

const name = { select: { name: true } } as const;

/** Include these with a payment that is no contract's and no sale's */
export const OTHER_OWNERS = {
  wholesaleBill: { select: { billNumber: true, customer: name } },
  deposit: { select: { depositNumber: true, customer: name } },
  promotionFee: { select: { feeNumber: true, customer: name } },
} satisfies Prisma.PaymentInclude;

interface Named {
  customer: { name: string };
}
type Contract = (Named & { contractNumber: string }) | null;
interface OwnedPayment {
  contract?: Contract;
  installment?: { contract?: Contract; sale?: Named | null } | null;
  wholesaleBill?: (Named & { billNumber: string }) | null;
  deposit?: (Named & { depositNumber: string }) | null;
  promotionFee?: (Named & { feeNumber: string }) | null;
  sale?: (Named & { buyerCustomer?: { name: string } | null }) | null;
}

/** The number staff know a payment by: its contract, wholesale bill, deposit or promotion fee. A sale has none of its own. */
export const documentOf = (p: OwnedPayment): string | null =>
  (p.contract ?? p.installment?.contract)?.contractNumber ??
  p.wholesaleBill?.billNumber ??
  p.deposit?.depositNumber ??
  p.promotionFee?.feeNumber ??
  null;

/** Whose money it is, by name */
export const payerNameOf = (p: OwnedPayment): string | null =>
  (p.contract ?? p.installment?.contract)?.customer.name ??
  p.wholesaleBill?.customer.name ??
  p.deposit?.customer.name ??
  p.promotionFee?.customer.name ??
  p.sale?.buyerCustomer?.name ??
  p.sale?.customer.name ??
  p.installment?.sale?.customer.name ??
  null;
