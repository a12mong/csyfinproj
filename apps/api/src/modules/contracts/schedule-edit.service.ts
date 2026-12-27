import type { Contract, Installment, Payment } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";
import { lockContract, retryOnDeadlock } from "../../lib/locks.js";
import type { EditScheduleInput, PreviewScheduleEditInput } from "./contracts.schemas.js";
import {
  buildSchedule,
  checkScheduleEdit,
  editLimits,
  formatBaht,
  type RoundingStep,
  type ScheduleTerms,
} from "./installment-schedule.js";
import { todayInBangkok } from "../../lib/dates.js";

/** The stored contract terms in the shape the schedule functions take. */
export function termsOf(
  contract: Pick<
    Contract,
    | "interestMethod"
    | "interestRate"
    | "totalPrincipal"
    | "numInstallments"
    | "installmentRounding"
    | "startDate"
  >
): ScheduleTerms & { startDate: Date } {
  return {
    method: contract.interestMethod,
    principal: Number(contract.totalPrincipal),
    rate: Number(contract.interestRate),
    numInstallments: contract.numInstallments,
    roundTo: contract.installmentRounding as RoundingStep,
    startDate: contract.startDate,
  };
}

type Lockable = Pick<Contract, "status"> & {
  installments: Array<
    Pick<Installment, "dueDate" | "amountPaid" | "status"> & {
      payments: Array<Pick<Payment, "rejectedAt">>;
    }
  >;
  payments: Array<Pick<Payment, "rejectedAt">>;
};

/**
 * A schedule may only be edited before the first installment has started: no
 * payment recorded (a slip still waiting for review counts, a rejected one does
 * not) and the first due date not reached yet.
 * @returns the reason it is locked, or null while it can be edited
 */
export function scheduleLockReason(contract: Lockable, today: Date = todayInBangkok()): string | null {
  if (contract.status !== "active") return "แก้ได้เฉพาะสัญญาที่กำลังผ่อนอยู่";
  if (contract.installments.length === 0) return "สัญญานี้ยังไม่มีตารางค่างวด";

  const live = (p: { rejectedAt: Date | null }) => p.rejectedAt === null;
  const paid =
    contract.payments.some(live) ||
    contract.installments.some(
      (i) => Number(i.amountPaid) > 0 || i.status === "paid" || i.status === "partially_paid" || i.payments.some(live)
    );
  if (paid) return "มีการรับชำระค่างวดแล้ว";

  const firstDue = Math.min(...contract.installments.map((i) => i.dueDate.getTime()));
  if (firstDue <= today.getTime()) return "ถึงกำหนดชำระงวดแรกแล้ว";
  return null;
}

const lockInclude = {
  installments: {
    orderBy: { installmentNumber: "asc" as const },
    include: { payments: { select: { rejectedAt: true } } },
  },
  payments: { select: { rejectedAt: true } },
};

const notFound = () => httpError(404, "ไม่พบสัญญา");

/** What an edit would produce, what is wrong with it, and the range it must stay in. */
export async function previewScheduleEdit(id: string, input: PreviewScheduleEditInput) {
  const contract = await prisma.contract.findUnique({ where: { id }, include: lockInclude });
  if (!contract) throw notFound();

  const terms = termsOf(contract);
  const today = todayInBangkok();
  const limits = editLimits(terms, input.num_installments, today);
  const edit = {
    numInstallments: input.num_installments,
    firstDueDate: new Date(input.first_due_date),
    monthlyAmount: input.monthly_amount ?? limits.standardMonthlyAmount,
  };
  const problems = checkScheduleEdit(terms, edit, today);

  let schedule = null;
  if (problems.length === 0) {
    try {
      schedule = buildSchedule({ ...terms, ...edit });
    } catch (err) {
      problems.push((err as Error).message);
    }
  }
  return { data: { lockReason: scheduleLockReason(contract, today), problems, limits, schedule } };
}

export async function editSchedule(
  id: string,
  input: EditScheduleInput,
  user: { id: string; name: string | null }
) {
  const today = todayInBangkok();

  const save = () => prisma.$transaction(
    async (tx) => {
      // Hold the contract row so a payment can't be recorded, and nobody else can
      // edit, between the checks and the writes (recordPayment takes the same lock)
      await lockContract(tx, id);
      const contract = await tx.contract.findUniqueOrThrow({ where: { id }, include: lockInclude });

      // Someone saved after this form was opened: their change must not vanish
      if (
        input.expected_updated_at !== undefined &&
        new Date(input.expected_updated_at).getTime() !== contract.updatedAt.getTime()
      ) {
        throw httpError(409, "ตารางนี้ถูกแก้ไขโดยผู้อื่นแล้ว กรุณาเปิดใหม่");
      }

      const locked = scheduleLockReason(contract, today);
      if (locked) {
        throw Object.assign(new Error(`แก้ตารางค่างวดไม่ได้: ${locked}`), { statusCode: 409 });
      }

      const terms = termsOf(contract);
      const edit = {
        numInstallments: input.num_installments,
        firstDueDate: new Date(input.first_due_date),
        monthlyAmount: input.monthly_amount,
      };
      const problems = checkScheduleEdit(terms, edit, today);
      if (problems.length > 0) {
        throw Object.assign(new Error(problems.join("\n")), { statusCode: 422 });
      }
      const schedule = buildSchedule({ ...terms, ...edit });

      const old = contract.installments;
      const isSame =
        old.length === schedule.rows.length &&
        old.every((inst, i) => {
          const row = schedule.rows[i]!;
          return Number(inst.amountDue) === row.amountDue && inst.dueDate.getTime() === row.dueDate.getTime();
        });
      if (isSame) {
        throw Object.assign(new Error("ตารางใหม่เหมือนตารางเดิม ไม่มีอะไรให้บันทึก"), { statusCode: 422 });
      }

      // Keep the existing rows (reminders already sent point at them), then add or
      // drop at the end
      for (const [i, row] of schedule.rows.entries()) {
        const existing = old[i];
        if (existing) {
          await tx.installment.update({ where: { id: existing.id }, data: row });
        } else {
          await tx.installment.create({
            data: { contractId: id, saleId: old[0]!.saleId, ...row, status: "pending" },
          });
        }
      }
      const surplus = old.slice(schedule.rows.length).map((i) => i.id);
      if (surplus.length > 0) {
        await tx.installment.deleteMany({ where: { id: { in: surplus } } });
      }

      await tx.contract.update({
        where: { id },
        data: {
          // The version expected_updated_at is checked against, also when only dates moved
          updatedAt: new Date(),
          numInstallments: input.num_installments,
          totalInterest: schedule.totalInterest,
          totalAmount: schedule.totalAmount,
        },
      });

      const day = (d: Date) => d.toISOString().slice(0, 10);
      const before = {
        num_installments: old.length,
        first_due_date: day(old[0]!.dueDate),
        monthly_amount: Number(old[0]!.amountDue),
        total_amount: Number(contract.totalAmount),
      };
      const after = {
        num_installments: schedule.rows.length,
        first_due_date: day(schedule.rows[0]!.dueDate),
        monthly_amount: schedule.monthlyAmount,
        total_amount: schedule.totalAmount,
      };
      // Same transaction: no schedule changes without a record of the old one
      await tx.auditLog.create({
        data: {
          userId: user.id,
          userName: user.name,
          action: "edit_schedule",
          entity: "contracts",
          entityId: id,
          summary:
            `แก้ตารางค่างวด ${contract.contractNumber}: ` +
            `${before.num_installments} งวด งวดละ ${formatBaht(before.monthly_amount)} เป็น ` +
            `${after.num_installments} งวด งวดละ ${formatBaht(after.monthly_amount)} บาท`,
          changes: { before, after, reason: input.reason },
          statusCode: 200,
        },
      });

      return tx.contract.findUniqueOrThrow({
        where: { id },
        include: { installments: { orderBy: { installmentNumber: "asc" } } },
      });
    },
    { maxWait: 10000, timeout: 60000 }
  );

  return { data: await retryOnDeadlock(save) };
}
