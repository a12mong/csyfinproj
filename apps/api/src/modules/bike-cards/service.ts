import { prisma } from "../../lib/prisma.js";
import { httpError } from "../../lib/http-error.js";
import type { Tx } from "../../lib/locks.js";
import { UNKNOWN_MODEL, type Card } from "./match.js";
import type { CardInput } from "./schemas.js";

export const formatCard = (c: Card) => ({
  id: c.id,
  model_version: c.modelVersion,
  brand: c.brand,
  model: c.model,
});

/** All cards with the number of bikes in stock, and the SKUs in stock that have no card. */
export async function listCards() {
  const [cards, bikes] = await Promise.all([
    prisma.bikeCard.findMany({ orderBy: [{ model: "asc" }, { modelVersion: "asc" }] }),
    prisma.motorcycle.findMany({
      where: { status: { not: "sold" } },
      select: { id: true, modelVersion: true, brand: true, model: true },
      orderBy: [{ createdAt: "desc" }, { id: "asc" }],
    }),
  ]);
  const inStock = new Map(cards.map((c) => [c.modelVersion, 0]));
  const missing = new Map<string, { bike: (typeof bikes)[number]; count: number }>();
  for (const bike of bikes) {
    const count = inStock.get(bike.modelVersion ?? "");
    if (count !== undefined) {
      inStock.set(bike.modelVersion!, count + 1);
    } else if (bike.modelVersion || bike.model === UNKNOWN_MODEL) {
      // Bikes without an SKU are told apart one by one
      const key = bike.modelVersion || bike.id;
      const group = missing.get(key);
      if (group) group.count += 1;
      else missing.set(key, { bike, count: 1 });
    }
  }
  return {
    cards: cards.map((c) => ({ ...formatCard(c), in_stock: inStock.get(c.modelVersion)! })),
    missing: [...missing.values()].map(({ bike, count }) => ({
      model_version: bike.modelVersion || null,
      brand: bike.brand,
      model: bike.model === UNKNOWN_MODEL ? null : bike.model,
      count,
      /** One of them */
      motorcycle_id: bike.id,
    })),
  };
}

/** Unsold bikes of these SKUs take over what their cards say. A sold one stays as it is on its papers. */
export async function fillFromCards(tx: Tx, versions: Array<string | null | undefined>): Promise<void> {
  const wanted = [...new Set(versions.flatMap((v) => v || []))];
  if (wanted.length === 0) return;
  for (const { modelVersion, brand, model } of await tx.bikeCard.findMany({ where: { modelVersion: { in: wanted } } })) {
    await tx.motorcycle.updateMany({
      where: { modelVersion, status: { not: "sold" }, NOT: { brand, model } },
      data: { brand, model },
    });
  }
}

/** Refuse a second card for an SKU. */
async function assertFree(tx: Tx, version: string, exceptId?: string) {
  const other = await tx.bikeCard.findUnique({ where: { modelVersion: version } });
  if (other && other.id !== exceptId) throw httpError(409, `มี item card ${other.modelVersion} ${other.model} อยู่แล้ว`);
}

const cardData = (input: CardInput) => ({ modelVersion: input.model_version, brand: input.brand, model: input.model });

/** Make a card, and complete the bikes that waited for it. */
export async function addCard(tx: Tx, input: CardInput) {
  await assertFree(tx, input.model_version);
  const card = await tx.bikeCard.create({ data: cardData(input) });
  await fillFromCards(tx, [card.modelVersion]);
  return card;
}

const change = <T>(run: (tx: Tx) => Promise<T>): Promise<T> =>
  prisma.$transaction(run, { maxWait: 10_000, timeout: 30_000 });

export const createCard = async (input: CardInput) => formatCard(await change((tx) => addCard(tx, input)));

/** Correct a card. Its unsold bikes follow, also when the SKU itself was wrong. */
export async function updateCard(id: string, input: CardInput) {
  const card = await change(async (tx) => {
    const stored = await tx.bikeCard.findUnique({ where: { id } });
    if (!stored) throw httpError(404, "ไม่พบ item card นี้");
    await assertFree(tx, input.model_version, id);
    const next = await tx.bikeCard.update({ where: { id }, data: cardData(input) });
    if (next.modelVersion !== stored.modelVersion) {
      await tx.motorcycle.updateMany({
        where: { modelVersion: stored.modelVersion, status: { not: "sold" } },
        data: { modelVersion: next.modelVersion },
      });
    }
    await fillFromCards(tx, [next.modelVersion]);
    return next;
  });
  return formatCard(card);
}

export async function deleteCard(id: string) {
  await change(async (tx) => {
    const card = await tx.bikeCard.findUnique({ where: { id } });
    if (!card) throw httpError(404, "ไม่พบ item card นี้");
    const using = await tx.motorcycle.count({ where: { modelVersion: card.modelVersion, status: { not: "sold" } } });
    if (using > 0) throw httpError(409, `มีรถในสต็อก ${using} คันใช้ item card นี้อยู่ ลบไม่ได้`);
    await tx.bikeCard.delete({ where: { id } });
  });
  return { id };
}
