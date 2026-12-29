import type { Prisma } from "@prisma/client";
import { BIKE_FIELDS, bikeAnswer } from "../../lib/bike.js";
import { satang, sumOf } from "../../lib/money.js";
import { settledBy } from "../../lib/sale-receivables.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/index.js";
import { currentFigures } from "./figures.js";

// What an invoice is about: the motorcycles, the contract or the bill, and what the
// shop really sold and received. An adjustment changes none of these.

const soldBike = {
  id: true,
  status: true,
  totalPrice: true,
  discountAmount: true,
  motorcycle: { select: { ...BIKE_FIELDS, id: true } },
} satisfies Prisma.SaleSelect;

/** Include this with a tax invoice for the functions below. */
export const SUBJECT = {
  customer: { select: { id: true, name: true } },
  sale: { select: soldBike },
  wholesaleBill: {
    select: { id: true, billNumber: true, status: true, sales: { select: soldBike, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  },
  payment: {
    select: {
      id: true,
      amount: true,
      withheldTax: true,
      paymentDate: true,
      paymentChannel: true,
      addon: { select: { name: true } },
      installment: { select: { installmentNumber: true, contract: { select: { id: true, contractNumber: true, status: true } } } },
      contract: {
        select: { id: true, contractNumber: true, status: true, contractSales: { select: { sale: { select: soldBike } } } },
      },
      ...RECEIPT_OF_PAYMENT,
    },
  },
  promotionFee: {
    select: {
      id: true,
      feeNumber: true,
      description: true,
      cancelledAt: true,
      payments: {
        where: { verified: true },
        select: { amount: true, withheldTax: true, paymentDate: true, paymentChannel: true, ...RECEIPT_OF_PAYMENT },
        orderBy: [{ paymentDate: "desc" }, { createdAt: "desc" }],
      },
    },
  },
} satisfies Prisma.TaxInvoiceInclude;
type WithSubject = Prisma.TaxInvoiceGetPayload<{ include: typeof SUBJECT }>;
type Subject = Pick<WithSubject, keyof typeof SUBJECT>;
type SoldBike = NonNullable<Subject["sale"]>;

export const priceOf = (sale: Pick<SoldBike, "totalPrice" | "discountAmount">) =>
  (satang(sale.totalPrice) - satang(sale.discountAmount)) / 100;

/** The sales on a wholesale invoice. With the invoice made, only the whole bill can be cancelled: then all of them were on it */
export function billedSales<S extends { status: string }>(bill: { status: string; sales: S[] }): S[] {
  return bill.status === "cancelled" ? bill.sales : bill.sales.filter((s) => s.status !== "cancelled");
}

/** The sales whose motorcycles the invoice is for */
function salesOf({ sale, wholesaleBill, payment }: Subject): SoldBike[] {
  if (wholesaleBill) return billedSales(wholesaleBill);
  const contracted = payment?.contract?.contractSales.map((cs) => cs.sale) ?? [];
  return contracted.length > 0 ? contracted : sale ? [sale] : [];
}

/**
 * What really happened: the money that came in for this invoice, or, where the
 * goods went out on credit, what they were sold for. Null when nobody recorded it, and
 * for a promotion fee while less has come in than the invoice says: the rest may follow.
 */
export function realAmount(invoice: Pick<Subject, "wholesaleBill" | "payment" | "promotionFee"> & Parameters<typeof currentFigures>[0]): number | null {
  const { wholesaleBill, payment, promotionFee } = invoice;
  if (wholesaleBill) return sumOf(billedSales(wholesaleBill), priceOf);
  if (promotionFee) {
    const approved = sumOf(promotionFee.payments, (p) => settledBy(p) / 100);
    return approved >= currentFigures(invoice).total ? approved : null;
  }
  return payment ? settledBy(payment) / 100 : null;
}

/** What the invoice is for was called off, and the invoice still counts */
export const isCancelledSale = ({ sale, wholesaleBill, payment, promotionFee }: Subject): boolean =>
  !!promotionFee?.cancelledAt ||
  [sale, wholesaleBill, payment?.contract, payment?.installment?.contract].some((x) => x?.status === "cancelled");

/** The money behind one invoice, the last first. None on a wholesale bill: its money hangs on the bill */
const paymentsOf = ({ payment, promotionFee }: Subject) => (payment ? [payment] : (promotionFee?.payments ?? []));

/** What came in all together */
function received(invoice: Subject) {
  const payments = paymentsOf(invoice);
  const [last] = payments;
  return (
    last && {
      amount: sumOf(payments, (p) => settledBy(p) / 100),
      /** Kept back by the payer, and part of the amount */
      withheld_tax: sumOf(payments, (p) => p.withheldTax),
      date: last.paymentDate.toISOString().slice(0, 10),
      channel: last.paymentChannel,
    }
  );
}

/** As an answer of the API */
export function describeSubject(invoice: WithSubject & Parameters<typeof currentFigures>[0]) {
  const { payment, wholesaleBill: bill, sale, promotionFee: fee } = invoice;
  const contract = payment?.contract ?? payment?.installment?.contract ?? null;
  const sales = salesOf(invoice);
  return {
    customer: invoice.customer,
    bikes: sales.map((s) => ({ sale_id: s.id, price: priceOf(s), motorcycle: bikeAnswer(s.motorcycle) })),
    sale_id: bill ? null : (sale?.id ?? null),
    contract: contract && { id: contract.id, contract_number: contract.contractNumber },
    installment_number: payment?.installment?.installmentNumber ?? null,
    addon: payment?.addon?.name ?? null,
    bill: bill && { id: bill.id, bill_number: bill.billNumber },
    promotion: fee && { id: fee.id, fee_number: fee.feeNumber, description: fee.description },
    /** What the motorcycles were sold for, discounts taken off */
    sale_price: sales.length > 0 ? sumOf(sales, priceOf) : null,
    received: received(invoice) ?? null,
    receipt: paymentsOf(invoice).map(receiptOf).find(Boolean) ?? null,
    real_amount: realAmount(invoice),
    sale_cancelled: isCancelledSale(invoice),
  };
}
