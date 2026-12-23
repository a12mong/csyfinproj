import { Router, type IRouter } from "express";
import { prisma } from "../../lib/prisma.js";
import { bangkokDayRange, bangkokMonthRange, todayInBangkok } from "../../lib/dates.js";
import { sendError } from "../../lib/http-error.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import {
  LIVE_INSTALLMENT,
  OPEN_INSTALLMENT,
  collectedIn,
  overdueInstallment,
  remainingOf,
  sumRemaining,
} from "../finance/money.js";

export const dashboardRouter: IRouter = Router();

dashboardRouter.use(requireAuth);

// The summary aggregates the whole database; it changes slowly and is hit by
// every user on login, so serve it from a short-lived in-memory cache.
const CACHE_TTL_MS = 60_000;
// `day` keeps yesterday's "today" from being served after midnight in Thailand.
let cache: { data: Awaited<ReturnType<typeof buildSummary>>; day: number; expiresAt: number } | null = null;

async function buildSummary(day: Date) {
  const today = bangkokDayRange(day);
  const month = bangkokMonthRange(day.getUTCFullYear(), day.getUTCMonth() + 1);

  const [
    motoByStatus,
    customersCount,
    activeSalesCount,
    activeContractsCount,
    overdueInstallments,
    dueTodayInstallments,
    todayMoney,
    monthMoney,
    monthInstallmentAgg,
    recentPayments,
    upcomingInstallments,
  ] = await Promise.all([
    prisma.motorcycle.groupBy({ by: ["status"], _count: { _all: true } }),
    prisma.customer.count(),
    prisma.sale.count({ where: { status: "active" } }),
    prisma.contract.count({ where: { status: "active" } }),
    prisma.installment.findMany({
      where: overdueInstallment(day),
      select: { amountDue: true, amountPaid: true },
    }),
    prisma.installment.findMany({
      where: { ...OPEN_INSTALLMENT, dueDate: { gte: today.start, lt: today.end } },
      select: { amountDue: true, amountPaid: true },
    }),
    collectedIn(today),
    collectedIn(month),
    prisma.installment.aggregate({
      _sum: { amountDue: true },
      where: { ...LIVE_INSTALLMENT, dueDate: { gte: month.start, lt: month.end } },
    }),
    prisma.payment.findMany({
      take: 5,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      include: {
        contract: { select: { contractNumber: true, customer: { select: { name: true } } } },
        sale: { select: { customer: { select: { name: true } } } },
        installment: {
          select: {
            installmentNumber: true,
            contract: { select: { contractNumber: true, customer: { select: { name: true } } } },
          },
        },
      },
    }),
    prisma.installment.findMany({
      take: 5,
      orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      where: { ...OPEN_INSTALLMENT, dueDate: { gte: today.start } },
      include: {
        contract: {
          select: { id: true, contractNumber: true, customer: { select: { name: true } } },
        },
        sale: { select: { customer: { select: { name: true } } } },
      },
    }),
  ]);

  const motoCount = (status: string) =>
    motoByStatus.find((m) => m.status === status)?._count._all ?? 0;

  return {
    generated_at: new Date().toISOString(),
    inventory: {
      total: motoByStatus.reduce((sum, m) => sum + m._count._all, 0),
      in_stock: motoCount("in_stock"),
      reserved: motoCount("reserved"),
      sold: motoCount("sold"),
    },
    customers: { total: customersCount },
    finance: {
      active_sales: activeSalesCount,
      active_contracts: activeContractsCount,
      overdue_count: overdueInstallments.length,
      overdue_amount: sumRemaining(overdueInstallments),
      due_today_count: dueTodayInstallments.length,
      due_today_amount: sumRemaining(dueTodayInstallments),
      // Approved money only, late fees included; the same figures as on /finance
      collected_today: todayMoney.collected,
      payments_today_count: todayMoney.count,
      pending_approval_today: todayMoney.pending,
      collected_month: monthMoney.collected,
      // Installments due this month, without late fees
      expected_month: Number(monthInstallmentAgg._sum.amountDue ?? 0),
    },
    recent_payments: recentPayments.map((p) => ({
      id: p.id,
      amount: Number(p.amount),
      channel: p.paymentChannel,
      verified: p.verified,
      rejected_at: p.rejectedAt,
      is_late_fee: p.isLateFee,
      payment_date: p.paymentDate,
      created_at: p.createdAt,
      customer_name:
        p.contract?.customer?.name ??
        p.installment?.contract?.customer?.name ??
        p.sale?.customer?.name ??
        null,
      contract_number:
        p.contract?.contractNumber ?? p.installment?.contract?.contractNumber ?? null,
    })),
    upcoming_installments: upcomingInstallments.map((i) => ({
      id: i.id,
      installment_number: i.installmentNumber,
      due_date: i.dueDate,
      remaining: remainingOf(i),
      customer_name: i.contract?.customer?.name ?? i.sale?.customer?.name ?? null,
      contract_id: i.contract?.id ?? null,
      contract_number: i.contract?.contractNumber ?? null,
    })),
  };
}

// GET /api/v1/dashboard/summary?refresh=1
dashboardRouter.get("/summary", requirePermission("dashboard", "view"), async (req, res) => {
  const forceRefresh = req.query["refresh"] === "1";
  try {
    const day = todayInBangkok();
    if (!forceRefresh && cache && cache.day === day.getTime() && cache.expiresAt > Date.now()) {
      res.json({ data: cache.data, cached: true });
      return;
    }
    const data = await buildSummary(day);
    cache = { data, day: day.getTime(), expiresAt: Date.now() + CACHE_TTL_MS };
    res.json({ data, cached: false });
  } catch (err: unknown) {
    sendError(res, err);
  }
});
