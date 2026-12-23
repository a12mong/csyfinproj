import { prisma } from "../../lib/prisma.js";
import { sendInstallmentReminder } from "../notifications/notifications.service.js";
import type { NotificationChannel } from "@prisma/client";
import { httpError } from "../../lib/http-error.js";
import { remainingOf } from "./money.js";

/**
 * Create a notification batch from a list of installment ids.
 * Snapshots customer/contract/amount per item so the batch remains a
 * self-contained audit record even if the underlying data changes later.
 */
export async function createNotificationBatch(input: {
  installmentIds: string[];
  channel?: NotificationChannel;
  source?: string;
  createdByUserId?: string;
}) {
  const installments = await prisma.installment.findMany({
    where: { id: { in: input.installmentIds } },
    include: {
      contract: { select: { contractNumber: true, customer: { select: { id: true, name: true } } } },
      sale: { select: { customer: { select: { id: true, name: true } } } },
    },
  });

  if (installments.length === 0) {
    throw httpError(400, "ไม่พบงวดที่เลือก กรุณาโหลดหน้าใหม่");
  }

  const batch = await prisma.notificationBatch.create({
    data: {
      source: input.source ?? "manual",
      channel: input.channel ?? null,
      status: "pending",
      totalCount: installments.length,
      createdByUserId: input.createdByUserId ?? null,
      items: {
        create: installments.map((inst) => {
          const customer = inst.contract?.customer ?? inst.sale?.customer ?? null;
          return {
            installmentId: inst.id,
            customerId: customer?.id ?? null,
            customerName: customer?.name ?? null,
            contractNumber: inst.contract?.contractNumber ?? null,
            amount: remainingOf(inst),
            status: "pending" as const,
          };
        }),
      },
    },
    include: { items: true },
  });

  return batch;
}

/**
 * Process all pending items in a batch sequentially. Designed so a future
 * scheduler can pick up pending batches and call this as well.
 */
export async function processNotificationBatch(batchId: string) {
  const batch = await prisma.notificationBatch.findUnique({
    where: { id: batchId },
    include: { items: { where: { status: "pending" } } },
  });
  if (!batch) {
    throw httpError(404, "ไม่พบชุดการแจ้งเตือน");
  }

  await prisma.notificationBatch.update({
    where: { id: batchId },
    data: { status: "processing", startedAt: new Date() },
  });

  let sent = 0;
  let failed = 0;

  for (const item of batch.items) {
    try {
      const result = await sendInstallmentReminder(
        item.installmentId,
        batch.channel ?? undefined
      );
      await prisma.notificationBatchItem.update({
        where: { id: item.id },
        data: {
          status: result.success ? "sent" : "failed",
          channel: result.channels[0] ?? result.attemptedChannels[0] ?? null,
          error: result.error,
          sentAt: result.success ? new Date() : null,
        },
      });
      if (result.success) sent++;
      else failed++;
    } catch (err: unknown) {
      // Refused reminders (paid, cancelled) say why; anything else is not for the user
      const e = err as { statusCode?: number; message?: string };
      if (!e.statusCode) console.error("[Reminders] Unhandled error:", err);
      const reason = (e.statusCode && e.message) || "เกิดข้อผิดพลาดในระบบ";
      await prisma.notificationBatchItem.update({
        where: { id: item.id },
        data: { status: "failed", error: reason.slice(0, 500) },
      });
      failed++;
    }
  }

  const updated = await prisma.notificationBatch.update({
    where: { id: batchId },
    data: {
      status: failed > 0 && sent === 0 ? "failed" : "completed",
      sentCount: { increment: sent },
      failedCount: { increment: failed },
      completedAt: new Date(),
    },
    include: {
      items: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      createdBy: { select: { id: true, name: true } },
    },
  });

  return updated;
}

export async function listNotificationBatches(page = 1, limit = 10) {
  const skip = (page - 1) * limit;
  const [data, total] = await Promise.all([
    prisma.notificationBatch.findMany({
      skip,
      take: limit,
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
      include: {
        createdBy: { select: { id: true, name: true } },
        items: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] },
      },
    }),
    prisma.notificationBatch.count(),
  ]);
  return { data, total, page };
}
