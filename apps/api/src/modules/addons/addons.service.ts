import type { AddonType, Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { assertCostVat, costUpdate } from "../../lib/cost-vat.js";
import { httpError } from "../../lib/http-error.js";
import type { CreateAddonInput, UpdateAddonInput } from "./addons.schemas.js";

const TYPES: string[] = ["part", "accessory", "service"] satisfies AddonType[];

export async function createAddon(input: CreateAddonInput) {
  const type = input.type ?? "service";
  const addon = await prisma.addon.create({
    data: {
      name: input.name,
      description: input.description,
      price: input.price,
      costPrice: input.cost_price ?? 0,
      costVat: input.cost_vat ?? null,
      // A service has no stock
      stockQty: type === "service" ? 0 : (input.stock_qty ?? 0),
      type,
      sku: input.sku ?? null,
    },
  });

  return { data: addon };
}

export async function listAddons(query?: { type?: string; search?: string }) {
  const where: Prisma.AddonWhereInput = {};

  if (query?.type) {
    const types = query.type.split(",").map((t) => t.trim()).filter(Boolean);
    if (types.some((t) => !TYPES.includes(t))) throw httpError(400, "ประเภทสินค้าไม่ถูกต้อง");
    if (types.length > 0) {
      where.type = { in: types as AddonType[] };
    }
  }

  if (query?.search) {
    where.OR = [
      { name: { contains: query.search } },
      { sku: { contains: query.search } },
      { description: { contains: query.search } },
    ];
  }

  const addons = await prisma.addon.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });

  return { data: addons };
}

export async function updateAddon(id: string, input: UpdateAddonInput) {
  const addon = await prisma.addon.findUnique({
    where: { id },
  });

  if (!addon) throw httpError(404, "ไม่พบรายการสินค้า");
  assertCostVat(input, addon.costPrice.toNumber());

  // Stock also moves with sales and receiving, so a change must fit what is
  // there when it is written, not what the user's screen showed
  const hasStock = (input.type ?? addon.type) !== "service";
  const delta = hasStock ? input.stock_delta : undefined;
  const counted = hasStock ? input.stock_qty : undefined;

  const updated = await prisma.addon.updateMany({
    where: {
      id,
      ...(delta !== undefined && delta < 0 && { stockQty: { gte: -delta } }),
      ...(counted !== undefined && { stockQty: input.expected_stock_qty }),
    },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.price !== undefined && { price: input.price }),
      ...costUpdate(input),
      ...(delta !== undefined && { stockQty: { increment: delta } }),
      ...(counted !== undefined && { stockQty: counted }),
      ...(input.type !== undefined && { type: input.type }),
      ...(input.sku !== undefined && { sku: input.sku }),
      ...(input.active !== undefined && { active: input.active }),
    },
  });

  const fresh = await prisma.addon.findUniqueOrThrow({ where: { id } });
  if (updated.count !== 1) {
    throw httpError(
      409,
      delta !== undefined
        ? `สต็อกไม่พอ (คงเหลือ ${fresh.stockQty})`
        : `สต็อกเปลี่ยนเป็น ${fresh.stockQty} แล้ว กรุณาตรวจอีกครั้ง`
    );
  }
  return { data: fresh };
}
