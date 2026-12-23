import { prisma } from "../../lib/prisma.js";
import type { CreatePaymentInput, VerifyPaymentInput, ListPaymentsQuery } from "./payments.schemas.js";
import { createTaxInvoice } from "./invoices.service.js";
import { sendPaymentConfirmation } from "../notifications/notifications.service.js";
import {
  assessContract,
  completeContractIfSettled,
  reopenContract,
} from "../late-fees/late-fees.service.js";

export async function listPayments(query: ListPaymentsQuery) {
  const { installment_id, contract_id, contract_number, sale_id, payment_channel, verified, date, page, limit } = query;
  const skip = (page - 1) * limit;

  const where: Record<string, unknown> = {};

  if (installment_id) {
    where.installmentId = installment_id;
  }
  if (contract_id) {
    where.contractId = contract_id;
  }
  if (contract_number) {
    // MySQL collations are already case-insensitive; Prisma rejects `mode` on MySQL
    where.contract = { contractNumber: { contains: contract_number } };
  }
  if (sale_id) {
    where.OR = [
      { contract: { contractSales: { some: { saleId: sale_id } } } },
      { installment: { saleId: sale_id } },
      { saleId: sale_id },
    ];
  }
  if (payment_channel) {
    where.paymentChannel = payment_channel;
  }
  if (verified !== undefined) {
    where.verified = verified;
    // "Pending" means not yet approved AND not rejected
    if (verified === false) where.rejectedAt = null;
  }
  if (date) {
    const startOfDay = new Date(`${date}T00:00:00`);
    const endOfDay = new Date(`${date}T23:59:59.999`);
    where.paymentDate = { gte: startOfDay, lte: endOfDay };
  }

  const [data, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      skip,
      take: limit,
      include: {
        installment: {
          include: {
            sale: {
              include: { customer: true },
            },
          },
        },
        contract: {
          select: { id: true, contractNumber: true, customer: { select: { id: true, name: true } } },
        },
        verifiedBy: { select: { id: true, name: true } },
        taxInvoices: true,
      },
      orderBy: [
        { paymentDate: "desc" },
        { createdAt: "desc" },
      ],
    }),
    prisma.payment.count({ where }),
  ]);

  return { data, total, page };
}

export async function recordPayment(input: CreatePaymentInput) {
  if (input.payment_channel === "bank_transfer" && !input.slip_image) {
    throw Object.assign(
      new Error("Slip image is required for bank_transfer payments"),
      { statusCode: 400 }
    );
  }

  const paymentDate = new Date(input.payment_date);

  // 1. Direct Sale Payment (Down payments/cash sales)
  if (input.sale_id && !input.contract_id && !input.installment_id) {
    const sale = await prisma.sale.findUnique({
      where: { id: input.sale_id },
    });
    if (!sale) {
      throw Object.assign(new Error("Sale not found"), { statusCode: 404 });
    }
    if (sale.status === "cancelled") {
      throw Object.assign(new Error("Cannot record a payment on a cancelled sale"), { statusCode: 409 });
    }

    const payment = await prisma.payment.create({
      data: {
        saleId: input.sale_id,
        amount: input.amount,
        paymentDate,
        paymentChannel: input.payment_channel ?? "cash",
        slipImageUrl: input.slip_image,
        notes: input.notes,
        verified: false,
      },
    });
    return { data: payment };
  }

  // 2. Installment/Contract Payment (with sequential allocation)
  let contractId = input.contract_id;
  let targetInstallmentId = input.installment_id;

  if (targetInstallmentId && !contractId) {
    const inst = await prisma.installment.findUnique({
      where: { id: targetInstallmentId },
    });
    if (!inst) {
      throw Object.assign(new Error("Installment not found"), { statusCode: 404 });
    }
    contractId = inst.contractId ?? undefined;
  }
  const lateFeeAmount = Math.round((input.late_fee_amount ?? 0) * 100) / 100;
  if (lateFeeAmount > 0 && !contractId) {
    throw Object.assign(new Error("Late fees can only be paid on a contract"), { statusCode: 400 });
  }

  if (!contractId && !targetInstallmentId) {
    throw Object.assign(
      new Error("Either installment_id, contract_id, or sale_id is required"),
      { statusCode: 400 }
    );
  }

  if (contractId) {
    const contract = await prisma.contract.findUnique({
      where: { id: contractId },
      select: { status: true },
    });
    if (!contract) {
      throw Object.assign(new Error("Contract not found"), { statusCode: 404 });
    }
    if (contract.status !== "active") {
      throw Object.assign(
        new Error(`Cannot record a payment on a ${contract.status} contract`),
        { statusCode: 409 }
      );
    }
  }

  const result = await prisma.$transaction(async (tx) => {
    if (contractId) {
      // Wait for a schedule edit (or another payment) on this contract to finish,
      // so the amounts read below are the ones that count
      await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${contractId} FOR UPDATE`;
      const openInstallments = await tx.installment.findMany({
        where: {
          contractId,
          status: { in: ["pending", "overdue", "partially_paid"] },
        },
        orderBy: { dueDate: "asc" },
      });

      if (openInstallments.length === 0 && input.amount > 0) {
        throw Object.assign(
          new Error("No open installments found for this contract"),
          { statusCode: 422 }
        );
      }

      // Money math must stay on satang precision — raw float accumulation
      // leaves the last installment a hair short of "paid"
      const round2 = (n: number) => Math.round(n * 100) / 100;

      let remainingAmount = round2(input.amount);
      const paymentsCreated = [];
      // amountPaid after this payment, per installment — the excess step below
      // must build on these, not on the values read before the loop
      const paidAfter = new Map<string, number>();

      for (const inst of openInstallments) {
        if (remainingAmount <= 0) break;

        const due = Number(inst.amountDue);
        const paid = Number(inst.amountPaid);
        const outstanding = round2(due - paid);

        if (outstanding <= 0) continue;

        const applyAmount = Math.min(remainingAmount, outstanding);
        remainingAmount = round2(remainingAmount - applyAmount);

        const payment = await tx.payment.create({
          data: {
            installmentId: inst.id,
            contractId,
            amount: applyAmount,
            paymentDate,
            paymentChannel: input.payment_channel ?? "cash",
            slipImageUrl: input.slip_image,
            notes: input.notes,
            verified: false,
          },
        });

        const totalPaid = round2(paid + applyAmount);
        paidAfter.set(inst.id, totalPaid);
        const newStatus =
          totalPaid >= due
            ? "paid"
            : totalPaid > 0
              ? "partially_paid"
              : "pending";

        await tx.installment.update({
          where: { id: inst.id },
          data: {
            amountPaid: totalPaid,
            status: newStatus,
            ...(newStatus === "paid" && { paidAt: new Date() }),
          },
        });

        paymentsCreated.push(payment);
      }

      // If there is excess payment amount, apply it to the last installment
      if (remainingAmount > 0) {
        const lastInst = openInstallments[openInstallments.length - 1];
        if (lastInst) {
          const payment = await tx.payment.create({
            data: {
              installmentId: lastInst.id,
              contractId,
              amount: remainingAmount,
              paymentDate,
              paymentChannel: input.payment_channel ?? "cash",
              slipImageUrl: input.slip_image,
              notes: input.notes ? `${input.notes} (Excess payment)` : "Excess payment",
              verified: false,
            },
          });

          const totalPaid = round2(
            (paidAfter.get(lastInst.id) ?? Number(lastInst.amountPaid)) + remainingAmount
          );
          await tx.installment.update({
            where: { id: lastInst.id },
            data: {
              amountPaid: totalPaid,
              status: "paid",
              paidAt: new Date(),
            },
          });

          paymentsCreated.push(payment);
        }
      }

      if (lateFeeAmount > 0) {
        const { lines, outstanding } = await assessContract(tx, contractId, paymentDate);
        if (lateFeeAmount > outstanding) {
          throw Object.assign(
            new Error(`ค่าปรับที่ค้าง ณ วันที่ชำระมี ${outstanding.toFixed(2)} บาท รับเกินจากนี้ไม่ได้`),
            { statusCode: 400 }
          );
        }
        let left = lateFeeAmount;
        for (const line of lines) {
          if (left <= 0) break;
          const applied = Math.min(left, line.outstanding);
          if (applied <= 0) continue;
          left = round2(left - applied);
          paymentsCreated.push(
            await tx.payment.create({
              data: {
                installmentId: line.installment_id,
                contractId,
                amount: applied,
                paymentDate,
                paymentChannel: input.payment_channel ?? "cash",
                slipImageUrl: input.slip_image,
                notes: input.notes,
                verified: false,
                isLateFee: true,
              },
            })
          );
        }
      }

      // ปิดสัญญาอัตโนมัติเมื่อไม่มีงวดค้างชำระและค่าปรับเหลือ (ผ่อนครบ = ปิดสัญญา + ปิดรายการขาย)
      await completeContractIfSettled(tx, contractId);

      return paymentsCreated[0];
    } else {
      // Direct installment payment without contract link
      const inst = await tx.installment.findUnique({
        where: { id: targetInstallmentId! },
      });
      if (!inst) {
        throw Object.assign(new Error("Installment not found"), { statusCode: 404 });
      }

      const payment = await tx.payment.create({
        data: {
          installmentId: targetInstallmentId,
          amount: input.amount,
          paymentDate,
          paymentChannel: input.payment_channel ?? "cash",
          slipImageUrl: input.slip_image,
          notes: input.notes,
          verified: false,
        },
      });

      const totalPaid = Math.round((Number(inst.amountPaid) + input.amount) * 100) / 100;
      const newStatus =
        totalPaid >= Number(inst.amountDue)
          ? "paid"
          : totalPaid > 0
            ? "partially_paid"
            : "pending";

      await tx.installment.update({
        where: { id: targetInstallmentId! },
        data: {
          amountPaid: totalPaid,
          status: newStatus,
          ...(newStatus === "paid" && { paidAt: new Date() }),
        },
      });

      // Sale-linked installment without a contract: complete the sale when no open installments remain
      if (inst.saleId) {
        const openLeft = await tx.installment.count({
          where: {
            saleId: inst.saleId,
            status: { in: ["pending", "overdue", "partially_paid"] },
          },
        });
        if (openLeft === 0) {
          await tx.sale.update({
            where: { id: inst.saleId },
            data: { status: "completed" },
          });
        }
      }

      return payment;
    }
  }, {
    // Lump-sum payoff (โปะปิดสัญญา) allocates across every open installment —
    // dozens of sequential writes to a remote DB exceed the 5s default
    maxWait: 10000,
    timeout: 60000,
  });

  return { data: result };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function installmentStatusFor(paid: number, due: number) {
  return paid >= due ? "paid" : paid > 0 ? "partially_paid" : "pending";
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/**
 * Take a rejected payment's amount back off its installment, and reopen the
 * contract / sale that the payment had closed.
 */
async function reverseInstallmentPayment(tx: Tx, installmentId: string, amount: number) {
  const inst = await tx.installment.findUnique({ where: { id: installmentId } });
  if (!inst) return;

  const newPaid = Math.max(0, round2(Number(inst.amountPaid) - amount));
  const status = installmentStatusFor(newPaid, Number(inst.amountDue));
  await tx.installment.update({
    where: { id: installmentId },
    data: { amountPaid: newPaid, status, ...(status !== "paid" && { paidAt: null }) },
  });

  if (status === "paid") return;

  if (inst.contractId) {
    await reopenContract(tx, inst.contractId);
  } else if (inst.saleId) {
    await tx.sale.updateMany({
      where: { id: inst.saleId, status: "completed" },
      data: { status: "active" },
    });
  }
}

export async function verifyPayment(id: string, input: VerifyPaymentInput, userId: string) {
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: {
      installment: {
        include: {
          sale: true,
          contract: {
            include: {
              contractSales: {
                include: {
                  sale: true,
                },
              },
            },
          },
        },
      },
      contract: {
        include: {
          contractSales: {
            include: {
              sale: true,
            },
          },
        },
      },
      sale: true,
    },
  });

  if (!payment) {
    throw Object.assign(new Error("Payment not found"), { statusCode: 404 });
  }
  if (payment.rejectedAt) {
    throw Object.assign(new Error("This payment has already been rejected"), { statusCode: 409 });
  }

  // ── Reject ────────────────────────────────────────────────────────────────
  if (!input.verified) {
    if (payment.verified) {
      throw Object.assign(
        new Error("This payment is already approved and its tax invoice issued; it cannot be rejected"),
        { statusCode: 409 }
      );
    }

    const result = await prisma.$transaction(async (tx) => {
      // Claim the payment so a double click cannot reverse the amount twice
      const claimed = await tx.payment.updateMany({
        where: { id, verified: false, rejectedAt: null },
        data: {
          rejectedAt: new Date(),
          ...(input.notes && {
            notes: payment.notes ? `${payment.notes}\n[Rejected] ${input.notes}` : `[Rejected] ${input.notes}`,
          }),
        },
      });
      if (claimed.count !== 1) {
        throw Object.assign(new Error("This payment was already approved or rejected"), { statusCode: 409 });
      }

      const amount = Number(payment.amount);
      if (payment.isLateFee) {
        // The installment never counted this money; only a contract it closed changes
        if (payment.contractId) await reopenContract(tx, payment.contractId);
      } else if (payment.installmentId && amount > 0) {
        await reverseInstallmentPayment(tx, payment.installmentId, amount);
      }

      return tx.payment.findUniqueOrThrow({ where: { id } });
    });

    return { data: result };
  }

  // ── Approve ───────────────────────────────────────────────────────────────
  if (payment.verified) {
    // Already approved: don't issue a second tax invoice or receipt
    return { data: payment };
  }

  // Slips that arrive through LINE are saved with amount 0 — staff enter the
  // real amount when they approve, and only then is it applied to the installment
  const needsAmount = Number(payment.amount) === 0;
  if (needsAmount && !input.amount) {
    throw Object.assign(
      new Error("Enter the slip amount before approving this payment"),
      { statusCode: 400 }
    );
  }
  if (needsAmount && !payment.installmentId) {
    throw Object.assign(
      new Error("This payment is not linked to an installment"),
      { statusCode: 422 }
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    let finalAmount = Number(payment.amount);

    if (needsAmount) {
      finalAmount = round2(input.amount!);
      const inst = await tx.installment.findUniqueOrThrow({ where: { id: payment.installmentId! } });
      const outstanding = round2(Number(inst.amountDue) - Number(inst.amountPaid));
      if (finalAmount > outstanding) {
        throw Object.assign(
          new Error(
            `The amount is more than this installment's outstanding balance (${outstanding.toFixed(2)}). Record the extra as a new payment instead.`
          ),
          { statusCode: 400 }
        );
      }
    }

    const claimed = await tx.payment.updateMany({
      where: { id, verified: false, rejectedAt: null },
      data: {
        verified: true,
        verifiedByUserId: userId,
        ...(needsAmount && { amount: finalAmount }),
      },
    });
    if (claimed.count !== 1) {
      throw Object.assign(new Error("This payment was already approved or rejected"), { statusCode: 409 });
    }

    if (needsAmount) {
      const inst = await tx.installment.findUniqueOrThrow({ where: { id: payment.installmentId! } });
      const newPaid = round2(Number(inst.amountPaid) + finalAmount);
      const status = installmentStatusFor(newPaid, Number(inst.amountDue));
      await tx.installment.update({
        where: { id: inst.id },
        data: { amountPaid: newPaid, status, ...(status === "paid" && { paidAt: new Date() }) },
      });
      if (inst.contractId) {
        await completeContractIfSettled(tx, inst.contractId);
      }
    }

    const updated = await tx.payment.findUniqueOrThrow({ where: { id } });

    // A late fee is a penalty, not part of the price: no tax invoice for it
    if (payment.isLateFee) return updated;

    // Determine invoice type
    let invoiceType: "motorcycle" | "commission" | "installment" | "addon" | "down_payment" = "installment";
    let sale = payment.sale || payment.installment?.sale;
    if (!sale) {
      const contract = payment.contract || payment.installment?.contract;
      if (contract && contract.contractSales && contract.contractSales.length > 0) {
        sale = contract.contractSales[0].sale;
      }
    }

    if (payment.addonId) {
      invoiceType = "addon";
    } else if (payment.saleId) {
      if (sale?.paymentMethod === "finance_company") {
        if (sale.commissionAmount && Number(payment.amount) === Number(sale.commissionAmount)) {
          invoiceType = "commission";
        } else if (sale.downPayment && Number(payment.amount) === Number(sale.downPayment)) {
          invoiceType = "down_payment";
        } else {
          invoiceType = "motorcycle";
        }
      } else if (sale?.paymentMethod === "installment") {
        invoiceType = "down_payment";
      } else if (sale?.paymentMethod === "cash") {
        invoiceType = "motorcycle";
      }
    }

    // Resolve correct customer ID for the tax invoice
    let customerId = payment.contract?.customerId || payment.installment?.sale?.customerId || payment.sale?.customerId;
    if (!customerId && sale) {
      customerId = sale.buyerCustomerId || sale.customerId;
    }
    
    if (sale) {
      if (sale.paymentMethod === "finance_company") {
        if (invoiceType === "down_payment" || invoiceType === "addon") {
          // Down payment and addons are paid by the actual buyer customer
          customerId = sale.buyerCustomerId || sale.customerId;
        } else {
          // Motorcycle payout and commission are paid by the finance company
          customerId = sale.invoiceCustomerId || sale.customerId;
        }
      } else {
        // Cash and installment: invoices are paid by the buyer customer
        customerId = sale.buyerCustomerId || sale.customerId;
      }
    }

    if (!customerId) {
      throw new Error("Could not resolve customer for tax invoice");
    }

    await createTaxInvoice(tx, {
      saleId: sale?.id ?? null,
      paymentId: payment.id,
      customerId,
      type: invoiceType,
      totalAmount: finalAmount,
    });

    return updated;
  });

  // The confirmation is worded as a tax invoice, so it doesn't fit a late fee
  if (payment.isLateFee) return { data: result };

  try {
    await sendPaymentConfirmation(id);
  } catch (err) {
    console.error("[verifyPayment] Notification trigger failed:", err);
  }

  return { data: result };
}

export async function getPaymentDetail(id: string) {
  const payment = await prisma.payment.findUnique({
    where: { id },
    include: {
      installment: {
        include: { sale: { include: { customer: true } } },
      },
      contract: {
        select: {
          id: true,
          contractNumber: true,
          customer: { select: { id: true, name: true } },
        },
      },
      verifiedBy: { select: { id: true, name: true } },
    },
  });

  if (!payment) {
    throw Object.assign(new Error("Payment not found"), { statusCode: 404 });
  }

  return { data: payment };
}

/**
 * Auto-create a payment record from a LINE image message.
 * Finds the customer by lineId, then associates with their oldest pending installment.
 */
export async function createLinePayment(options: {
  lineUserId: string;
  lineMessageId: string;
  slipImageUrl?: string;
}) {
  const { lineUserId, lineMessageId, slipImageUrl } = options;

  const customer = await prisma.customer.findFirst({
    where: { lineId: lineUserId },
  });

  if (!customer) {
    return null;
  }

  // LINE may redeliver the same event — don't create a second payment for it
  const existing = await prisma.payment.findFirst({ where: { lineMessageId } });
  if (existing) {
    return null;
  }

  // Find the oldest open installment for this customer. Installments now hang off
  // contracts (sale_id is null there), so look through both links, and skip
  // contracts / sales that are no longer active.
  const installment = await prisma.installment.findFirst({
    where: {
      status: { in: ["pending", "overdue", "partially_paid"] },
      OR: [
        { contract: { customerId: customer.id, status: "active" } },
        { contractId: null, sale: { customerId: customer.id, status: "active" } },
      ],
    },
    orderBy: { dueDate: "asc" },
  });

  if (!installment) {
    return null;
  }

  const payment = await prisma.payment.create({
    data: {
      installmentId: installment.id,
      contractId: installment.contractId,
      amount: 0,
      paymentDate: new Date(),
      paymentChannel: "line",
      slipImageUrl: slipImageUrl ?? null,
      lineMessageId,
      verified: false,
      notes: "Auto-created from LINE message. Amount pending staff verification.",
    },
  });

  return { data: payment, customer, installment };
}
