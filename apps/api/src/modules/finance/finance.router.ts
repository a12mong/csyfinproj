import { Router, type IRouter } from "express";
import type { ContractStatus, Prisma } from "@prisma/client";
import { z } from "zod";
import { BIKE_FIELDS } from "../../lib/bike.js";
import { prisma } from "../../lib/prisma.js";
import { bangkokDayRange, bangkokMonthRange, businessDate, todayInBangkok } from "../../lib/dates.js";
import { httpError, parsePaging, sendError } from "../../lib/http-error.js";
import { BILL_AND_DEPOSIT, documentOf, payerNameOf } from "../../lib/payment-owner.js";
import { LIVE_CONTRACT_STATUSES, effectivePurpose } from "../../lib/sale-receivables.js";
import { requireAuth, requirePermission } from "../../middleware/auth.js";
import { lateFeeDebts } from "../late-fees/index.js";
import { sendInstallmentReminder } from "../notifications/index.js";
import {
  createNotificationBatch,
  processNotificationBatch,
  listNotificationBatches,
} from "./notification-batches.service.js";
import {
  isOpen,
  isOverdueInstallment,
  LIVE_INSTALLMENT,
  OPEN_INSTALLMENT,
  overdueInstallment,
  remainingOf,
  sumRemaining,
} from "../installments/index.js";
import { collectedIn, NEW_MONEY } from "../payments/index.js";
import { sumOf } from "../../lib/money.js";

export const financeRouter: IRouter = Router();

// Require auth for all finance endpoints
financeRouter.use(requireAuth);

const customerSelect = {
  select: { id: true, name: true, phone: true, lineId: true, isLineLinked: true },
} as const;

// ─── Query values ─────────────────────────────────────────────────────────────

const anyDate = businessDate({ maxFutureDays: 36_500 });

/** A day from the query as a date-only value; default today in Thailand. */
function dayFrom(value: unknown): Date {
  if (value === undefined || value === "") return todayInBangkok();
  const parsed = anyDate.safeParse(value);
  if (!parsed.success) throw httpError(400, parsed.error.issues[0]!.message);
  return new Date(`${parsed.data}T00:00:00.000Z`);
}

/** A month from the query, YYYY-MM, as its first day; default this month in Thailand. */
function monthFrom(value: unknown): Date {
  if (value === undefined || value === "") return todayInBangkok();
  return dayFrom(typeof value === "string" ? `${value}-01` : value);
}

const contractStatuses = z.array(z.enum(["active", "completed", "defaulted", "cancelled"]));

function statusesFrom(value: unknown): ContractStatus[] {
  if (value === undefined || value === "") return LIVE_CONTRACT_STATUSES;
  const parsed = contractStatuses.safeParse(String(value).split(",").map((s) => s.trim()));
  if (!parsed.success) throw httpError(400, "สถานะสัญญาไม่ถูกต้อง");
  return parsed.data;
}

const channelSchema = z.enum(["line", "sms", "email"]).optional();

function channelFrom(value: unknown) {
  const parsed = channelSchema.safeParse(value ?? undefined);
  if (!parsed.success) throw httpError(400, "ช่องทางแจ้งเตือนไม่ถูกต้อง");
  return parsed.data;
}

// ─── Figures ──────────────────────────────────────────────────────────────────

// GET /api/v1/finance/overview
// Lightweight aggregates for the KPI strip — avoids loading every contract
// with all installments just to show headline numbers.
financeRouter.get("/overview", requirePermission("finance", "view"), async (_req, res) => {
  try {
    const [contractsCount, owed, overdue, pending, lateFees] = await Promise.all([
      prisma.contract.count({ where: { status: { in: LIVE_CONTRACT_STATUSES } } }),
      prisma.installment.aggregate({
        _sum: { amountDue: true, amountPaid: true },
        where: OPEN_INSTALLMENT,
      }),
      prisma.installment.findMany({
        where: overdueInstallment(),
        select: { contractId: true, amountDue: true, amountPaid: true },
      }),
      prisma.payment.aggregate({ _sum: { amount: true }, where: { verified: false, rejectedAt: null, ...NEW_MONEY } }),
      lateFeeDebts(),
    ]);

    res.json({
      data: {
        contracts_count: contractsCount,
        total_outstanding: remainingOf(owed._sum),
        total_overdue_amount: sumRemaining(overdue),
        overdue_contracts_count: new Set(overdue.map((i) => i.contractId).filter(Boolean)).size,
        pending_approval_amount: Number(pending._sum.amount ?? 0),
        late_fee_outstanding: sumOf([...lateFees.values()], (d) => d.outstanding),
      },
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/finance/contracts?status=active,defaulted&q=
// Live contracts unless `status` says otherwise; `q` is part of the number or the name.
financeRouter.get("/contracts", requirePermission("finance", "view"), async (req, res) => {
  try {
    const q = typeof req.query["q"] === "string" ? req.query["q"].trim() : "";
    const where: Prisma.ContractWhereInput = {
      status: { in: statusesFrom(req.query["status"]) },
      ...(q && { OR: [{ contractNumber: { contains: q } }, { customer: { name: { contains: q } } }] }),
    };
    const [contracts, lateFees] = await Promise.all([
      prisma.contract.findMany({
        where,
        include: {
          customer: customerSelect,
          installments: {
            select: { id: true, status: true, dueDate: true, amountDue: true, amountPaid: true },
            orderBy: { installmentNumber: "asc" },
          },
          contractSales: {
            select: {
              sale: {
                select: {
                  motorcycle: { select: { ...BIKE_FIELDS, id: true } },
                },
              },
            },
            orderBy: { createdAt: "asc" },
          },
        },
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      }),
      lateFeeDebts(),
    ]);
    const today = todayInBangkok();

    const enrichedContracts = contracts.map((contract) => {
      const overdue = contract.installments.filter((inst) => isOverdueInstallment(inst, today));
      // The oldest one still open, also when it is overdue
      const nextDue = contract.installments.find(isOpen);
      const motorcycles = contract.contractSales.flatMap((cs) => (cs.sale?.motorcycle ? [cs.sale.motorcycle] : []));

      return {
        id: contract.id,
        contract_number: contract.contractNumber,
        customer: contract.customer,
        status: contract.status,
        total_amount: Number(contract.totalAmount),
        total_principal: Number(contract.totalPrincipal),
        total_interest: Number(contract.totalInterest),
        total_paid: sumOf(contract.installments, (i) => i.amountPaid),
        total_outstanding: LIVE_CONTRACT_STATUSES.includes(contract.status) ? sumRemaining(contract.installments) : 0,
        installment_count: contract.numInstallments,
        installment_rate: contract.installments[0] ? Number(contract.installments[0].amountDue) : 0,
        overdue_count: overdue.length,
        total_overdue_amount: sumRemaining(overdue),
        late_fee_outstanding: lateFees.get(contract.id)?.outstanding ?? 0,
        next_due_date: nextDue?.dueDate ?? null,
        next_due_amount: nextDue ? remainingOf(nextDue) : 0,
        next_due_id: nextDue?.id ?? null,
        motorcycle: motorcycles[0] ?? null,
        motorcycles,
      };
    });

    res.json({ data: enrichedContracts });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/finance/daily-summary?date=YYYY-MM-DD
financeRouter.get("/daily-summary", requirePermission("finance", "view"), async (req, res) => {
  try {
    const range = bangkokDayRange(dayFrom(req.query["date"]));
    const [dueInstallments, money, payments] = await Promise.all([
      prisma.installment.findMany({
        where: { ...LIVE_INSTALLMENT, dueDate: { gte: range.start, lt: range.end } },
        include: {
          contract: { include: { customer: { select: { name: true } } } },
          sale: { select: { customer: { select: { name: true } } } },
        },
      }),
      collectedIn(range),
      prisma.payment.findMany({
        where: { paymentDate: { gte: range.start, lt: range.end }, rejectedAt: null, ...NEW_MONEY },
        include: {
          contract: { include: { customer: { select: { name: true } } } },
          installment: { include: { contract: { include: { customer: { select: { name: true } } } } } },
          sale: { include: { customer: { select: { name: true } } } },
          ...BILL_AND_DEPOSIT,
        },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      }),
    ]);

    const totalExpected = sumOf(dueInstallments, (i) => i.amountDue);
    res.json({
      data: {
        date: range.start.toISOString().slice(0, 10),
        // Installments due that day
        total_expected: totalExpected,
        // A late fee doesn't pay for any of the installments expected that day
        remaining_outstanding: Math.max(0, sumOf([totalExpected, money.lateFees, -money.collected], (n) => n)),
        // Approved money dated that day, whatever it was for
        total_collected: money.collected,
        late_fees_collected: money.lateFees,
        cash_collected: money.cash,
        transfer_collected: money.transfer,
        pending_approval_amount: money.pending,
        expected_items: dueInstallments.map((i) => ({
          installment_id: i.id,
          installment_number: i.installmentNumber,
          contract_number: i.contract?.contractNumber ?? "-",
          customer_name: i.contract?.customer.name ?? i.sale?.customer.name ?? "-",
          amount_due: Number(i.amountDue),
          amount_paid: Number(i.amountPaid),
          status: i.status,
        })),
        received_payments: payments.map((p) => ({
          payment_id: p.id,
          contract_number: documentOf(p) ?? "-",
          customer_name: payerNameOf(p) ?? "-",
          amount: Number(p.amount),
          channel: p.paymentChannel,
          purpose: effectivePurpose(p, p.sale),
          verified: p.verified,
          is_late_fee: p.isLateFee,
        })),
      },
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/finance/monthly-summary?month=YYYY-MM
financeRouter.get("/monthly-summary", requirePermission("finance", "view"), async (req, res) => {
  try {
    const firstDay = monthFrom(req.query["month"]);
    const range = bangkokMonthRange(firstDay.getUTCFullYear(), firstDay.getUTCMonth() + 1);
    const today = todayInBangkok();
    const [installments, money] = await Promise.all([
      prisma.installment.findMany({
        where: { ...LIVE_INSTALLMENT, dueDate: { gte: range.start, lt: range.end } },
        select: { status: true, dueDate: true, amountDue: true, amountPaid: true },
      }),
      collectedIn(range),
    ]);

    res.json({
      data: {
        month: range.start.toISOString().slice(0, 7),
        // Installments due in the month, and what has been paid on those, whenever it came in
        total_expected: sumOf(installments, (i) => i.amountDue),
        total_paid: sumOf(installments, (i) => i.amountPaid),
        total_outstanding: sumRemaining(installments),
        overdue_installments_count: installments.filter((i) => isOverdueInstallment(i, today)).length,
        // Approved money dated in the month, whatever it was for: same as the dashboard
        collected_month: money.collected,
        late_fees_collected_month: money.lateFees,
        pending_approval_amount: money.pending,
      },
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/finance/upcoming-due?days=7
// Installments due today or within the next N days (plus anything already past
// due and unpaid), with customer/contract context for the collections screen.
financeRouter.get("/upcoming-due", requirePermission("finance", "view"), async (req, res) => {
  const days = Math.min(Math.max(parseInt(req.query["days"] as string) || 7, 1), 60);

  try {
    const today = todayInBangkok();
    const dayAfterHorizon = new Date(today);
    dayAfterHorizon.setUTCDate(today.getUTCDate() + days + 1);

    const [installments, lateFees] = await Promise.all([
      prisma.installment.findMany({
        where: { ...OPEN_INSTALLMENT, dueDate: { lt: dayAfterHorizon } },
        include: {
          contract: { select: { id: true, contractNumber: true, customer: customerSelect } },
          sale: { select: { id: true, customer: customerSelect } },
        },
        orderBy: [{ dueDate: "asc" }, { id: "asc" }],
      }),
      lateFeeDebts(),
    ]);

    // Late fees already shown on a listed installment, by contract
    const shown = new Map<string, number>();
    const items = installments.map((inst) => {
      const bucket =
        inst.dueDate < today ? "overdue" : inst.dueDate.getTime() === today.getTime() ? "today" : "upcoming";
      const lateFee = (inst.contractId && lateFees.get(inst.contractId)?.byInstallment.get(inst.id)) || 0;
      if (inst.contractId) shown.set(inst.contractId, (shown.get(inst.contractId) ?? 0) + lateFee);
      return {
        installment_id: inst.id,
        installment_number: inst.installmentNumber,
        due_date: inst.dueDate,
        remaining: remainingOf(inst),
        late_fee: lateFee,
        status: inst.status,
        bucket,
        contract_id: inst.contract?.id ?? null,
        contract_number: inst.contract?.contractNumber ?? null,
        customer: inst.contract?.customer ?? inst.sale?.customer ?? null,
      };
    });

    // Fees left on installments that are paid themselves: nothing above would show them
    const hiddenFees = [...lateFees]
      .map(([id, debt]) => ({ id, lateFee: sumOf([debt.outstanding, -(shown.get(id) ?? 0)], (n) => n) }))
      .filter((f) => f.lateFee > 0);
    const feeContracts = await prisma.contract.findMany({
      where: { id: { in: hiddenFees.map((f) => f.id) } },
      select: { id: true, contractNumber: true, customer: customerSelect },
      orderBy: { contractNumber: "asc" },
    });
    const lateFeeOnly = feeContracts.map((c) => ({
      contract_id: c.id,
      contract_number: c.contractNumber,
      customer: c.customer,
      late_fee: hiddenFees.find((f) => f.id === c.id)!.lateFee,
    }));

    const group = (rows: typeof items) => ({ count: rows.length, amount: sumOf(rows, (i) => i.remaining) });
    const overdue = group(items.filter((i) => i.bucket === "overdue"));
    const dueToday = group(items.filter((i) => i.bucket === "today"));
    const upcoming = group(items.filter((i) => i.bucket === "upcoming"));
    // Carried balance: partially paid AND already due (today or past) — needs follow-up.
    // Advance payment: partially paid but the due date is still ahead — normal.
    const partlyPaid = items.filter((i) => i.status === "partially_paid");
    const partial = group(partlyPaid.filter((i) => i.bucket !== "upcoming"));
    const advance = group(partlyPaid.filter((i) => i.bucket === "upcoming"));

    res.json({
      data: {
        days,
        items,
        late_fee_only: lateFeeOnly,
        summary: {
          overdue_count: overdue.count,
          overdue_amount: overdue.amount,
          today_count: dueToday.count,
          today_amount: dueToday.amount,
          upcoming_count: upcoming.count,
          upcoming_amount: upcoming.amount,
          partial_count: partial.count,
          partial_amount: partial.amount,
          advance_count: advance.count,
          advance_amount: advance.amount,
        },
      },
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// ─── Reminders ────────────────────────────────────────────────────────────────

// POST /api/v1/finance/reminders/bulk
// Body: { installment_ids: string[], channel?: "line" | "sms" | "email" }
// Creates an auditable NotificationBatch first, then processes it.
financeRouter.post("/reminders/bulk", requirePermission("finance", "send_reminder"), async (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const installmentIds = body["installment_ids"];
    if (!Array.isArray(installmentIds) || installmentIds.length === 0) {
      throw httpError(400, "กรุณาเลือกงวดที่ต้องการแจ้งเตือน");
    }
    if (installmentIds.length > 200) throw httpError(400, "ส่งแจ้งเตือนได้ครั้งละไม่เกิน 200 งวด");

    const batch = await createNotificationBatch({
      installmentIds: installmentIds.map(String),
      channel: channelFrom(body["channel"]),
      source: "manual",
      createdByUserId: req.user?.sub,
    });
    const processed = await processNotificationBatch(batch.id);
    res.json({
      data: {
        batch_id: processed.id,
        sent: processed.sentCount,
        failed: processed.failedCount,
        status: processed.status,
        items: processed.items,
      },
    });
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// GET /api/v1/finance/notification-batches?page=
financeRouter.get("/notification-batches", requirePermission("finance", "view"), async (req, res) => {
  try {
    const { page, limit } = parsePaging(req.query, 10);
    res.json(await listNotificationBatches(page, limit));
  } catch (err: unknown) {
    sendError(res, err);
  }
});

// POST /api/v1/finance/reminders/:installmentId
financeRouter.post("/reminders/:installmentId", requirePermission("finance", "send_reminder"), async (req, res) => {
  try {
    const channel = channelFrom((req.body as Record<string, unknown> | undefined)?.["channel"]);
    res.json(await sendInstallmentReminder(req.params["installmentId"] as string, channel));
  } catch (err: unknown) {
    sendError(res, err);
  }
});
