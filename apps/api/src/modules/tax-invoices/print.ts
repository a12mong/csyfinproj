import type { Prisma } from "@prisma/client";
import type { Request } from "express";
import { asMoments, type DateRange, type DateWriter } from "../../lib/dates.js";
import { paperSheets, printPage, type PaperParts } from "../../lib/print-page.js";
import { prisma } from "../../lib/prisma.js";
import type { Shop } from "../../lib/shop.js";
import { userCan } from "../../middleware/auth.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/index.js";
import { NEWEST_FIRST } from "./figures.js";
import { invoiceParts } from "./paper.js";
import { billedSales } from "./subject.js";

const ON_PAPER = {
  customer: true,
  adjustments: { orderBy: NEWEST_FIRST, take: 1, include: { lines: true } },
  sale: { include: { motorcycle: true, buyerCustomer: true, financialInstitution: true } },
  promotionFee: true,
  wholesaleBill: { include: { sales: { include: { motorcycle: true }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] } } },
  payment: {
    include: {
      addon: true,
      installment: { include: { contract: { select: { status: true } } } },
      contract: { include: { contractSales: { include: { sale: { include: { motorcycle: true } } } } } },
      ...RECEIPT_OF_PAYMENT,
    },
  },
} satisfies Prisma.TaxInvoiceInclude;

/** Those who take the money need the customer's full ID number on the paper; people who only look don't. */
export const seesFullId = async (req: Request): Promise<boolean> =>
  (await userCan(req, "customers.view_pii")) ||
  (await userCan(req, "payments.edit")) ||
  (await userCan(req, "payments.approve_payment"));

export interface PaperOptions {
  shop: Shop;
  dates: DateWriter;
  /** Whether ID numbers are printed with most digits hidden */
  maskId: boolean;
  copies?: PaperParts["copies"];
}

function partsOf(invoice: Prisma.TaxInvoiceGetPayload<{ include: typeof ON_PAPER }>, options: PaperOptions): PaperParts {
  const { payment, wholesaleBill: bill } = invoice;
  return invoiceParts(
    { ...invoice, wholesaleBill: bill && { ...bill, sales: billedSales(bill) } },
    { ...options, receiptNumber: (payment && receiptOf(payment))?.receipt_number }
  );
}

/** One invoice as a page to print. Null when there is none with this id. */
export async function invoicePage(id: string, options: PaperOptions): Promise<string | null> {
  const invoice = await prisma.taxInvoice.findUnique({ where: { id }, include: ON_PAPER });
  return invoice && printPage(options.shop, partsOf(invoice, options));
}

/**
 * The sheets of every invoice dated in these days, in the order of the sales VAT
 * report. They are printed behind that report, which lists what was adjusted
 * (GET /reports/sales-invoices/print), and nowhere without it.
 */
export async function invoicePapers(days: DateRange, options: Omit<PaperOptions, "copies">): Promise<string[]> {
  const invoices = await prisma.taxInvoice.findMany({
    where: { issuedAt: asMoments(days) },
    include: ON_PAPER,
    orderBy: [{ issuedAt: "asc" }, { invoiceNumber: "asc" }],
  });
  return invoices.map((invoice) => paperSheets(options.shop, partsOf(invoice, options)));
}
