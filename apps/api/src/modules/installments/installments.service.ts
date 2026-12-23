import type { Prisma } from "@prisma/client";
import { todayInBangkok } from "../../lib/dates.js";
import { httpError, parsePaging } from "../../lib/http-error.js";
import { prisma } from "../../lib/prisma.js";
import { LIVE_CONTRACT_STATUSES, OPEN_INSTALLMENT_STATUSES } from "../../lib/sale-receivables.js";
import type { ListInstallmentsQuery } from "./installments.schemas.js";

// Installments of a cancelled or closed contract are nobody's debt
const collectable: Prisma.InstallmentWhereInput = {
  status: { in: OPEN_INSTALLMENT_STATUSES },
  OR: [
    { contract: { status: { in: LIVE_CONTRACT_STATUSES } } },
    { contractId: null, OR: [{ saleId: null }, { sale: { status: { in: ["active", "defaulted"] } } }] },
  ],
};

const contractSummary = {
  select: {
    id: true,
    contractNumber: true,
    status: true,
    customer: { select: { id: true, name: true, phone: true } },
    contractSales: {
      select: {
        sale: { select: { motorcycle: { select: { brand: true, model: true, color: true, chassisNumber: true } } } },
      },
    },
  },
} as const;

export async function listInstallments(query: ListInstallmentsQuery) {
  const { page, limit, skip } = parsePaging(query, 10);

  const where: Prisma.InstallmentWhereInput = {
    ...(query.sale_id && { saleId: query.sale_id }),
    ...(query.contract_id && { contractId: query.contract_id }),
    ...(query.overdue
      ? { ...collectable, dueDate: { lt: todayInBangkok() } }
      : query.open
        ? collectable
        : query.status && { status: query.status }),
  };

  const [data, total] = await Promise.all([
    prisma.installment.findMany({
      where,
      skip,
      take: limit,
      include: { sale: { include: { customer: true } }, contract: contractSummary },
      orderBy: [{ dueDate: "asc" }, { installmentNumber: "asc" }, { id: "asc" }],
    }),
    prisma.installment.count({ where }),
  ]);

  return { data, total, page };
}

export async function getInstallmentDetail(id: string) {
  const installment = await prisma.installment.findUnique({
    where: { id },
    include: {
      payments: { orderBy: [{ paymentDate: "asc" }, { id: "asc" }] },
      contract: contractSummary,
      sale: {
        include: {
          customer: true,
          motorcycle: true,
        },
      },
    },
  });

  if (!installment) {
    throw httpError(404, "ไม่พบงวดชำระ");
  }

  return { data: installment };
}
