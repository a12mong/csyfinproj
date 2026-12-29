import type { Prisma } from "@prisma/client";
import { BIKE_FIELDS, bikeAnswer } from "../../lib/bike.js";
import { satang, sumOf } from "../../lib/money.js";
import { settledBy } from "../../lib/sale-receivables.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/index.js";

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
 * goods went out on credit, what they were sold for. Null when nobody recorded it.
 */
export function realAmount({ wholesaleBill, payment }: Pick<Subject, "wholesaleBill" | "payment">): number | null {
  if (wholesaleBill) return sumOf(billedSales(wholesaleBill), priceOf);
  return payment ? settledBy(payment) / 100 : null;
}

/** The sale or the contract was called off, and the invoice still counts */
export const isCancelledSale = ({ sale, wholesaleBill, payment }: Subject): boolean =>
  [sale, wholesaleBill, payment?.contract, payment?.installment?.contract].some((x) => x?.status === "cancelled");

/** As an answer of the API */
export function describeSubject(invoice: Subject) {
  const { payment, wholesaleBill: bill, sale } = invoice;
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
    /** What the motorcycles were sold for, discounts taken off */
    sale_price: sales.length > 0 ? sumOf(sales, priceOf) : null,
    /** Money that came in for this invoice, with tax that the payer kept back. Not on a wholesale bill: its money hangs on the bill */
    received: payment && {
      amount: settledBy(payment) / 100,
      withheld_tax: Number(payment.withheldTax ?? 0),
      date: payment.paymentDate.toISOString().slice(0, 10),
      channel: payment.paymentChannel,
    },
    receipt: payment && receiptOf(payment),
    real_amount: realAmount(invoice),
    sale_cancelled: isCancelledSale(invoice),
  };
}
