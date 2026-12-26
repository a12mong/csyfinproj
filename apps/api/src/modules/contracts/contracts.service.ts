import { Prisma, type ContractStatus, type SaleStatus } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { todayInBangkok } from "../../lib/dates.js";
import { httpError, type Paging } from "../../lib/http-error.js";
import { lockContract, lockSales, retryOnDeadlock, type Tx } from "../../lib/locks.js";
import {
  LIVE_CONTRACT_STATUSES,
  OPEN_INSTALLMENT_STATUSES,
  approvedOnContract,
  ofContract,
} from "../../lib/sale-receivables.js";
import type {
  CreateContractInput,
  UpdateContractInput,
  ListContractsQuery,
  PreviewScheduleInput,
} from "./contracts.schemas.js";
import {
  buildSchedule,
  DEFAULT_ROUNDING,
  formatBaht,
  type Schedule,
} from "./installment-schedule.js";
import { scheduleLockReason, termsOf } from "./schedule-edit.service.js";
import {
  assessContract,
  completeSalesOfContract,
  defaultLateFeeTerms,
  lateFeeColumns,
} from "../late-fees/late-fees.service.js";
import { toTerms } from "../late-fees/late-fees.schemas.js";

type Db = typeof prisma | Tx;

/**
 * Generate a contract number in the format CTR-YYYYMM-NNN.
 * NNN auto-increments per month based on existing contracts.
 */
async function generateContractNumber(db: Db = prisma): Promise<string> {
  const prefix = `CTR-${todayInBangkok().toISOString().slice(0, 7).replace("-", "")}-`;

  const lastContract = await db.contract.findFirst({
    where: { contractNumber: { startsWith: prefix } },
    orderBy: { contractNumber: "desc" },
  });

  let sequence = 1;
  if (lastContract) {
    const parts = lastContract.contractNumber.split("-");
    const lastSeq = parseInt(parts[parts.length - 1] ?? "0", 10);
    sequence = lastSeq + 1;
  }

  return `${prefix}${String(sequence).padStart(3, "0")}`;
}

const STATUS_TEXT: Record<ContractStatus | SaleStatus, string> = {
  active: "กำลังผ่อน",
  completed: "ปิดแล้ว",
  defaulted: "ผิดนัดชำระ",
  cancelled: "ยกเลิก",
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export async function createContract(input: CreateContractInput, userId: string) {
  // Everything is one transaction: a failure part-way must not leave a
  // contract with half a schedule. Retry a few times if two contracts were
  // numbered at the same moment (unique contract_number).
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction((tx) => writeContract(tx, input, userId), {
        maxWait: 10000,
        timeout: 60000,
      });
    } catch (err) {
      const isNumberClash =
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002" &&
        String(err.meta?.["target"] ?? "").includes("contract_number");
      if (!isNumberClash || attempt >= 3) throw err;
    }
  }
}

/** Lock the sales to be put on a contract, and check that each may be. */
async function claimSales(tx: Tx, saleIds: string[], customerId: string) {
  await lockSales(tx, saleIds);
  const sales = await tx.sale.findMany({
    where: { id: { in: saleIds } },
    include: {
      customer: true,
      invoiceCustomer: true,
      contractSales: { include: { contract: { select: { status: true, contractNumber: true } } } },
    },
    orderBy: { id: "asc" },
  });

  for (const sale of sales) {
    // Contracts exist only for in-house installment sales (เช่าซื้อกับร้าน).
    // Finance-company sales are paid in full by the institution — no contract, no schedule.
    if (sale.paymentMethod !== "installment") {
      throw httpError(
        400,
        "สัญญาเช่าซื้อสร้างได้เฉพาะรายการขายแบบผ่อนกับร้านเท่านั้น (การขายเงินสด/ผ่านไฟแนนซ์ไม่ต้องทำสัญญา)"
      );
    }
    // One live contract per sale — a second one would bill the customer twice
    const live = sale.contractSales.find((cs) => cs.contract.status !== "cancelled");
    if (live) throw httpError(409, `รายการขายนี้มีสัญญา ${live.contract.contractNumber} อยู่แล้ว`);
    if (sale.status !== "active") {
      throw httpError(409, `รายการขาย ${sale.id.slice(0, 8)} สถานะ${STATUS_TEXT[sale.status]} ทำสัญญาไม่ได้`);
    }
    if (sale.customerId !== customerId && sale.buyerCustomerId !== customerId) {
      throw httpError(400, "ลูกค้าในสัญญาต้องเป็นผู้ซื้อของรายการขายที่เลือก");
    }
  }
  return sales;
}

async function writeContract(tx: Tx, input: CreateContractInput, userId: string) {
  // Must stay the first statement: two people may confirm the same sale together
  const linkedSales = await claimSales(tx, input.sale_ids, input.customer_id);
  // Installment sales use the 2-party workflow: CSY + customer
  const installmentSale = linkedSales[0];

  const financed = round2(linkedSales.reduce((sum, s) => sum + Number(s.financeAmount), 0));
  const principal = input.total_principal ?? financed;
  if (principal <= 0) throw httpError(400, "ยอดจัดต้องมากกว่า 0");
  const warnings: string[] = [];
  if (linkedSales.length > 0 && Math.abs(principal - financed) > 1) {
    warnings.push(
      `ยอดจัดไม่ตรงกับยอดจัดของรายการขาย (สัญญา ${formatBaht(principal)} รายการขาย ${formatBaht(financed)} บาท)`
    );
  }

  const roundTo = input.installment_rounding ?? DEFAULT_ROUNDING[input.interest_method];
  const startDate = new Date(input.start_date);
  const schedule = buildSchedule({
    method: input.interest_method,
    principal,
    rate: input.interest_rate,
    numInstallments: input.num_installments,
    roundTo,
    startDate,
  });

  const contractNumber = await generateContractNumber(tx);
  const lateFee =
    input.late_fee === undefined ? await defaultLateFeeTerms(tx) : input.late_fee && toTerms(input.late_fee);

  const contract = await tx.contract.create({
    data: {
      contractNumber,
      customerId: input.customer_id,
      totalPrincipal: principal,
      totalInterest: schedule.totalInterest,
      totalAmount: schedule.totalAmount,
      numInstallments: input.num_installments,
      interestMethod: input.interest_method,
      interestRate: input.interest_rate,
      installmentRounding: roundTo,
      ...lateFeeColumns(lateFee, null),
      // Value 0 without a type: staff decided on no late fee, so the shop's
      // default must not be put on this contract later
      ...(input.late_fee === null && { lateFeeValue: 0 }),
      startDate,
      status: "active",
      notes: input.notes?.trim() || null,
      createdByUserId: userId,
    },
  });

  // Link sales to this contract
  for (const sale of linkedSales) {
    await tx.contractSale.create({
      data: { contractId: contract.id, saleId: sale.id },
    });
  }

  // Auto-create ContractParty records based on payment method
  if (installmentSale) {
    // 2-party installment contract: seller (CSY as creditor) + buyer (customer as debtor)
    const parties: Array<{
      contractId: string;
      role: "owner" | "buyer" | "seller";
      partyName: string;
      partyRefId?: string;
      partyRefType?: string;
    }> = [
      // Seller/Creditor: the store (CSY)
      {
        contractId: contract.id,
        role: "seller",
        partyName: "ร้านค้า (CSY)",
        partyRefType: "system",
      },
      // Buyer/Debtor: the customer making the installment contract with CSY
      {
        contractId: contract.id,
        role: "buyer",
        partyName: installmentSale.customer.name,
        partyRefId: installmentSale.customerId,
        partyRefType: "customer",
      },
    ];

    // If the installment sale has a finance-type invoice customer, include them as owner
    if (installmentSale.invoiceCustomer?.type === "finance") {
      parties.push({
        contractId: contract.id,
        role: "owner",
        partyName: installmentSale.invoiceCustomer.name,
        partyRefId: installmentSale.invoiceCustomerId!,
        partyRefType: "customer",
      });
    }

    for (const p of parties) {
      await tx.contractParty.create({ data: p });
    }
  }

  // Generate installment schedule on contract creation
  let installments: object[] = [];
  if (input.generate_installments) {
    installments = await insertSchedule(tx, contract.id, schedule, installmentSale?.id);
  }

  const result = await tx.contract.findUnique({
    where: { id: contract.id },
    include: {
      customer: true,
      createdBy: { select: { id: true, name: true } },
      contractSales: { include: { sale: true } },
      contractParties: true,
    },
  });

  return { data: { ...result, installments }, ...(warnings.length > 0 && { warnings }) };
}

async function insertSchedule(db: Db, contractId: string, schedule: Schedule, saleId?: string) {
  const installments = [];
  for (const row of schedule.rows) {
    installments.push(
      await db.installment.create({
        data: { contractId, saleId: saleId ?? null, ...row, status: "pending" },
      })
    );
  }
  return installments;
}

/** The schedule a new contract would get, without saving anything. */
export function previewSchedule(input: PreviewScheduleInput) {
  return {
    data: buildSchedule({
      method: input.interest_method,
      principal: input.total_principal,
      rate: input.interest_rate,
      numInstallments: input.num_installments,
      roundTo: input.installment_rounding ?? DEFAULT_ROUNDING[input.interest_method],
      startDate: new Date(input.start_date),
    }),
  };
}

/** Customers whose phone contains the digits, however it was typed: 081-555-0001 or 081 555 0001. */
async function customersByPhoneDigits(digits: string): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT id FROM customers WHERE REPLACE(REPLACE(phone, '-', ''), ' ', '') LIKE ${`%${digits}%`}`;
  return rows.map((r) => r.id);
}

export async function listContracts(query: ListContractsQuery, { page, limit, skip }: Paging) {
  const { customer_id, sale_id, status, q } = query;
  const where: Prisma.ContractWhereInput = {};

  if (customer_id) {
    where.customerId = customer_id;
  }
  if (sale_id) {
    where.contractSales = { some: { saleId: sale_id } };
  }
  if (status) {
    where.status = { in: status };
  }
  if (q) {
    where.OR = [
      { contractNumber: { contains: q } },
      { customer: { name: { contains: q } } },
      { customer: { phone: { contains: q } } },
    ];
    const digits = q.replace(/[\s-]/g, "");
    if (/^\d{4,}$/.test(digits)) where.OR.push({ customerId: { in: await customersByPhoneDigits(digits) } });
  }

  const [data, total] = await Promise.all([
    prisma.contract.findMany({
      where,
      skip,
      take: limit,
      include: {
        customer: true,
        createdBy: { select: { id: true, name: true } },
        contractSales: {
          select: {
            sale: {
              select: {
                id: true,
                motorcycle: {
                  select: {
                    id: true,
                    brand: true,
                    model: true,
                    color: true,
                    chassisNumber: true,
                  },
                },
              },
            },
          },
        },
        _count: { select: { installments: true, payments: true } },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    }),
    prisma.contract.count({ where }),
  ]);

  return { data, total, page };
}

export async function getContractDetail(id: string) {
  const contract = await prisma.contract.findUnique({
    where: { id },
    include: {
      customer: true,
      createdBy: { select: { id: true, name: true } },
      contractSales: {
        include: {
          sale: {
            include: { motorcycle: true },
          },
        },
      },
      installments: {
        orderBy: { installmentNumber: "asc" },
        include: {
          payments: {
            include: { taxInvoices: true },
          },
        },
      },
      payments: {
        orderBy: { paymentDate: "desc" },
        include: {
          verifiedBy: { select: { id: true, name: true } },
          taxInvoices: true,
        },
      },
      contractParties: { orderBy: { role: "asc" } },
    },
  });

  if (!contract) {
    throw httpError(404, "ไม่พบสัญญา");
  }

  // Why the schedule can no longer be edited; null while it still can
  return { data: { ...contract, scheduleLockReason: scheduleLockReason(contract) } };
}

/** Payments recorded for the contract that nobody approved or rejected yet. */
const waitingPayments = async (tx: Tx, contractId: string): Promise<Prisma.PaymentWhereInput> => ({
  ...(await ofContract(tx, contractId)),
  verified: false,
  rejectedAt: null,
});

/** Refuse to close a contract by hand while money is still to come in, whoever asks. */
async function assertSettled(tx: Tx, contractId: string) {
  const { contract, outstanding: lateFees } = await assessContract(tx, contractId, todayInBangkok());
  const open = contract.installments.filter((i) => OPEN_INSTALLMENT_STATUSES.includes(i.status));
  const owed = round2(open.reduce((sum, i) => sum + Number(i.amountDue) - Number(i.amountPaid), 0));
  const waiting = await tx.payment.count({ where: await waitingPayments(tx, contractId) });
  if (open.length === 0 && lateFees <= 0 && waiting === 0) return;
  throw httpError(
    409,
    `ยังปิดสัญญาไม่ได้: ค้างค่างวด ${formatBaht(owed)} บาท ค่าปรับ ${formatBaht(lateFees)} บาท รออนุมัติ ${waiting} รายการ`
  );
}

async function changeStatus(tx: Tx, id: string, from: ContractStatus, to: ContractStatus, user: { isAdmin: boolean }) {
  if (from === "cancelled") throw httpError(409, "สัญญาที่ยกเลิกแล้วเปิดใหม่ไม่ได้ กรุณาสร้างสัญญาใหม่");
  if (to === "completed") await assertSettled(tx, id);
  if (to === "defaulted" && from !== "active") {
    throw httpError(409, "ตั้งเป็นผิดนัดชำระได้เฉพาะสัญญาที่กำลังผ่อนอยู่");
  }
  // Cannot be undone, and the money must be given back: same rule as for a sale
  if (to === "cancelled" && !user.isAdmin && (await approvedOnContract(tx, id)) > 0) {
    throw httpError(403, "สัญญานี้รับเงินแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ");
  }

  // Linked installment sales follow the contract. Cancelling the contract makes
  // the sale active again, so it can be put on a new contract. A cancelled sale
  // stays cancelled, its motorcycle is back in stock or sold to someone else.
  const linked: Prisma.SaleWhereInput = {
    contractSales: { some: { contractId: id } },
    paymentMethod: "installment",
  };
  if (to === "active" && (await tx.sale.count({ where: { ...linked, status: "cancelled" } })) > 0) {
    throw httpError(409, "รายการขายของสัญญานี้ถูกยกเลิกแล้ว เปิดสัญญาใหม่ไม่ได้");
  }
  if (to === "completed") return completeSalesOfContract(tx, id);
  await tx.sale.updateMany({ where: { ...linked, status: { not: "cancelled" } }, data: { status: to === "cancelled" ? "active" : to } });
}

export async function updateContract(id: string, input: UpdateContractInput, user: { isAdmin: boolean }) {
  const change = async (tx: Tx) => {
    const contract = await lockContract(tx, id);
    const changesStatus = input.status !== undefined && input.status !== contract.status;
    if (changesStatus) await changeStatus(tx, id, contract.status, input.status!, user);

    const updated = await tx.contract.update({
      where: { id },
      data: {
        ...(changesStatus && { status: input.status }),
        ...(input.notes !== undefined && { notes: input.notes.trim() || null }),
      },
      include: {
        customer: true,
        createdBy: { select: { id: true, name: true } },
      },
    });
    if (!changesStatus || input.status !== "cancelled") return { data: updated };

    // What is left to do by hand: waiting payments to reject, approved money to give back
    return {
      data: updated,
      pending_payments: await tx.payment.count({ where: await waitingPayments(tx, id) }),
      approved_amount: await approvedOnContract(tx, id),
    };
  };
  return retryOnDeadlock(() => prisma.$transaction(change));
}

export async function generateContractInstallments(id: string) {
  const installments = await prisma.$transaction(
    async (tx) => {
      // Two people may press at once: the second waits here, then finds the schedule
      const { status } = await lockContract(tx, id);
      if (!LIVE_CONTRACT_STATUSES.includes(status)) {
        throw httpError(409, "สร้างตารางค่างวดได้เฉพาะสัญญาที่กำลังผ่อน");
      }
      const contract = await tx.contract.findUniqueOrThrow({
        where: { id },
        include: {
          _count: { select: { installments: true } },
          contractSales: { include: { sale: { select: { id: true, paymentMethod: true } } } },
        },
      });
      if (contract._count.installments > 0) throw httpError(409, "สัญญานี้มีตารางค่างวดแล้ว");

      // Keep the sale link, like createContract does, so LINE slips and reminders
      // that look installments up through the sale still find them
      const saleId = contract.contractSales.find((cs) => cs.sale.paymentMethod === "installment")?.sale.id;
      return insertSchedule(tx, id, buildSchedule(termsOf(contract)), saleId);
    },
    { maxWait: 10000, timeout: 60000 }
  );

  return { data: installments };
}
