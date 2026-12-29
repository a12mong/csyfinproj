import type { Payment } from "@prisma/client";
import { parsePaging } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { effectivePurpose, type PaymentPurpose } from "../../lib/sale-receivables.js";
import { billFiguresOf, billLedger, UNAPPROVED_RECEIPTS } from "../balances/index.js";
import { RECEIPT_OF_PAYMENT, receiptOf } from "../receipts/index.js";
import { INVOICE_NUMBERS } from "../tax-invoices/index.js";
import type { ListBillsQuery } from "./payments.schemas.js";
import { bike, paymentsOrder, paymentsWhere, person, saleSummary, slipTotals } from "./payments.service.js";
import { feeFiguresOf, feeLedger } from "./promotion-money.js";

// A bill is what a payment belongs to: the contract for installments and late
// fees, the wholesale bill for what another shop pays, the sale for everything
// paid on the sale itself (also with a deposit, and for the installments of old
// sales without a contract), the deposit for money a customer only leaves with the
// shop, and the promotion fee for what a finance company pays for a month. The same
// choice as when a payment is approved.

type Links = Pick<Payment, "id" | "contractId" | "saleId" | "installmentId" | "wholesaleBillId" | "depositId" | "promotionFeeId">;

interface Bill {
  kind: "sale" | "contract" | "wholesale" | "deposit" | "promotion" | "other";
  id: string;
}

const LINKS = {
  id: true,
  contractId: true,
  saleId: true,
  installmentId: true,
  wholesaleBillId: true,
  depositId: true,
  promotionFeeId: true,
} as const;

/** Tells the bill of each of `rows`. Some old rows hang only on an installment. */
async function billFinder(rows: Links[]) {
  const ids = [...new Set(rows.flatMap((r) => (!r.contractId && r.installmentId ? [r.installmentId] : [])))];
  const installments = ids.length
    ? await prisma.installment.findMany({
        where: { id: { in: ids } },
        select: { id: true, contractId: true, saleId: true },
      })
    : [];
  const installmentOf = new Map(installments.map((i) => [i.id, i]));

  return (row: Links): Bill => {
    const installment = installmentOf.get(row.installmentId ?? "");
    const contractId = row.contractId ?? installment?.contractId;
    if (contractId) return { kind: "contract", id: contractId };
    if (row.wholesaleBillId) return { kind: "wholesale", id: row.wholesaleBillId };
    if (row.promotionFeeId) return { kind: "promotion", id: row.promotionFeeId };
    const saleId = row.saleId ?? installment?.saleId;
    if (saleId) return { kind: "sale", id: saleId };
    // Without a bill: never made by the system, but the money must not go missing from the list
    return row.depositId ? { kind: "deposit", id: row.depositId } : { kind: "other", id: row.id };
  };
}

/** The order in which the items of a bill are read. What the buyer pays comes first. */
const ITEM_ORDER: PaymentPurpose[] = [
  "motorcycle",
  "down_payment",
  "addon",
  "wholesale",
  "booking_deposit",
  "transfer_fee",
  "installment",
  "late_fee",
  "finance_payout",
  "commission",
  "promotion_fee",
];

const stateOf = (p: { verified: boolean; rejectedAt: Date | null }) =>
  p.rejectedAt ? "rejected" : p.verified ? "approved" : "pending";

/**
 * What is left of each sale's bill besides the payments in `shown`, by state:
 * a helmet that waits for approval, on a motorcycle that is already paid.
 */
async function otherPaymentsOfSales(saleIds: string[], shown: string[]) {
  // Looked up first: asked for through the payments, the database reads all of them
  const installments = saleIds.length
    ? await prisma.installment.findMany({ where: { saleId: { in: saleIds }, contractId: null }, select: { id: true } })
    : [];
  const rows = saleIds.length
    ? await prisma.payment.findMany({
        where: {
          id: { notIn: shown },
          contractId: null,
          OR: [{ saleId: { in: saleIds } }, { installmentId: { in: installments.map((i) => i.id) } }],
        },
        select: { ...LINKS, amount: true, verified: true, rejectedAt: true },
      })
    : [];
  const billOf = await billFinder(rows);
  return (saleId: string) => {
    const others = {
      approved: { count: 0, satang: 0 },
      pending: { count: 0, satang: 0 },
      rejected: { count: 0, satang: 0 },
    };
    for (const row of rows) {
      const bill = billOf(row);
      if (bill.kind !== "sale" || bill.id !== saleId) continue;
      const state = others[stateOf(row)];
      state.count += 1;
      state.satang += Math.round(Number(row.amount) * 100);
    }
    const inBaht = ({ count, satang }: { count: number; satang: number }) => ({ count, amount: satang / 100 });
    return {
      approved: inBaht(others.approved),
      pending: inBaht(others.pending),
      rejected: inBaht(others.rejected),
    };
  };
}

/** Payments put together by bill, the bill with the newest payment first. Pages count bills. */
export async function listPaymentBills({ kind, ...query }: ListBillsQuery) {
  const { page, limit, skip } = parsePaging(query);
  const links = await prisma.payment.findMany({
    where: paymentsWhere(query),
    select: { ...LINKS, batchId: true },
    orderBy: paymentsOrder(query),
  });

  const billOf = await billFinder(links);
  const groups = new Map<string, Bill & { paymentIds: string[] }>();
  /** Place of each slip in the list, so that the rows of one slip stay together */
  const slipOrder = new Map<string, number>();
  for (const row of links) {
    const bill = billOf(row);
    const key = `${bill.kind}:${bill.id}`;
    const group = groups.get(key);
    if (group) group.paymentIds.push(row.id);
    else groups.set(key, { ...bill, paymentIds: [row.id] });
    const slip = row.batchId ?? row.id;
    if (!slipOrder.has(slip)) slipOrder.set(slip, slipOrder.size);
  }

  const all = [...groups.values()];
  const countOf = (wanted: Bill["kind"]) => all.filter((b) => b.kind === wanted).length;
  const counts = {
    all: all.length,
    sale: countOf("sale"),
    contract: countOf("contract"),
    wholesale: countOf("wholesale"),
    deposit: countOf("deposit"),
    promotion: countOf("promotion"),
  };
  const bills = all.filter((b) => !kind || b.kind === kind).slice(skip, skip + limit);
  const idsOf = (wanted: Bill["kind"]) => bills.filter((b) => b.kind === wanted).map((b) => b.id);
  const paymentIds = bills.flatMap((b) => b.paymentIds);

  const [payments, sales, contracts, wholesaleBills, deposits, promotionFees, othersOf] = await Promise.all([
    prisma.payment.findMany({
      where: { id: { in: paymentIds } },
      include: {
        installment: { select: { id: true, installmentNumber: true, dueDate: true } },
        addon: person,
        recordedBy: person,
        verifiedBy: person,
        rejectedBy: person,
        taxInvoices: INVOICE_NUMBERS,
        deposit: {
          select: { id: true, depositNumber: true, payments: { where: UNAPPROVED_RECEIPTS, select: { id: true } } },
        },
        ...RECEIPT_OF_PAYMENT,
      },
    }),
    prisma.sale.findMany({
      where: { id: { in: idsOf("sale") } },
      select: { ...saleSummary.select, saleDate: true, createdAt: true },
    }),
    prisma.contract.findMany({
      where: { id: { in: idsOf("contract") } },
      select: {
        id: true,
        contractNumber: true,
        status: true,
        customer: person,
        contractSales: { select: { sale: { select: { id: true, motorcycle: bike } } } },
      },
    }),
    prisma.wholesaleBill.findMany({
      where: { id: { in: idsOf("wholesale") } },
      select: {
        id: true,
        billNumber: true,
        billDate: true,
        dueDate: true,
        status: true,
        customer: person,
        sales: {
          where: { status: { not: "cancelled" } },
          select: { ...billLedger.sales.select, id: true, motorcycle: bike },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        },
        payments: billLedger.payments,
      },
    }),
    prisma.customerDeposit.findMany({
      where: { id: { in: idsOf("deposit") } },
      select: { id: true, depositNumber: true, kind: true, wanted: true, customer: person, motorcycle: bike },
    }),
    prisma.promotionFee.findMany({ where: { id: { in: idsOf("promotion") } }, include: { customer: person, ...feeLedger } }),
    otherPaymentsOfSales(idsOf("sale"), paymentIds),
  ]);
  const slipOf = await slipTotals(payments);
  const paymentById = new Map(payments.map((p) => [p.id, p]));
  const saleById = new Map(sales.map((s) => [s.id, s]));
  const contractById = new Map(contracts.map((c) => [c.id, c]));
  const wholesaleById = new Map(
    wholesaleBills.map(({ payments, sales, ...bill }) => [
      bill.id,
      {
        ...bill,
        ...billFiguresOf({ sales, payments }),
        sales: sales.map(({ id, motorcycle }) => ({ id, motorcycle })),
      },
    ])
  );
  const promotionById = new Map(
    promotionFees.map((fee) => {
      const { id, feeNumber, description, customer, cancelledAt, taxInvoice } = fee;
      const { total, outstanding } = feeFiguresOf(fee);
      return [id, { id, feeNumber, description, customer, cancelledAt, total, outstanding, invoiceNumber: taxInvoice?.invoiceNumber ?? null }];
    })
  );
  const depositById = new Map(deposits.map((d) => [d.id, d]));

  const data = bills.map((bill) => {
    const sale = (bill.kind === "sale" && saleById.get(bill.id)) || null;
    const items = bill.paymentIds
      .flatMap((id) => paymentById.get(id) ?? [])
      .map(({ receiptItems, deposit, ...p }) => ({
        ...p,
        // Its use can't be approved before the money that came into it
        deposit: deposit && { id: deposit.id, depositNumber: deposit.depositNumber, waiting: deposit.payments.length > 0 },
        purpose: effectivePurpose(p, sale),
        receipt: receiptOf({ receiptItems }),
        ...slipOf(p.batchId),
      }));
    const orderOf = (p: (typeof items)[number]) => [
      ITEM_ORDER.indexOf(p.purpose),
      slipOrder.get(p.batchId ?? p.id)!,
      p.installment?.installmentNumber ?? 0,
      p.createdAt.getTime(),
    ];
    const order = new Map(items.map((p) => [p.id, orderOf(p)]));
    items.sort((a, b) => {
      const [x, y] = [order.get(a.id)!, order.get(b.id)!];
      const differs = x.findIndex((n, i) => n !== y[i]);
      return differs < 0 ? 0 : x[differs]! - y[differs]!;
    });
    return {
      kind: bill.kind,
      id: bill.id,
      sale,
      contract: (bill.kind === "contract" && contractById.get(bill.id)) || null,
      wholesale: (bill.kind === "wholesale" && wholesaleById.get(bill.id)) || null,
      deposit: (bill.kind === "deposit" && depositById.get(bill.id)) || null,
      promotion: (bill.kind === "promotion" && promotionById.get(bill.id)) || null,
      payments: items,
      others: sale && othersOf(sale.id),
    };
  });
  return { data, total: kind ? counts[kind] : counts.all, page, counts };
}
