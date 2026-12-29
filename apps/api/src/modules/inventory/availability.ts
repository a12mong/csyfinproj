import { httpError } from "../../lib/http-error.js";
import type { Tx } from "../../lib/locks.js";
import { UNKNOWN_MODEL } from "../bike-cards/index.js";

// Whether a motorcycle is in stock, held for a booking or sold. Always an update
// that names the state it expects, so two people at once can't both get it.

const openBooking = (motorcycleId: string) => ({ motorcycleId, kind: "booking", closedAt: null }) as const;

/** Why a claim on a motorcycle failed. */
async function unavailable(tx: Tx, id: string) {
  const exists = await tx.motorcycle.count({ where: { id } });
  return exists ? httpError(409, "รถคันนี้ถูกขายไปแล้ว") : httpError(404, "ไม่พบรถจักรยานยนต์");
}

/** Sell a motorcycle: out of stock for good. `customerIds`: whose booking doesn't stand in the way. */
export async function claimBike(tx: Tx, id: string, customerIds: string[]): Promise<void> {
  const claimed = await tx.motorcycle.updateMany({
    where: { id, status: { in: ["in_stock", "reserved"] } },
    data: { status: "sold" },
  });
  if (claimed.count !== 1) throw await unavailable(tx, id);

  const { engineNumber, chassisNumber, model, sellingPrice } = await tx.motorcycle.findUniqueOrThrow({
    where: { id },
    select: { engineNumber: true, chassisNumber: true, model: true, sellingPrice: true },
  });
  // Its name is on every paper of the sale
  if (model === UNKNOWN_MODEL) {
    throw httpError(409, `รถ ${chassisNumber} ยังไม่ทราบรุ่น กรุณาเพิ่มรหัสรุ่นรถในคลังสินค้าก่อนขาย`);
  }
  if (sellingPrice === null) {
    throw httpError(409, `รถ ${chassisNumber} ยังไม่ตั้งราคาขาย กรุณาตั้งในคลังสินค้าก่อนขาย`);
  }
  // Contracts and the registration need it. A bike received by scanning gets it
  // from its purchase tax invoice, or from someone who reads it off the bike.
  if (!engineNumber) {
    throw httpError(409, `รถ ${chassisNumber} ยังไม่มีเลขเครื่องยนต์ กรุณาใส่ในคลังสินค้าก่อนขาย`);
  }
  const booking = await tx.customerDeposit.findFirst({
    where: { ...openBooking(id), customerId: { notIn: customerIds } },
    select: { depositNumber: true, customer: { select: { name: true } } },
  });
  if (booking) {
    throw httpError(
      409,
      `รถคันนี้ ${booking.customer.name} จองไว้ (${booking.depositNumber}) ถ้าลูกค้าไม่เอาแล้ว ให้คืนมัดจำหรือเปลี่ยนรถที่จองก่อน`
    );
  }
}

/** Hold a motorcycle for a booking. 409 when it is sold or somebody else's. */
export async function reserveBike(tx: Tx, id: string, depositId: string): Promise<void> {
  const claimed = await tx.motorcycle.updateMany({
    where: { id, status: { in: ["in_stock", "reserved"] } },
    data: { status: "reserved" },
  });
  if (claimed.count !== 1) throw await unavailable(tx, id);
  const other = await tx.customerDeposit.findFirst({
    where: { ...openBooking(id), id: { not: depositId } },
    select: { depositNumber: true, customer: { select: { name: true } } },
  });
  if (other) throw httpError(409, `รถคันนี้ ${other.customer.name} จองไว้แล้ว (${other.depositNumber})`);
}

/** Hold a motorcycle for a booking whose money came back, if it is still in stock and nobody else booked it. */
export async function holdBikeAgain(tx: Tx, id: string, depositId: string): Promise<void> {
  if ((await tx.customerDeposit.count({ where: { ...openBooking(id), id: { not: depositId } } })) > 0) return;
  await tx.motorcycle.updateMany({ where: { id, status: "in_stock" }, data: { status: "reserved" } });
}

/** Let go of a motorcycle, unless another booking holds it. */
export async function releaseBike(tx: Tx, id: string, depositId: string): Promise<void> {
  if ((await tx.customerDeposit.count({ where: { ...openBooking(id), id: { not: depositId } } })) > 0) return;
  await tx.motorcycle.updateMany({ where: { id, status: "reserved" }, data: { status: "in_stock" } });
}

/** A sale was cancelled: back into stock, or back to the booking that still holds it. */
export async function restockBike(tx: Tx, id: string): Promise<void> {
  if ((await tx.sale.count({ where: { motorcycleId: id, status: { not: "cancelled" } } })) > 0) return;
  const held = (await tx.customerDeposit.count({ where: openBooking(id) })) > 0;
  await tx.motorcycle.updateMany({ where: { id, status: "sold" }, data: { status: held ? "reserved" : "in_stock" } });
}
