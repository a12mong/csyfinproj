import type { InvoiceAdjustmentCategory } from "@prisma/client";
import { httpError } from "../../lib/http-error.js";
import type { Tx } from "../../lib/locks.js";
import { prisma } from "../../lib/prisma.js";
import type { CategoryInput } from "./schemas.js";

// What adjustments are reported under, named by the shop. Records keep pointing at
// their category, so one that was used can be renamed or closed but not deleted.

const describe = ({ _count, ...c }: InvoiceAdjustmentCategory & { _count: { adjustments: number } }) => ({
  id: c.id,
  name: c.name,
  is_default: c.isDefault,
  active: c.active,
  used: _count.adjustments,
});
const include = { _count: { select: { adjustments: true } } } as const;

export async function listCategories() {
  const rows = await prisma.invoiceAdjustmentCategory.findMany({
    include,
    orderBy: [{ isDefault: "desc" }, { active: "desc" }, { createdAt: "asc" }, { id: "asc" }],
  });
  return rows.map(describe);
}

const named = <T>(action: Promise<T>): Promise<T> =>
  action.catch((err: { code?: string }) => {
    throw err.code === "P2002" ? httpError(409, "มีหมวดชื่อนี้อยู่แล้ว") : err;
  });

/** All rows are locked, so that two people can't leave the shop with two defaults, or with none. */
const lockAll = (tx: Tx) => tx.$queryRaw`SELECT id FROM invoice_adjustment_categories ORDER BY id FOR UPDATE`;

const fields = ({ name, active, is_default }: CategoryInput) => ({ name, active, isDefault: is_default });
const CLOSED_DEFAULT = "หมวดเริ่มต้นต้องเปิดใช้อยู่ ให้ตั้งหมวดอื่นเป็นหมวดเริ่มต้นก่อน";

export const createCategory = (input: CategoryInput) =>
  named(
    prisma.$transaction(async (tx) => {
      await lockAll(tx);
      if (input.is_default && !input.active) throw httpError(400, CLOSED_DEFAULT);
      if (input.is_default) await tx.invoiceAdjustmentCategory.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      return describe(await tx.invoiceAdjustmentCategory.create({ data: fields(input), include }));
    })
  );

export const updateCategory = (id: string, input: CategoryInput) =>
  named(
    prisma.$transaction(async (tx) => {
      await lockAll(tx);
      const now = await tx.invoiceAdjustmentCategory.findUnique({ where: { id } });
      if (!now) throw httpError(404, "ไม่พบหมวด");
      if ((now.isDefault || input.is_default) && !input.active) throw httpError(409, CLOSED_DEFAULT);
      if (now.isDefault && !input.is_default) throw httpError(409, "ต้องมีหมวดเริ่มต้นหนึ่งหมวด ให้ตั้งหมวดอื่นเป็นหมวดเริ่มต้นแทน");
      if (input.is_default && !now.isDefault) {
        await tx.invoiceAdjustmentCategory.updateMany({ where: { isDefault: true }, data: { isDefault: false } });
      }
      return describe(await tx.invoiceAdjustmentCategory.update({ where: { id }, data: fields(input), include }));
    })
  );

/** Only one that no adjustment was ever booked under */
export const deleteCategory = (id: string) =>
  prisma.$transaction(async (tx) => {
    await lockAll(tx);
    const found = await tx.invoiceAdjustmentCategory.findUnique({ where: { id }, include });
    if (!found) throw httpError(404, "ไม่พบหมวด");
    if (found.isDefault) throw httpError(409, "ลบหมวดเริ่มต้นไม่ได้ ให้ตั้งหมวดอื่นเป็นหมวดเริ่มต้นก่อน");
    if (found._count.adjustments > 0) {
      throw httpError(409, `หมวดนี้มีรายการปรับยอดแล้ว ${found._count.adjustments} รายการ ลบไม่ได้ ให้ปิดใช้แทน`);
    }
    await tx.invoiceAdjustmentCategory.delete({ where: { id } });
    return describe(found);
  });
