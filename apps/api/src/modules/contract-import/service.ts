import { createHash, randomUUID } from "crypto";
import { Prisma } from "@prisma/client";
import { formatThaiDate } from "../../lib/dates.js";
import { prisma } from "../../lib/prisma.js";
import { SHEETS } from "./columns.js";
import { parseWorkbook } from "./parse.js";
import {
  planWorkbook,
  splitInterest,
  SYSTEM_CONTRACT_PREFIX,
  type ContractPlan,
  type Issue,
  type MissingInfo,
  type PlannedPayment,
  type PlanResult,
} from "./plan.js";
import { formatIso, formatSatang, nameKey } from "./values.js";
import { MAX_RATE, ROUNDING_STEPS, todayInBangkok } from "../contracts/installment-schedule.js";
import type { CompleteContractInput } from "./schemas.js";

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Satang → the baht value Prisma stores */
const baht = (satang: number) => new Prisma.Decimal(satang).div(100);
const satang = (d: Prisma.Decimal | number) => Math.round(Number(d) * 100);
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
const httpError = (statusCode: number, message: string) => Object.assign(new Error(message), { statusCode });

// ─── Placeholders for what very old cards don't say ───────────────────────────

/** Same mark the rest of the system uses for "no phone" */
const NO_PHONE = "-";
const NO_ID_PREFIX = "OLD-";

/**
 * id_card_number is required and unique, so a customer without one gets a
 * marker instead. It can't be mistaken for a real number (it has letters) and
 * is easy to search for.
 */
function placeholderIdCard(): string {
  return NO_ID_PREFIX + randomUUID().replace(/-/g, "").slice(0, 13 - NO_ID_PREFIX.length).toUpperCase();
}
const isPlaceholderIdCard = (id: string) => id.startsWith(NO_ID_PREFIX);
const hasPhone = (phone: string) => /\d/.test(phone);

/** Contracts brought in from paper keep the shop's own account number. */
const IMPORTED_CONTRACT: Prisma.ContractWhereInput = {
  NOT: { contractNumber: { startsWith: SYSTEM_CONTRACT_PREFIX } },
};

// ─── Preview ──────────────────────────────────────────────────────────────────

export type RowStatus = "ready" | "error" | "already_imported";

export interface PreviewRow {
  row: number;
  account_no: string;
  customer_name: string;
  status: RowStatus;
  issues: Issue[];
  missing: MissingInfo[];
  summary: null | {
    contract_date: string;
    motorcycle: { brand: string; model: string; color: string; chassis_number: string; engine_number: string } | null;
    hp_price: number;
    down_payment: number;
    num_installments: number;
    installment_amount: number;
    first_due_date: string;
    last_due_date: string;
    paid_installments: number;
    paid_amount: number;
    remaining: number;
    overdue_installments: number;
    existing_customer: boolean;
  };
}

interface CheckedRow {
  preview: PreviewRow;
  plan: ContractPlan | null;
}

export async function previewImport(buffer: Buffer) {
  const { rows, fileIssues, fileHash } = await checkFile(buffer);
  return { data: { file_hash: fileHash, ...totals(rows), file_issues: fileIssues, contracts: rows.map((r) => r.preview) } };
}

function totals(rows: CheckedRow[]) {
  const by = (s: RowStatus) => rows.filter((r) => r.preview.status === s);
  const ready = by("ready");
  return {
    ready_count: ready.length,
    error_count: by("error").length,
    already_imported_count: by("already_imported").length,
    ready_remaining: sum(ready.map((r) => r.preview.summary!.remaining)),
    ready_paid: sum(ready.map((r) => r.preview.summary!.paid_amount)),
  };
}

async function checkFile(buffer: Buffer) {
  const today = todayInBangkok();
  const file = planWorkbook(await parseWorkbook(buffer), today);
  const rows = await compareWithSystem(file.contracts, today);
  return { rows, fileIssues: file.fileIssues, fileHash: createHash("sha256").update(buffer).digest("hex") };
}

async function compareWithSystem(results: PlanResult[], today: Date): Promise<CheckedRow[]> {
  const plans = results.flatMap((r) => (r.plan ? [r.plan] : []));
  const bikes = plans.flatMap((p) => (p.bike ? [p.bike] : []));
  const [contracts, customers, motorcycles] = await Promise.all([
    prisma.contract.findMany({
      where: { contractNumber: { in: results.map((r) => r.accountNo).filter(Boolean) } },
      select: {
        contractNumber: true, status: true, totalAmount: true, numInstallments: true,
        customer: { select: { name: true } },
        installments: { select: { amountPaid: true } },
      },
    }),
    prisma.customer.findMany({
      where: {
        OR: [
          { idCardNumber: { in: plans.flatMap((p) => p.customer.idCard ?? []) } },
          { phone: { in: plans.flatMap((p) => (p.customer.idCard ? [] : p.customer.phone ?? [])) } },
        ],
      },
      select: { name: true, phone: true, idCardNumber: true },
    }),
    prisma.motorcycle.findMany({
      where: { OR: [{ chassisNumber: { in: bikes.map((b) => b.chassis) } }, { engineNumber: { in: bikes.map((b) => b.engine) } }] },
      select: { chassisNumber: true, engineNumber: true, status: true },
    }),
  ]);
  const contractByNumber = new Map(contracts.map((c) => [c.contractNumber.toLowerCase(), c]));

  return results.map((r) => {
    const issues = [...r.issues];
    const add = (level: Issue["level"], column: string, message: string) =>
      issues.push({ level, sheet: SHEETS.contracts, row: r.row, column, message });
    const { plan } = r;
    const existing = contractByNumber.get(r.accountNo.toLowerCase());

    if (existing) {
      const base = { row: r.row, account_no: r.accountNo, customer_name: r.customerName, missing: [], summary: null };
      if (existing.status === "cancelled") {
        add("error", "เลขที่บัญชี", "มีสัญญาเลขนี้ที่ยกเลิกแล้วในระบบ ถ้าต้องการนำเข้าใหม่ให้เติมท้ายเลข เช่น /2");
        return { plan: null, preview: { ...base, status: "error", issues } };
      }
      if (nameKey(existing.customer.name) !== nameKey(r.customerName)) {
        add("error", "เลขที่บัญชี", `เลขนี้เป็นสัญญาของ ${existing.customer.name} ในระบบอยู่แล้ว`);
        return { plan: null, preview: { ...base, status: "error", issues } };
      }
      // Never touch a contract that is already in: staff may have recorded payments since
      const inSystem = sum(existing.installments.map((i) => satang(i.amountPaid)));
      const inFile = plan ? sum(plan.installments.map((i) => i.paid)) : inSystem;
      const notes: Issue[] =
        inFile !== inSystem
          ? [{ level: "warning", sheet: SHEETS.contracts, row: r.row, message: `ยอดจ่ายแล้วในไฟล์ ${formatSatang(inFile)} ต่างจากในระบบ ${formatSatang(inSystem)} ระบบไม่แก้ให้ ถ้ามีการจ่ายเพิ่มให้บันทึกที่หน้ารับชำระ` }]
          : [];
      return { plan: null, preview: { ...base, status: "already_imported", issues: notes } };
    }

    let existingCustomer = false;
    if (plan) {
      if (plan.customer.idCard) {
        const c = customers.find((x) => x.idCardNumber === plan.customer.idCard);
        if (c && nameKey(c.name) !== nameKey(plan.customer.name)) {
          add("error", "เลขบัตรประชาชน", `เลขบัตรนี้เป็นของ ${c.name} ในระบบ ถ้าเป็นคนเดียวกันให้พิมพ์ชื่อในไฟล์ให้ตรงกับในระบบ`);
        }
        existingCustomer = Boolean(c);
      } else if (plan.customer.phone) {
        const same = customers.filter((x) => x.phone === plan.customer.phone && nameKey(x.name) === nameKey(plan.customer.name));
        if (same.length === 1) {
          existingCustomer = true;
          add("warning", "ชื่อผู้เช่าซื้อ", "ชื่อและเบอร์ตรงกับลูกค้าในระบบ จะใช้ลูกค้ารายเดิม");
        }
      }
      if (plan.bike) {
        const { chassis, engine } = plan.bike;
        const loose = (s: string) => s.replace(/[\s-]/g, "").toUpperCase();
        const byChassis = motorcycles.find((m) => m.chassisNumber.toUpperCase() === chassis);
        const byEngine = motorcycles.find((m) => m.engineNumber?.toUpperCase() === engine);
        if (byChassis?.status === "sold") add("error", "เลขตัวถัง", "รถคันนี้ขายไปแล้วในระบบ");
        else if (byChassis?.engineNumber && loose(byChassis.engineNumber) !== loose(engine)) {
          add("error", "เลขเครื่อง", `รถเลขตัวถังนี้ในระบบมีเลขเครื่อง ${byChassis.engineNumber}`);
        } else if (!byChassis && byEngine) {
          add("error", "เลขตัวถัง", `เลขเครื่องนี้ในระบบเป็นรถเลขตัวถัง ${byEngine.chassisNumber}`);
        } else if (byChassis) add("warning", "เลขตัวถัง", "มีรถคันนี้ในสต็อกแล้ว จะใช้คันเดิมและเปลี่ยนเป็นขายแล้ว");
      }
    }

    const usable = plan && !issues.some((i) => i.level === "error") ? plan : null;
    return {
      plan: usable,
      preview: {
        row: r.row,
        account_no: r.accountNo,
        customer_name: r.customerName,
        status: usable ? "ready" : "error",
        issues,
        missing: usable?.missing ?? [],
        summary: usable && summarize(usable, existingCustomer, today),
      },
    };
  });
}

function summarize(p: ContractPlan, existingCustomer: boolean, today: Date): PreviewRow["summary"] {
  const paid = sum(p.installments.map((i) => i.paid));
  return {
    contract_date: formatIso(p.contractDate),
    motorcycle: p.bike && {
      brand: p.bike.brand,
      model: p.bike.model,
      color: p.bike.color,
      chassis_number: p.bike.chassis,
      engine_number: p.bike.engine,
    },
    hp_price: p.hpPrice / 100,
    down_payment: p.down / 100,
    num_installments: p.installments.length,
    installment_amount: p.installments[0]!.amount / 100,
    first_due_date: formatIso(p.installments[0]!.dueDate),
    last_due_date: formatIso(p.installments[p.installments.length - 1]!.dueDate),
    paid_installments: p.installments.filter((i) => i.paid >= i.amount).length,
    paid_amount: paid / 100,
    remaining: (p.scheduleTotal - paid) / 100,
    overdue_installments: p.installments.filter((i) => i.paid < i.amount && i.dueDate < today).length,
    existing_customer: existingCustomer,
  };
}

// ─── Import ───────────────────────────────────────────────────────────────────

export interface ImportOutcome {
  row: number;
  account_no: string;
  customer_name: string;
  status: "imported" | "failed" | "error" | "already_imported";
  contract_id?: string;
  message?: string;
}

/**
 * Import every contract in the file that passes the checks. Each contract is
 * one transaction (all of it or none of it) and a failure doesn't stop the
 * others, so a corrected file can simply be uploaded again: contracts that are
 * already in are skipped.
 */
export async function commitImport(buffer: Buffer, expectedHash: string, userId: string) {
  const { rows, fileHash } = await checkFile(buffer);
  if (fileHash !== expectedHash) {
    throw httpError(409, "ไฟล์นี้ไม่ใช่ไฟล์เดียวกับที่ตรวจไว้ กรุณาตรวจไฟล์อีกครั้งก่อนนำเข้า");
  }

  const outcomes: ImportOutcome[] = [];
  for (const { preview, plan } of rows) {
    const base = { row: preview.row, account_no: preview.account_no, customer_name: preview.customer_name };
    if (!plan) {
      outcomes.push({ ...base, status: preview.status === "already_imported" ? "already_imported" : "error" });
      continue;
    }
    try {
      const id = await prisma.$transaction((tx) => writeContract(tx, plan, userId), { maxWait: 10000, timeout: 30000 });
      outcomes.push({ ...base, status: "imported", contract_id: id });
    } catch (err) {
      const e = err as { statusCode?: number; message?: string; code?: string };
      if (!e.statusCode && e.code !== "P2002") console.error(`[contract-import] row ${preview.row} failed:`, err);
      outcomes.push({
        ...base,
        status: "failed",
        message: e.statusCode
          ? e.message
          : e.code === "P2002"
            ? "มีข้อมูลซ้ำเข้าระบบมาพร้อมกัน กรุณาตรวจไฟล์อีกครั้ง"
            : "บันทึกไม่สำเร็จ กรุณาลองใหม่",
      });
    }
  }
  const count = (s: ImportOutcome["status"]) => outcomes.filter((o) => o.status === s).length;
  return {
    data: {
      imported_count: count("imported"),
      failed_count: count("failed"),
      error_count: count("error"),
      already_imported_count: count("already_imported"),
      results: outcomes,
    },
  };
}

/**
 * Principal, interest and rate of a contract, as far as the paper gives them.
 * The shop's cards use the flat method: % per month on the financed amount.
 */
function termsOf(scheduleTotal: number, down: number, cashPrice: number | null, monthlyRate: number | null) {
  // Without a cash price nothing tells interest apart, so the whole amount counts as principal
  const principal = cashPrice === null ? scheduleTotal : cashPrice - down;
  return {
    principal,
    interest: scheduleTotal - principal,
    monthlyRate: Math.min(Math.round((monthlyRate ?? 0) * 100) / 100, MAX_RATE.flat_monthly),
  };
}

/** The step the shop rounded this installment to (1,820 → 10), for later schedule edits. */
function roundingOf(amount: number) {
  return [...ROUNDING_STEPS].reverse().find((step) => step > 0 && amount % (step * 100) === 0) ?? 0;
}

async function writeContract(tx: Tx, plan: ContractPlan, userId: string): Promise<string> {
  const customer = await findOrCreateCustomer(tx, plan.customer);
  const terms = termsOf(plan.scheduleTotal, plan.down, plan.cashPrice, plan.monthlyRate);
  const settled = plan.installments.every((i) => i.paid >= i.amount);

  const contract = await tx.contract.create({
    data: {
      contractNumber: plan.accountNo,
      customerId: customer.id,
      totalPrincipal: baht(terms.principal),
      totalInterest: baht(terms.interest),
      totalAmount: baht(plan.scheduleTotal),
      numInstallments: plan.installments.length,
      interestMethod: "flat_monthly",
      interestRate: terms.monthlyRate,
      installmentRounding: roundingOf(plan.installments[0]!.amount),
      startDate: plan.contractDate,
      status: settled ? "completed" : "active",
      notes: [`นำเข้าจากกระดาษเมื่อ ${formatThaiDate(todayInBangkok())}`, ...plan.notes].join("\n"),
      createdByUserId: userId,
      contractParties: { create: partiesFor(customer) },
    },
  });

  let saleId: string | null = null;
  if (plan.bike) {
    saleId = await createSaleFor(tx, {
      contractId: contract.id,
      customerId: customer.id,
      bike: plan.bike,
      saleDate: plan.contractDate,
      totalPrice: terms.principal + plan.down,
      down: plan.down,
      downPayments: plan.downPayments,
      numInstallments: plan.installments.length,
      monthlyRate: terms.monthlyRate,
      settled,
      userId,
    });
  }

  const split = plan.cashPrice === null ? null : splitInterest(plan.installments.map((i) => i.amount), terms.interest);
  // As on the card: what is still owed after each installment, interest included
  let owed = plan.scheduleTotal;
  const rows = plan.installments.map((inst, i) => ({
    id: randomUUID(),
    contractId: contract.id,
    saleId,
    installmentNumber: inst.number,
    dueDate: inst.dueDate,
    amountDue: baht(inst.amount),
    principalPortion: split && baht(split[i]!.principal),
    interestPortion: split && baht(split[i]!.interest),
    remainingBalance: baht((owed -= inst.amount)),
    amountPaid: baht(inst.paid),
    status: (inst.paid >= inst.amount ? "paid" : inst.paid > 0 ? "partially_paid" : "pending") as "paid" | "partially_paid" | "pending",
    paidAt: inst.paid >= inst.amount ? new Date(Math.max(...inst.payments.map((p) => p.date.getTime()))) : null,
  }));
  await tx.installment.createMany({ data: rows });
  await tx.payment.createMany({
    data: plan.installments.flatMap((inst, i) =>
      inst.payments.map((p) => ({ ...paymentRow(p, userId), contractId: contract.id, installmentId: rows[i]!.id }))
    ),
  });
  return contract.id;
}

/**
 * Money the shop already received and receipted on paper: recorded as approved,
 * straight into the table. Going through the approval step would issue new tax
 * invoices for it and message the customer.
 */
function paymentRow(p: PlannedPayment, userId: string) {
  return {
    amount: baht(p.amount),
    paymentDate: p.date,
    paymentChannel: p.channel,
    verified: true,
    verifiedByUserId: userId,
    notes: ["นำเข้าจากกระดาษ", p.notes].filter(Boolean).join(" · "),
  };
}

function partiesFor(customer: { id: string; name: string }) {
  return [
    { role: "seller" as const, partyName: "ร้านค้า (CSY)", partyRefType: "system" },
    { role: "buyer" as const, partyName: customer.name, partyRefId: customer.id, partyRefType: "customer" },
  ];
}

async function findOrCreateCustomer(tx: Tx, c: ContractPlan["customer"]) {
  if (c.idCard) {
    const existing = await tx.customer.findUnique({ where: { idCardNumber: c.idCard } });
    if (existing) {
      if (nameKey(existing.name) !== nameKey(c.name)) throw httpError(409, `เลขบัตรนี้เป็นของ ${existing.name} ในระบบ`);
      return existing;
    }
  } else if (c.phone) {
    const same = (await tx.customer.findMany({ where: { phone: c.phone } })).filter((x) => nameKey(x.name) === nameKey(c.name));
    if (same.length === 1) return same[0]!;
  }
  return tx.customer.create({
    data: { name: c.name, phone: c.phone ?? NO_PHONE, address: c.address, idCardNumber: c.idCard ?? placeholderIdCard() },
  });
}

interface SaleArgs {
  contractId: string;
  customerId: string;
  bike: { brand: string; model: string; color: string; year: number; chassis: string; engine: string };
  saleDate: Date;
  totalPrice: number;
  down: number;
  downPayments: PlannedPayment[];
  numInstallments: number;
  monthlyRate: number;
  settled: boolean;
  userId: string;
}

/** The sale behind an imported contract, dated when it really happened. */
async function createSaleFor(tx: Tx, a: SaleArgs): Promise<string> {
  const existing = await tx.motorcycle.findUnique({ where: { chassisNumber: a.bike.chassis } });
  let motorcycleId: string;
  if (existing) {
    const claimed = await tx.motorcycle.updateMany({
      where: { id: existing.id, status: { in: ["in_stock", "reserved"] } },
      // Received by scanning, its engine number may not have been known yet
      data: { status: "sold", ...(!existing.engineNumber && { engineNumber: a.bike.engine }) },
    });
    if (claimed.count !== 1) throw httpError(409, "รถคันนี้ขายไปแล้วในระบบ");
    motorcycleId = existing.id;
  } else {
    const created = await tx.motorcycle.create({
      data: {
        brand: a.bike.brand,
        model: a.bike.model,
        color: a.bike.color,
        year: a.bike.year,
        chassisNumber: a.bike.chassis,
        engineNumber: a.bike.engine,
        // The paper doesn't say what the shop paid for the bike
        costPrice: 0,
        sellingPrice: baht(a.totalPrice),
        status: "sold",
      },
    });
    motorcycleId = created.id;
  }

  const sale = await tx.sale.create({
    data: {
      customerId: a.customerId,
      invoiceCustomerId: a.customerId,
      buyerCustomerId: a.customerId,
      motorcycleId,
      saleDate: a.saleDate,
      totalPrice: baht(a.totalPrice),
      downPayment: baht(a.down),
      financeAmount: baht(a.totalPrice - a.down),
      numInstallments: a.numInstallments,
      interestRate: a.monthlyRate,
      paymentMethod: "installment",
      status: a.settled ? "completed" : "active",
      soldByUserId: a.userId,
      notes: "นำเข้าจากกระดาษ",
      contractSales: { create: { contractId: a.contractId } },
    },
  });
  await tx.payment.createMany({ data: a.downPayments.map((p) => ({ ...paymentRow(p, a.userId), saleId: sale.id })) });
  const owed = a.down - sum(a.downPayments.map((p) => p.amount));
  if (owed > 0) {
    // Same shape as a new installment sale: waits for approval on the payments page
    await tx.payment.create({
      data: {
        saleId: sale.id, amount: baht(owed), paymentDate: a.saleDate, paymentChannel: "cash", verified: false,
        notes: "เงินดาวน์ส่วนที่ยังค้าง (นำเข้าจากกระดาษ)",
      },
    });
  }
  return sale.id;
}

// ─── Imported contracts that still lack details ───────────────────────────────

export async function listIncompleteContracts() {
  const contracts = await prisma.contract.findMany({
    where: {
      ...IMPORTED_CONTRACT,
      status: { not: "cancelled" },
      OR: [
        { customer: { idCardNumber: { startsWith: NO_ID_PREFIX } } },
        { customer: { phone: NO_PHONE } },
        { contractSales: { none: {} } },
        { installments: { some: { interestPortion: null } } },
      ],
    },
    select: {
      id: true, contractNumber: true, startDate: true, notes: true, totalAmount: true,
      customer: { select: { name: true, phone: true, idCardNumber: true, address: true } },
      contractSales: { select: { sale: { select: { totalPrice: true, downPayment: true } } } },
      installments: { select: { interestPortion: true, amountDue: true, amountPaid: true } },
    },
    orderBy: { contractNumber: "asc" },
  });
  return {
    data: contracts.map((c) => ({
      id: c.id,
      contract_number: c.contractNumber,
      contract_date: formatIso(c.startDate),
      customer_name: c.customer.name,
      notes: c.notes,
      schedule_total: Number(c.totalAmount),
      remaining: sum(c.installments.map((i) => satang(i.amountDue) - satang(i.amountPaid))) / 100,
      down_payment: c.contractSales[0] ? Number(c.contractSales[0].sale.downPayment) : downFromNotes(c.notes),
      missing: missingOf(c),
    })),
  };
}

/** Without a sale the down payment has no field yet; the import wrote it into the notes. */
function downFromNotes(notes: string | null): number | null {
  const m = /เงินดาวน์ตามกระดาษ ([\d,]+(?:\.\d+)?) บาท/.exec(notes ?? "");
  return m ? Number(m[1]!.replace(/,/g, "")) : null;
}

function missingOf(c: {
  customer: { phone: string; idCardNumber: string };
  contractSales: unknown[];
  installments: Array<{ interestPortion: Prisma.Decimal | null }>;
}): MissingInfo[] {
  const missing: MissingInfo[] = [];
  if (isPlaceholderIdCard(c.customer.idCardNumber)) missing.push("id_card");
  if (!hasPhone(c.customer.phone)) missing.push("phone");
  if (c.contractSales.length === 0) missing.push("sale");
  if (c.installments.some((i) => i.interestPortion === null)) missing.push("cash_price");
  return missing;
}

/**
 * Fill in what an imported contract lacks. Only gaps can be filled: installment
 * amounts, due dates and payments stay exactly as they came from the paper.
 */
export async function completeContract(id: string, input: CompleteContractInput, userId: string) {
  try {
    await prisma.$transaction((tx) => fillGaps(tx, id, input, userId), { maxWait: 10000, timeout: 30000 });
  } catch (err) {
    if ((err as { code?: string }).code === "P2002") {
      throw httpError(409, "เลขบัตร เลขตัวถัง หรือเลขเครื่องนี้มีในระบบแล้ว");
    }
    throw err;
  }
  const contract = await prisma.contract.findUniqueOrThrow({
    where: { id },
    select: { customer: true, contractSales: true, installments: { select: { interestPortion: true } } },
  });
  return { data: { id, missing: missingOf(contract) } };
}

async function fillGaps(tx: Tx, id: string, input: CompleteContractInput, userId: string) {
  // Two people completing the same contract must not each create a sale for it
  await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${id} FOR UPDATE`;
  const contract = await tx.contract.findFirst({
    where: { id, ...IMPORTED_CONTRACT },
    include: {
      customer: true,
      contractSales: { include: { sale: true } },
      installments: { orderBy: { installmentNumber: "asc" } },
    },
  });
  if (!contract) throw httpError(404, "ไม่พบสัญญาที่นำเข้าจากกระดาษนี้");
  if (contract.status === "cancelled") throw httpError(409, "สัญญานี้ยกเลิกแล้ว");
  const missing = missingOf(contract);
  let customer = contract.customer;

  if (input.id_card_number) {
    if (!missing.includes("id_card")) throw httpError(409, "ลูกค้ารายนี้มีเลขบัตรประชาชนแล้ว");
    const owner = await tx.customer.findUnique({ where: { idCardNumber: input.id_card_number } });
    if (owner) {
      if (nameKey(owner.name) !== nameKey(customer.name)) {
        throw httpError(409, `เลขบัตรนี้เป็นของ ${owner.name} ในระบบ ไม่ตรงกับชื่อบนสัญญา`);
      }
      customer = await mergeCustomer(tx, customer.id, owner.id);
    } else {
      customer = await tx.customer.update({ where: { id: customer.id }, data: { idCardNumber: input.id_card_number } });
    }
  }
  if (input.phone && !hasPhone(customer.phone)) {
    customer = await tx.customer.update({ where: { id: customer.id }, data: { phone: input.phone } });
  }
  if (input.address && !customer.address) {
    customer = await tx.customer.update({ where: { id: customer.id }, data: { address: input.address } });
  }

  const existingSale = contract.contractSales[0]?.sale;
  const amounts = contract.installments.map((i) => satang(i.amountDue));
  const scheduleTotal = sum(amounts);
  const down = existingSale ? satang(existingSale.downPayment) : input.motorcycle ? Math.round(input.motorcycle.down_payment * 100) : 0;
  let monthlyRate = Number(contract.interestRate);
  let principal = satang(contract.totalPrincipal);

  if (input.cash_price) {
    if (!missing.includes("cash_price")) throw httpError(409, "สัญญานี้มีราคาเงินสดแล้ว");
    if (!existingSale && !input.motorcycle) throw httpError(400, "ต้องเติมข้อมูลรถพร้อมกับราคาเงินสด เพื่อให้ทราบเงินดาวน์");
    const cashPrice = Math.round(input.cash_price * 100);
    if (cashPrice <= down) throw httpError(400, "ราคาเงินสดต้องมากกว่าเงินดาวน์");
    if (cashPrice - down > scheduleTotal) throw httpError(400, "ราคาเงินสดสูงกว่าราคาเช่าซื้อ");
    principal = cashPrice - down;
    const terms = termsOf(scheduleTotal, down, cashPrice, ((scheduleTotal - principal) / principal / amounts.length) * 100);
    monthlyRate = terms.monthlyRate;
    await tx.contract.update({
      where: { id },
      data: { totalPrincipal: baht(terms.principal), totalInterest: baht(terms.interest), interestRate: monthlyRate },
    });
    const split = splitInterest(amounts, terms.interest);
    for (const [i, inst] of contract.installments.entries()) {
      await tx.installment.update({
        where: { id: inst.id },
        data: { principalPortion: baht(split[i]!.principal), interestPortion: baht(split[i]!.interest) },
      });
    }
    if (existingSale) {
      await tx.sale.update({
        where: { id: existingSale.id },
        data: { totalPrice: baht(cashPrice), financeAmount: baht(principal), interestRate: monthlyRate },
      });
    }
  }

  if (input.motorcycle) {
    if (existingSale) throw httpError(409, "สัญญานี้มีใบขายแล้ว");
    const m = input.motorcycle;
    const bike = {
      brand: m.brand, model: m.model, color: m.color, year: m.year,
      chassis: m.chassis_number.replace(/[\s-]/g, "").toUpperCase(),
      engine: m.engine_number.replace(/\s/g, "").toUpperCase(),
    };
    await refuseOtherMotorcycle(tx, bike);
    const saleId = await createSaleFor(tx, {
      contractId: id,
      customerId: customer.id,
      bike,
      saleDate: contract.startDate,
      totalPrice: principal + down,
      down,
      downPayments: down > 0 ? [{ amount: down, date: contract.startDate, channel: "cash", notes: "เงินดาวน์ตามกระดาษ", dateKnown: true }] : [],
      numInstallments: amounts.length,
      monthlyRate,
      settled: contract.status === "completed",
      userId,
    });
    await tx.installment.updateMany({ where: { contractId: id }, data: { saleId } });
  }
}

/**
 * An old contract's motorcycle left the shop long ago. One that is in the system
 * under the typed chassis number is another motorcycle, or a typing mistake;
 * taking it would mark a motorcycle on the shop floor as sold.
 */
async function refuseOtherMotorcycle(tx: Tx, bike: { chassis: string; engine: string }) {
  const existing = await tx.motorcycle.findUnique({ where: { chassisNumber: bike.chassis } });
  if (!existing) return;
  const loose = (s: string) => s.replace(/[\s-]/g, "").toUpperCase();
  if (existing.engineNumber && loose(existing.engineNumber) !== loose(bike.engine)) {
    throw httpError(409, `รถเลขตัวถังนี้ในระบบมีเลขเครื่อง ${existing.engineNumber} ไม่ตรงกับที่กรอก`);
  }
  if (existing.status !== "sold") {
    throw httpError(409, "รถเลขตัวถังนี้ยังอยู่ในสต็อกของร้าน ใช้กับสัญญาเดิมไม่ได้ กรุณาตรวจเลขตัวถังอีกครั้ง");
  }
}

/** The same person was already a customer: move everything over and drop the stand-in record. */
async function mergeCustomer(tx: Tx, fromId: string, toId: string) {
  const to = await tx.customer.findUniqueOrThrow({ where: { id: toId } });
  await tx.contract.updateMany({ where: { customerId: fromId }, data: { customerId: toId } });
  await tx.sale.updateMany({ where: { customerId: fromId }, data: { customerId: toId } });
  await tx.sale.updateMany({ where: { invoiceCustomerId: fromId }, data: { invoiceCustomerId: toId } });
  await tx.sale.updateMany({ where: { buyerCustomerId: fromId }, data: { buyerCustomerId: toId } });
  await tx.taxInvoice.updateMany({ where: { customerId: fromId }, data: { customerId: toId } });
  await tx.notificationLog.updateMany({ where: { customerId: fromId }, data: { customerId: toId } });
  await tx.contractParty.updateMany({ where: { partyRefId: fromId }, data: { partyRefId: toId, partyName: to.name } });
  await tx.customer.delete({ where: { id: fromId } });
  return to;
}
