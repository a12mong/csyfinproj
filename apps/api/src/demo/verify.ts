import type { PrismaClient } from "@prisma/client";
import type { Api, Json } from "./api.js";
import { addDays, addMonths, realNow } from "./clock.js";
import type { Shop } from "./shop.js";

// After loading: do the figures of the shop agree with each other, does every page
// answer, and is there something of each kind left to do in front of the shop?

const satang = (n: unknown) => Math.round(Number(n ?? 0) * 100);
/** 1,234.50 as a report prints it */
const printed = (text: string | undefined) => satang((text ?? "").replace(/,/g, ""));

/** Queries that must find nothing: each row would be a contradiction */
const CONTRADICTIONS: Array<[what: string, sql: string]> = [
  [
    "an installment whose paid amount is not what its payments add up to",
    `SELECT i.id FROM installments i LEFT JOIN payments p
       ON p.installment_id = i.id AND p.rejected_at IS NULL AND p.is_late_fee = 0
     GROUP BY i.id, i.amount_paid HAVING i.amount_paid <> COALESCE(SUM(p.amount), 0)`,
  ],
  [
    "a closed contract that still has something to pay",
    `SELECT c.id FROM contracts c JOIN installments i ON i.contract_id = c.id
     WHERE c.status = 'completed' AND i.amount_paid < i.amount_due`,
  ],
  [
    "a motorcycle that is sold without a sale, or in stock with one",
    `SELECT m.id FROM motorcycles m
     LEFT JOIN sales s ON s.motorcycle_id = m.id AND s.status <> 'cancelled'
     GROUP BY m.id, m.status HAVING (m.status = 'sold') <> (COUNT(s.id) = 1)`,
  ],
  [
    "a part whose stock is not what was received, sold and corrected",
    `SELECT a.id FROM addons a WHERE a.type <> 'service' AND a.stock_qty <>
       (SELECT COALESCE(SUM(i.quantity), 0) FROM delivery_note_items i JOIN delivery_notes n ON n.id = i.delivery_note_id
          WHERE i.addon_id = a.id AND n.status = 'verified')
     + (SELECT COALESCE(SUM(x.\`change\`), 0) FROM stock_adjustments x WHERE x.addon_id = a.id)
     - (SELECT COUNT(*) FROM sale_addons sa JOIN sales s ON s.id = sa.sale_id
          WHERE sa.addon_id = a.id AND s.status <> 'cancelled')`,
  ],
  [
    "a tax invoice that differs from its payment",
    `SELECT t.id FROM tax_invoices t JOIN payments p ON p.id = t.payment_id
     WHERE t.total_amount <> p.amount + COALESCE(p.withheld_tax, 0) OR t.total_amount <> t.amount + t.vat_amount`,
  ],
  [
    "an adjustment that does not start from the amounts before it",
    `SELECT a.id FROM tax_invoice_adjustments a JOIN tax_invoices t ON t.id = a.tax_invoice_id
     LEFT JOIN tax_invoice_adjustments b ON b.id = (SELECT x.id FROM tax_invoice_adjustments x
       WHERE x.tax_invoice_id = a.tax_invoice_id AND x.adjustment_number < a.adjustment_number ORDER BY x.adjustment_number DESC LIMIT 1)
     WHERE a.amount_before <> COALESCE(b.amount_after, t.amount) OR a.vat_before <> COALESCE(b.vat_after, t.vat_amount)`,
  ],
  [
    "a sale that waits to learn a commission it already has",
    "SELECT id FROM sales WHERE commission_awaited = 1 AND (commission_amount IS NOT NULL OR status = 'cancelled')",
  ],
  [
    "a sale whose commission is in a monthly sum and also comes by itself, or not from that company",
    `SELECT s.id FROM sales s JOIN promotion_fees f ON f.id = s.promotion_fee_id
     WHERE s.commission_awaited = 1 OR s.commission_amount IS NOT NULL OR s.invoice_customer_id <> f.customer_id
        OR EXISTS (SELECT 1 FROM payments p WHERE p.sale_id = s.id AND p.purpose = 'commission' AND p.rejected_at IS NULL)`,
  ],
  [
    "a monthly sum that brought in money without a tax invoice, or more than the invoice says",
    `SELECT p.promotion_fee_id FROM payments p LEFT JOIN tax_invoices t ON t.promotion_fee_id = p.promotion_fee_id
     WHERE p.promotion_fee_id IS NOT NULL AND p.verified = 1
     GROUP BY p.promotion_fee_id, t.total_amount HAVING t.total_amount IS NULL OR SUM(p.amount + COALESCE(p.withheld_tax, 0)) > t.total_amount`,
  ],
  [
    "an approved payment with more than one tax invoice",
    "SELECT payment_id FROM tax_invoices WHERE payment_id IS NOT NULL GROUP BY payment_id HAVING COUNT(*) > 1",
  ],
  [
    "a receipt whose total is not the new money on it",
    `SELECT r.id FROM receipts r JOIN receipt_items i ON i.receipt_id = r.id JOIN payments p ON p.id = i.payment_id
     GROUP BY r.id, r.total_amount HAVING r.total_amount <> SUM(IF(p.payment_channel = 'deposit', 0, i.amount))`,
  ],
  [
    "a day whose drawer does not open with what was counted before",
    `SELECT c.id FROM cash_counts c WHERE c.status <> 'returned' AND c.is_start = 0 AND c.opening_amount <>
       (SELECT b.counted_amount FROM cash_counts b WHERE b.status <> 'returned'
          AND (b.business_date < c.business_date OR (b.business_date = c.business_date AND b.is_start = 1))
        ORDER BY b.business_date DESC, b.is_start ASC LIMIT 1)`,
  ],
  [
    "cash of a customer that was counted twice",
    "SELECT payment_id FROM cash_count_items WHERE kind = 'received' GROUP BY payment_id HAVING COUNT(*) > 1",
  ],
  [
    "a purchase invoice whose motorcycles cost something else than it says",
    `SELECT p.id FROM purchase_invoices p JOIN purchase_invoice_items i ON i.purchase_invoice_id = p.id
     WHERE p.status = 'confirmed' AND p.difference_reason IS NULL
     GROUP BY p.id, p.subtotal, p.vat_amount HAVING p.subtotal <> SUM(i.cost_price) OR p.vat_amount <> SUM(i.cost_vat)`,
  ],
];

const TIMES = [
  ["sales", "created_at"],
  ["payments", "created_at"],
  ["contracts", "created_at"],
  ["receipts", "issued_at"],
  ["tax_invoices", "issued_at"],
  ["tax_invoice_adjustments", "created_at"],
  ["promotion_fees", "created_at"],
  ["cash_counts", "counted_at"],
  ["cash_entries", "created_at"],
  ["motorcycles", "created_at"],
  ["customers", "created_at"],
  ["delivery_notes", "created_at"],
  ["audit_logs", "created_at"],
] as const;

export interface Findings {
  problems: string[];
  /** What waits for someone's decision when the shop looks at it */
  waiting: Record<string, number>;
}

export async function verify(prisma: PrismaClient, api: Api, shop: Shop): Promise<Findings> {
  const problems: string[] = [];
  const { span, team } = shop;
  const rows = <T>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);

  for (const [what, sql] of CONTRADICTIONS) {
    const found = await rows(sql);
    if (found.length > 0) problems.push(`${found.length} × ${what}`);
  }

  // Every moment lies between the setup and now
  const from = new Date(`${span.setup}T00:00:00+07:00`);
  const until = new Date(realNow());
  for (const [table, column] of TIMES) {
    const [row] = await prisma.$queryRawUnsafe<Array<{ n: bigint }>>(
      `SELECT COUNT(*) AS n FROM ${table} WHERE (${column} < ? OR ${column} > ?)${table === "customers" ? " AND is_line_linked = 0" : ""}`,
      from,
      until
    );
    if (row!.n > 0n) problems.push(`${row!.n} rows of ${table} are dated outside the period`);
  }
  // Rows of a day that were stamped by the machine's clock would all be from now
  const [stamped] = await rows<{ n: bigint }>(
    "SELECT COUNT(*) AS n FROM payments WHERE DATEDIFF(DATE_ADD(created_at, INTERVAL 7 HOUR), payment_date) > 25 AND notes NOT LIKE 'นำเข้าจากกระดาษ%' AND purpose NOT IN ('finance_payout', 'commission')"
  );
  if (stamped!.n > 0n) problems.push(`${stamped!.n} payments were recorded long after their day`);

  await checkReports(api, shop, prisma, problems);
  await checkPages(api, shop, problems);

  const waiting: Record<string, number> = {};
  const payments = await api.get(team.admin, "/payments?verified=false&limit=100");
  waiting["payments"] = (payments.data as Json[]).filter((p) => p.batchId || p.purpose === "down_payment" || p.purpose === "motorcycle" || p.purpose === "addon").length;
  const drawer = await api.get(team.admin, "/cash-drawer");
  waiting["drawer counts"] = drawer.waiting.length;
  waiting["drawer entries"] = (drawer.round.entries as Json[]).filter((e) => e.status === "pending").length;
  waiting["deposit payouts"] = (await prisma.depositPayout.count({ where: { cashEntryId: null, status: "pending" } }));
  waiting["deposits held"] = await prisma.customerDeposit.count({ where: { closedAt: null } });
  waiting["bikes to approve"] = await prisma.deliveryNote.count({ where: { status: "pending", bikeScan: true, submittedAt: { not: null } } });
  waiting["bikes being received"] = await prisma.deliveryNote.count({ where: { status: "pending", bikeScan: true, submittedAt: null } });
  waiting["parts to check"] = await prisma.deliveryNote.count({ where: { status: "pending", bikeScan: false } });
  waiting["draft purchase invoices"] = await prisma.purchaseInvoice.count({ where: { status: "draft" } });
  waiting["finance money expected"] = await prisma.payment.count({
    where: { purpose: { in: ["finance_payout", "commission"] }, batchId: null, verified: false, rejectedAt: null },
  });
  waiting["adjusted tax invoices"] = await prisma.taxInvoiceAdjustment.count();
  waiting["commissions not known yet"] = await prisma.sale.count({ where: { commissionAwaited: true } });
  waiting["monthly sums without an invoice"] = await prisma.promotionFee.count({ where: { cancelledAt: null, taxInvoice: null } });
  waiting["monthly sums not paid"] = await prisma.promotionFee.count({ where: { cancelledAt: null, taxInvoice: { isNot: null }, payments: { none: {} } } });
  waiting["wholesale bills open"] = await prisma.wholesaleBill.count({ where: { status: "open" } });
  waiting["wholesale bills overdue"] = await prisma.wholesaleBill.count({ where: { status: "open", dueDate: { lt: new Date(span.end) } } });
  for (const [what, n] of Object.entries(waiting)) if (n === 0) problems.push(`nothing to show for: ${what}`);

  const statuses = await prisma.contract.groupBy({ by: ["status"], _count: true });
  for (const status of ["active", "completed", "defaulted"]) {
    if (!statuses.some((s) => s.status === status)) problems.push(`no contract is ${status}`);
  }
  return { problems, waiting };
}

/** The reports of each month, against the tables they are made from */
async function checkReports(api: Api, { span, team }: Shop, prisma: PrismaClient, problems: string[]): Promise<void> {
  const read = async (key: string, from: string, to: string) =>
    (await api.get(team.admin, `/reports/${key}?from=${from}&to=${to}`)) as Json;
  const totalOf = (report: Json): number[] => {
    const total = (report.sheets[0].rows as Json[]).filter((r) => r.kind === "total").pop();
    // A month in which nothing happened yet has no total
    return total ? (total.cells as string[]).map(printed) : [0, 0];
  };

  for (let month = span.start; month <= span.end; month = addMonths(month, 1)) {
    const last = addDays(addMonths(month, 1), -1);
    const to = last > span.end ? span.end : last;
    const start = new Date(`${month}T00:00:00+07:00`);
    const end = new Date(`${addMonths(month, 1)}T00:00:00+07:00`);

    const issuedAt = { gte: start, lt: end };
    const sold = await prisma.taxInvoice.aggregate({ where: { issuedAt }, _sum: { amount: true, vatAmount: true } });
    const adjusted = await prisma.taxInvoiceAdjustment.aggregate({
      where: { taxInvoice: { issuedAt } },
      _sum: { amountBefore: true, vatBefore: true, amountAfter: true, vatAfter: true },
    });
    const [net, vat] = totalOf(await read("sales_vat", month, to));
    if (
      net !== satang(sold._sum.amount) + satang(adjusted._sum.amountAfter) - satang(adjusted._sum.amountBefore) ||
      vat !== satang(sold._sum.vatAmount) + satang(adjusted._sum.vatAfter) - satang(adjusted._sum.vatBefore)
    ) {
      problems.push(`the sales VAT report of ${month.slice(0, 7)} differs from the tax invoices`);
    }

    const days = { gte: new Date(month), lt: new Date(addMonths(month, 1)) };
    const bikes = await prisma.purchaseInvoice.aggregate({
      where: { status: "confirmed", invoiceDate: days },
      _sum: { subtotal: true, vatAmount: true },
    });
    const notes = await prisma.deliveryNote.aggregate({
      where: { status: "verified", bikeScan: false, documentDate: days },
      _sum: { subtotal: true, vatAmount: true },
    });
    const [bought, paidVat] = totalOf(await read("purchase_vat", month, to));
    if (
      bought !== satang(bikes._sum.subtotal) + satang(notes._sum.subtotal) ||
      paidVat !== satang(bikes._sum.vatAmount) + satang(notes._sum.vatAmount)
    ) {
      problems.push(`the purchase VAT report of ${month.slice(0, 7)} differs from the suppliers' invoices`);
    }
    for (const key of ["stock_movement", "stock_on_hand", "customer_deposits"]) await read(key, month, to);
    await read("daily_cash_flow", to, to);
  }
}

/** Every page of the web app asks one of these when it opens. */
async function checkPages(api: Api, { team, span }: Shop, problems: string[]): Promise<void> {
  const month = span.end.slice(0, 7);
  const pages = [
    "/dashboard/summary?refresh=1",
    "/motorcycles?limit=20",
    "/addons",
    "/delivery-notes?limit=20",
    "/purchase-invoices?limit=20",
    "/purchase-invoices/available-bikes",
    "/sales?limit=20",
    "/sales/commissions-waiting",
    "/wholesale-bills?state=all",
    "/promotion-fees?state=open",
    "/promotion-fees?state=paid",
    "/promotion-fees?state=uninvoiced",
    "/deposits?state=all",
    "/customers?limit=20",
    "/contracts",
    "/contract-imports/incomplete",
    "/payments/bills?verified=false",
    "/payments?verified=true&limit=20",
    "/payments?rejected=true",
    "/receipts",
    "/receipts?state=void",
    `/cash-drawer/counts?month=${month}`,
    "/finance/overview",
    "/finance/contracts",
    `/finance/daily-summary?date=${span.end}`,
    `/finance/monthly-summary?month=${month}`,
    "/finance/upcoming-due?days=30",
    "/finance/notification-batches",
    "/notifications/logs",
    "/audit-logs",
    "/reports",
  ];
  for (const page of pages) {
    try {
      const answer = await api.get(team.admin, page);
      const list = Array.isArray(answer) ? answer : Array.isArray(answer?.data) ? answer.data : null;
      if (list?.length === 0) problems.push(`${page} is empty`);
    } catch (err) {
      problems.push(`${page}: ${(err as Error).message}`);
    }
  }
}
