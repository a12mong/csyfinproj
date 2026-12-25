import type { Prisma } from "@prisma/client";

/** Include this with a payment to know the receipt that covers it. */
export const RECEIPT_OF_PAYMENT = {
  receiptItems: {
    where: { activePaymentId: { not: null } },
    select: { receipt: { select: { id: true, receiptNumber: true } } },
  },
} satisfies Prisma.PaymentInclude;

export const receiptOf = (payment: { receiptItems: Array<{ receipt: { id: string; receiptNumber: string } }> }) => {
  const receipt = payment.receiptItems[0]?.receipt;
  return receipt ? { id: receipt.id, receipt_number: receipt.receiptNumber } : null;
};
