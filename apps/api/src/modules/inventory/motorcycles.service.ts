import type { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { assertCostVat, costUpdate } from "../../lib/cost-vat.js";
import { httpError } from "../../lib/http-error.js";
import { formatFile } from "../../lib/receiving-files.js";
import { fillFromCards, formatCard } from "../bike-cards/index.js";
import type { CreateMotorcycleInput, ListMotorcyclesInput, SetPricesInput, UpdateMotorcycleInput } from "./motorcycles.schemas.js";

function formatMotorcycle(m: {
  id: string;
  brand: string;
  model: string;
  year: number;
  chassisNumber: string;
  engineNumber: string | null;
  color: string;
  modelVersion: string | null;
  modelCode: string | null;
  costPrice: { toNumber(): number } | null;
  costVat: { toNumber(): number } | null;
  sellingPrice: { toNumber(): number } | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
}) {
  /** Null while the bike waits for its purchase tax invoice */
  const cost = m.costPrice?.toNumber() ?? null;
  /** Null until the owner sets it */
  const selling = m.sellingPrice?.toNumber() ?? null;
  return {
    id: m.id,
    brand: m.brand,
    model: m.model,
    year: m.year,
    chassis_number: m.chassisNumber,
    chassisNumber: m.chassisNumber,
    engine_number: m.engineNumber,
    engineNumber: m.engineNumber,
    color: m.color,
    modelVersion: m.modelVersion,
    modelCode: m.modelCode,
    cost_price: cost,
    costPrice: cost,
    cost_vat: m.costVat?.toNumber() ?? null,
    costVat: m.costVat?.toNumber() ?? null,
    selling_price: selling,
    sellingPrice: selling,
    status: m.status,
    created_at: m.createdAt,
    updated_at: m.updatedAt,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
  };
}

export async function createMotorcycle(input: CreateMotorcycleInput) {
  const motorcycle = await prisma.$transaction(async (tx) => {
    const { id } = await tx.motorcycle.create({
      data: {
        brand: input.brand ?? "Yamaha",
        model: input.model,
        year: input.year,
        chassisNumber: input.chassis_number,
        engineNumber: input.engine_number,
        color: input.color,
        costPrice: input.cost_price ?? 0,
        costVat: input.cost_vat ?? null,
        sellingPrice: input.selling_price ?? null,
        modelVersion: input.model_version ?? null,
        modelCode: input.model_code ?? null,
      },
    });
    await fillFromCards(tx, [input.model_version]);
    return tx.motorcycle.findUniqueOrThrow({ where: { id } });
  });
  return formatMotorcycle(motorcycle);
}

export async function listMotorcycles(input: ListMotorcyclesInput) {
  const { page, limit, status, search, sort_by = "createdAt", sort_order = "desc" } = input;
  const skip = (page - 1) * limit;

  const where: Prisma.MotorcycleWhereInput = {};

  if (status) {
    where.status = status;
  }
  if (input.unpriced) {
    where.sellingPrice = null;
    where.status = status ?? { not: "sold" };
  }

  if (search) {
    // Every word must be found somewhere, so "Yamaha NMAX แดง" works
    where.AND = search.split(/\s+/).map((word) => ({
      OR: [
        { brand: { contains: word } },
        { model: { contains: word } },
        { modelVersion: { contains: word } },
        { color: { contains: word } },
        { chassisNumber: { contains: word } },
        { engineNumber: { contains: word } },
      ],
    }));
  }

  const [motorcycles, total] = await Promise.all([
    prisma.motorcycle.findMany({
      where,
      skip,
      take: limit,
      // Many bikes share a model or price; the id keeps pages from overlapping
      orderBy: [{ [sort_by]: sort_order }, { id: "asc" }],
    }),
    prisma.motorcycle.count({ where }),
  ]);

  return {
    data: motorcycles.map(formatMotorcycle),
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
}

export async function getMotorcycle(id: string) {
  const motorcycle = await prisma.motorcycle.findUnique({
    where: { id },
    include: {
      deliveryNoteBike: {
        select: {
          conditionNote: true,
          scanMethod: true,
          deliveryNote: { select: { id: true, noteNumber: true } },
          labelPhotos: { orderBy: { createdAt: "asc" } },
        },
      },
      purchaseInvoiceItems: {
        where: { activeMotorcycleId: { not: null } },
        select: { purchaseInvoice: { select: { id: true, invoiceNumber: true, status: true } } },
      },
    },
  });
  if (!motorcycle) throw httpError(404, "ไม่พบข้อมูลรถ");
  const card =
    motorcycle.status !== "sold" && motorcycle.modelVersion
      ? await prisma.bikeCard.findUnique({ where: { modelVersion: motorcycle.modelVersion } })
      : null;
  const invoice = motorcycle.purchaseInvoiceItems[0]?.purchaseInvoice;
  const received = motorcycle.deliveryNoteBike;
  return {
    ...formatMotorcycle(motorcycle),
    // Where the bike and its cost came from; null for bikes received another way
    receiving: received && {
      note_id: received.deliveryNote.id,
      note_number: received.deliveryNote.noteNumber,
      condition_note: received.conditionNote,
      /** False: its numbers were taken over from the delivery note */
      compared: received.scanMethod !== "document",
      /** Sent by GET /motorcycles/:id/label-photos/:fileId */
      label_photos: received.labelPhotos.map(formatFile),
    },
    /** Says its brand and model. Null for a bike without one, and for one that was sold */
    card: card && formatCard(card),
    purchaseInvoice: invoice ? { id: invoice.id, number: invoice.invoiceNumber, status: invoice.status } : null,
  };
}

export async function updateMotorcycle(id: string, input: UpdateMotorcycleInput, isAdmin: boolean) {
  const motorcycle = await prisma.$transaction(async (tx) => {
    // Hold the bike so a sale made at this moment waits, or is seen below
    await tx.$queryRaw`SELECT id FROM motorcycles WHERE id = ${id} FOR UPDATE`;
    const stored = await tx.motorcycle.findUnique({ where: { id } });
    if (!stored) throw httpError(404, "ไม่พบข้อมูลรถ");
    if (input.cost_price !== undefined || input.cost_vat !== undefined) {
      const invoiced = await tx.purchaseInvoiceItem.findFirst({
        where: { activeMotorcycleId: id, purchaseInvoice: { status: "confirmed" } },
        select: { purchaseInvoice: { select: { invoiceNumber: true } } },
      });
      if (invoiced) {
        throw httpError(
          409,
          `ต้นทุนของรถคันนี้มาจากใบกำกับภาษีซื้อ ${invoiced.purchaseInvoice.invoiceNumber} กรุณาแก้ที่ใบกำกับ`
        );
      }
    }
    assertCostVat(input, stored.costPrice?.toNumber() ?? 0);

    // "sold" belongs to the sales flow: a bike becomes sold when a sale is created
    // and returns to stock when that sale is cancelled. Manual edits may only move
    // an unsold bike between in_stock and reserved.
    if (input.status !== undefined && input.status !== stored.status) {
      if (stored.status === "sold") {
        throw httpError(409, "รถคันนี้ขายแล้ว ต้องยกเลิกรายการขายก่อนจึงจะกลับเข้าสต็อก");
      }
      if (input.status === "sold") {
        throw httpError(409, "สถานะ \"ขายแล้ว\" เปลี่ยนเองไม่ได้ ระบบตั้งให้เมื่อบันทึกการขาย");
      }
    }

    // These numbers are on contracts and in the registration
    const renumbered =
      (input.chassis_number !== undefined && input.chassis_number !== stored.chassisNumber) ||
      (input.engine_number !== undefined && input.engine_number !== stored.engineNumber);
    // Filling in a number that was never recorded changes nothing on paper
    const onlyFillsEngine =
      stored.engineNumber === null &&
      (input.chassis_number === undefined || input.chassis_number === stored.chassisNumber);
    if (renumbered && !onlyFillsEngine) {
      if (!isAdmin) throw httpError(403, "เฉพาะ Admin เท่านั้นที่แก้เลขตัวถัง/เลขเครื่องยนต์ได้");
      const sales = await tx.sale.count({ where: { motorcycleId: id, status: { not: "cancelled" } } });
      if (sales > 0 || stored.status === "sold") {
        throw httpError(409, "รถคันนี้มีรายการขายแล้ว แก้เลขตัวถัง/เครื่องไม่ได้");
      }
    }

    // An unsold bike is what its item card says
    const version = input.model_version === undefined ? stored.modelVersion : input.model_version;
    const card =
      stored.status !== "sold" && version ? await tx.bikeCard.findUnique({ where: { modelVersion: version } }) : null;
    if (card && version === stored.modelVersion) {
      const differs = (["brand", "model"] as const).some((f) => input[f] !== undefined && input[f] !== card[f]);
      if (differs) throw httpError(409, `ยี่ห้อและรุ่นของรถคันนี้มาจากรหัสรุ่นรถ ${card.modelVersion} กรุณาแก้ที่หน้ารหัสรุ่นรถ`);
    }

    return tx.motorcycle.update({
      where: { id },
      data: {
        ...(input.brand !== undefined && { brand: input.brand }),
        ...(input.model !== undefined && { model: input.model }),
        ...(input.year !== undefined && { year: input.year }),
        ...(input.color !== undefined && { color: input.color }),
        ...(renumbered && { chassisNumber: input.chassis_number, engineNumber: input.engine_number }),
        ...costUpdate(input),
        ...(input.selling_price !== undefined && { sellingPrice: input.selling_price }),
        ...(input.status !== undefined && { status: input.status }),
        modelVersion: version,
        ...(input.model_code !== undefined && { modelCode: input.model_code }),
        ...(card && { brand: card.brand, model: card.model }),
      },
    });
  });

  return formatMotorcycle(motorcycle);
}

/** The owner's prices, one for each bike. A sold bike keeps the one it had. */
export async function setPrices({ prices }: SetPricesInput) {
  await prisma.$transaction(async (tx) => {
    // In id order, so that two people saving at once don't wait for each other
    for (const { id, selling_price } of [...prices].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const { count } = await tx.motorcycle.updateMany({
        where: { id, status: { not: "sold" } },
        data: { sellingPrice: selling_price },
      });
      if (count !== 1) throw httpError(409, "มีรถที่ขายไปแล้วหรือไม่อยู่ในระบบ กรุณาเปิดใหม่แล้วตั้งราคาอีกครั้ง");
    }
  });
  return { saved: prices.length };
}
