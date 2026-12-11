import { prisma } from "../../lib/prisma.js";
import type { CreateContractInput, UpdateContractInput, ListContractsQuery } from "./contracts.schemas.js";
import { Prisma } from "@prisma/client";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];
type Db = typeof prisma | Tx;

/**
 * Generate a contract number in the format CTR-YYYYMM-NNN.
 * NNN auto-increments per month based on existing contracts.
 */
async function generateContractNumber(db: Db = prisma): Promise<string> {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const prefix = `CTR-${year}${month}-`;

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

/**
 * Compute total interest using the declining balance EMI formula to get exact totals
 * that match the per-installment schedule generation.
 */
function computeEmiTotals(
  principal: number,
  annualRate: number,
  numInstallments: number
): { totalInterest: number; totalAmount: number } {
  const round2 = (n: number) => Math.round(n * 100) / 100;
  if (annualRate === 0) {
    return { totalInterest: 0, totalAmount: principal };
  }
  const r = annualRate / 12 / 100;
  const factor = Math.pow(1 + r, numInstallments);
  const emi = round2((principal * r * factor) / (factor - 1));
  // Accumulate the interest portion of each installment, mirroring
  // generateInstallmentSchedule so header totals always match the schedule
  let totalInterest = 0;
  let remaining = principal;
  for (let i = 1; i <= numInstallments; i++) {
    const interest = round2(remaining * r);
    const principalPart = i === numInstallments ? round2(remaining) : round2(emi - interest);
    totalInterest = round2(totalInterest + interest);
    remaining = round2(remaining - principalPart);
  }
  return { totalInterest, totalAmount: round2(principal + totalInterest) };
}

export async function createContract(input: CreateContractInput, userId: string) {
  // Resolve linked sales upfront (needed for auto-sum and party auto-creation)
  const saleIds = Array.from(new Set(input.sale_ids ?? []));
  const linkedSales =
    saleIds.length > 0
      ? await prisma.sale.findMany({
          where: { id: { in: saleIds } },
          include: {
            customer: true,
            invoiceCustomer: true,
            contractSales: { include: { contract: { select: { status: true, contractNumber: true } } } },
          },
        })
      : [];

  if (linkedSales.length !== saleIds.length) {
    throw Object.assign(new Error("Some of the selected sales were not found"), { statusCode: 404 });
  }

  // Contracts exist only for in-house installment sales (เช่าซื้อกับร้าน).
  // Finance-company sales are paid in full by the institution — no contract, no schedule.
  const nonInstallmentSale = linkedSales.find((s) => s.paymentMethod !== "installment");
  if (nonInstallmentSale) {
    throw Object.assign(
      new Error(
        "สัญญาเช่าซื้อสร้างได้เฉพาะรายการขายแบบผ่อนกับร้านเท่านั้น (การขายเงินสด/ผ่านไฟแนนซ์ไม่ต้องทำสัญญา)"
      ),
      { statusCode: 400 }
    );
  }

  for (const sale of linkedSales) {
    if (sale.status !== "active") {
      throw Object.assign(
        new Error(`Sale ${sale.id} is ${sale.status}; only active sales can be put on a contract`),
        { statusCode: 409 }
      );
    }
    // One live contract per sale — a second one would bill the customer twice
    const live = sale.contractSales.find((cs) => cs.contract.status !== "cancelled");
    if (live) {
      throw Object.assign(
        new Error(`This sale already has contract ${live.contract.contractNumber}`),
        { statusCode: 409 }
      );
    }
    if (sale.customerId !== input.customer_id && sale.buyerCustomerId !== input.customer_id) {
      throw Object.assign(
        new Error("The contract customer must be the buyer on the selected sales"),
        { statusCode: 400 }
      );
    }
  }

  // Auto-sum totalPrincipal from linked sales' financeAmount when not explicitly provided
  const resolvedPrincipal =
    input.total_principal ??
    Math.round(linkedSales.reduce((sum, s) => sum + Number(s.financeAmount), 0) * 100) / 100;

  if (resolvedPrincipal <= 0) {
    throw Object.assign(
      new Error("total_principal must be positive (computed from linked sales financeAmount)"),
      { statusCode: 400 }
    );
  }

  const { totalInterest, totalAmount } = computeEmiTotals(
    resolvedPrincipal,
    input.interest_rate,
    input.num_installments
  );

  // Installment sales use the 2-party workflow: CSY + customer
  const installmentSale = linkedSales.find(
    (s) => s.paymentMethod === "installment"
  );

  // Everything below is one transaction: a failure part-way must not leave a
  // contract with half a schedule. Retry a few times if two contracts were
  // numbered at the same moment (unique contract_number).
  for (let attempt = 1; ; attempt++) {
    try {
      return await prisma.$transaction(
        (tx) => writeContract(tx, input, userId, { linkedSales, installmentSale, resolvedPrincipal, totalInterest, totalAmount }),
        { maxWait: 10000, timeout: 60000 }
      );
    } catch (err) {
      const isNumberClash =
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002" &&
        String(err.meta?.["target"] ?? "").includes("contract_number");
      if (!isNumberClash || attempt >= 3) throw err;
    }
  }
}

async function writeContract(
  tx: Tx,
  input: CreateContractInput,
  userId: string,
  ctx: {
    linkedSales: Array<{
      id: string;
      customerId: string;
      invoiceCustomerId: string | null;
      customer: { name: string };
      invoiceCustomer: { name: string; type: string } | null;
    }>;
    installmentSale?: {
      id: string;
      customerId: string;
      invoiceCustomerId: string | null;
      customer: { name: string };
      invoiceCustomer: { name: string; type: string } | null;
    };
    resolvedPrincipal: number;
    totalInterest: number;
    totalAmount: number;
  }
) {
  const { linkedSales, installmentSale, resolvedPrincipal, totalInterest, totalAmount } = ctx;
  const contractNumber = await generateContractNumber(tx);

  const contract = await tx.contract.create({
    data: {
      contractNumber,
      customerId: input.customer_id,
      totalPrincipal: resolvedPrincipal,
      totalInterest,
      totalAmount,
      numInstallments: input.num_installments,
      interestRate: input.interest_rate,
      startDate: new Date(input.start_date),
      status: "active",
      notes: input.notes ?? null,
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
    installments = await generateInstallmentSchedule(tx, contract.id, {
      principal: resolvedPrincipal,
      annualRate: input.interest_rate,
      numInstallments: input.num_installments,
      startDate: new Date(input.start_date),
      saleId: installmentSale?.id,
    });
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

  return { data: { ...result, installments } };
}

/**
 * Due date for installment `n` (1-based): the same day of the month as the
 * start date, n months later — clamped to the last day of shorter months, so a
 * contract starting on Jan 31 is due Feb 28/29, Mar 31, Apr 30, ...
 * Dates are date-only (@db.Date), so work in UTC to avoid timezone shifts.
 */
export function dueDateFor(startDate: Date, n: number): Date {
  const y = startDate.getUTCFullYear();
  const m = startDate.getUTCMonth() + n;
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(startDate.getUTCDate(), lastDay)));
}

/**
 * Generate installment schedule using Declining Balance (Reducing Balance) method.
 *
 * EMI = P × r × (1+r)^n / ((1+r)^n - 1)
 * where r = annualRate / 12 / 100, n = numInstallments, P = principal
 *
 * Per period:
 *   interest_portion   = remaining_balance × r
 *   principal_portion  = EMI - interest_portion
 *   remaining_balance -= principal_portion
 *
 * Special case: 0% interest → equal principal split.
 */
async function generateInstallmentSchedule(
  db: Db,
  contractId: string,
  options: {
    principal: number;
    annualRate: number;
    numInstallments: number;
    startDate: Date;
    saleId?: string;
  }
) {
  const { principal, annualRate, numInstallments, startDate } = options;

  const round2 = (n: number) => Math.round(n * 100) / 100;

  let emiAmount: number;
  let schedule: Array<{ principal: number; interest: number; balance: number }>;

  if (annualRate === 0) {
    // Zero-interest: equal principal per period
    const basePrincipal = round2(principal / numInstallments);
    schedule = [];
    let remaining = principal;
    for (let i = 1; i <= numInstallments; i++) {
      const p = i === numInstallments ? round2(remaining) : basePrincipal;
      remaining = round2(remaining - p);
      schedule.push({ principal: p, interest: 0, balance: remaining });
    }
    emiAmount = basePrincipal;
  } else {
    const r = annualRate / 12 / 100;
    const factor = Math.pow(1 + r, numInstallments);
    emiAmount = round2((principal * r * factor) / (factor - 1));

    schedule = [];
    let remaining = principal;
    for (let i = 1; i <= numInstallments; i++) {
      const interest = round2(remaining * r);
      let principalPart = round2(emiAmount - interest);
      // Last installment: clear any rounding remainder
      if (i === numInstallments) {
        principalPart = round2(remaining);
      }
      remaining = round2(remaining - principalPart);
      const emi = i === numInstallments ? round2(principalPart + interest) : emiAmount;
      schedule.push({ principal: principalPart, interest, balance: remaining });
      emiAmount = emi; // store for last
    }
  }

  const installments = [];
  for (let i = 0; i < numInstallments; i++) {
    const dueDate = dueDateFor(startDate, i + 1);

    const item = schedule[i]!;
    const amountDue = round2(item.principal + item.interest);

    const installment = await db.installment.create({
      data: {
        contractId,
        saleId: options.saleId || null,
        installmentNumber: i + 1,
        dueDate,
        amountDue,
        principalPortion: item.principal as unknown as Prisma.Decimal,
        interestPortion: item.interest as unknown as Prisma.Decimal,
        remainingBalance: item.balance as unknown as Prisma.Decimal,
        status: "pending",
      },
    });

    installments.push(installment);
  }

  return installments;
}

export async function listContracts(query: ListContractsQuery) {
  const { customer_id, sale_id, status, q, page, limit } = query;
  const skip = (page - 1) * limit;

  const where: Record<string, unknown> = {};

  if (customer_id) {
    where.customerId = customer_id;
  }
  if (sale_id) {
    where.contractSales = { some: { saleId: sale_id } };
  }
  if (status) {
    where.status = status;
  }
  if (q) {
    where.contractNumber = { contains: q };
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
      orderBy: { createdAt: "desc" },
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
    throw Object.assign(new Error("Contract not found"), { statusCode: 404 });
  }

  return { data: contract };
}

export async function updateContract(id: string, input: UpdateContractInput) {
  const contract = await prisma.contract.findUnique({ where: { id } });

  if (!contract) {
    throw Object.assign(new Error("Contract not found"), { statusCode: 404 });
  }

  if (
    input.status !== undefined &&
    input.status !== contract.status &&
    contract.status === "cancelled"
  ) {
    throw Object.assign(
      new Error("A cancelled contract cannot be reopened. Create a new contract instead."),
      { statusCode: 409 }
    );
  }

  const updated = await prisma.$transaction(async (tx) => {
    const result = await tx.contract.update({
      where: { id },
      data: {
        ...(input.status !== undefined && { status: input.status }),
        ...(input.notes !== undefined && { notes: input.notes }),
      },
      include: {
        customer: true,
        createdBy: { select: { id: true, name: true } },
      },
    });

    // Keep linked installment sales in step with the contract:
    // ปิดสัญญา (completed) means the sale is fully paid too.
    // Cancelled is not propagated — the sale may be re-contracted.
    if (input.status !== undefined && input.status !== contract.status) {
      const saleStatusByContractStatus: Partial<Record<string, "active" | "completed" | "defaulted">> = {
        active: "active",
        completed: "completed",
        defaulted: "defaulted",
      };
      const saleStatus = saleStatusByContractStatus[input.status];
      if (saleStatus) {
        await tx.sale.updateMany({
          where: {
            contractSales: { some: { contractId: id } },
            paymentMethod: "installment",
          },
          data: { status: saleStatus },
        });
      }
    }

    return result;
  });

  return { data: updated };
}

export async function generateContractInstallments(id: string) {
  const contract = await prisma.contract.findUnique({
    where: { id },
    include: {
      _count: { select: { installments: true } },
      contractSales: { include: { sale: { select: { id: true, paymentMethod: true } } } },
    },
  });

  if (!contract) {
    throw Object.assign(new Error("Contract not found"), { statusCode: 404 });
  }

  if (contract._count.installments > 0) {
    throw Object.assign(
      new Error("Installments already exist for this contract. Delete them before regenerating."),
      { statusCode: 409 }
    );
  }

  // Keep the sale link, like createContract does, so LINE slips and reminders
  // that look installments up through the sale still find them
  const installmentSaleId = contract.contractSales.find(
    (cs) => cs.sale.paymentMethod === "installment"
  )?.sale.id;

  const installments = await prisma.$transaction(
    (tx) =>
      generateInstallmentSchedule(tx, contract.id, {
        principal: Number(contract.totalPrincipal),
        annualRate: Number(contract.interestRate),
        numInstallments: contract.numInstallments,
        startDate: contract.startDate,
        saleId: installmentSaleId,
      }),
    { maxWait: 10000, timeout: 60000 }
  );

  return { data: installments };
}
