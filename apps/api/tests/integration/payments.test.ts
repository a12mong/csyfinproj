import { beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { generateToken, makeRequest, postPayment, todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";

let token: string;
let contractId: string;
let installmentId: string;

const verify = (id: string, body: unknown) => makeRequest("PATCH", `/api/v1/payments/${id}/verify`, token, body);
const installment = () => prisma.installment.findUniqueOrThrow({ where: { id: installmentId } });

/** Record a payment and return its first row */
async function record(amount: number) {
  const res = await postPayment(token, { installment_id: installmentId, amount });
  expect(res.status).toBe(201);
  return ((await res.json()) as { data: { id: string; amount: string; verified: boolean } }).data;
}

describe("Payments Integration Tests", () => {
  beforeEach(async () => {
    const user = await factories.createAdmin();
    token = generateToken({ email: user.email, role: "admin" }, user.id);
    // 10 installments of 2,500
    contractId = (await factories.createContractDeal(token)).contract.id;
    installmentId = (
      await prisma.installment.findFirstOrThrow({ where: { contractId }, orderBy: { installmentNumber: "asc" } })
    ).id;
  });

  describe("POST /api/v1/payments", () => {
    it("should record a payment for an installment", async () => {
      const payment = await record(1000);
      expect(Number(payment.amount)).toBe(1000);
      expect(payment.verified).toBe(false);
      expect(await prisma.payment.findUniqueOrThrow({ where: { id: payment.id } })).toMatchObject({
        installmentId,
        contractId,
        purpose: "installment",
      });
    });

    it("should handle payment with slip image upload", async () => {
      const fields = { installment_id: installmentId, amount: 1000, payment_channel: "bank_transfer" };
      expect((await postPayment(token, fields)).status).toBe(400); // a transfer needs its slip
      const res = await postPayment(token, fields, { slip: true });
      expect(res.status).toBe(201);
      expect(((await res.json()) as any).data.slipImageUrl).toMatch(/^\/uploads\/.+\.png$/);
    });

    it("should require authentication", async () => {
      const response = await makeRequest("POST", "/api/v1/payments", undefined, {
        installment_id: "test",
        amount: 1000,
        payment_date: todayIso(),
      });
      expect(response.status).toBe(401);
    });
  });

  describe("PATCH /api/v1/payments/:id/verify", () => {
    it("should verify a payment slip", async () => {
      const { id } = await record(1000);
      const response = await verify(id, { verified: true, notes: "Verified slip" });
      expect(response.status).toBe(200);
      expect(((await response.json()) as any).data.verified).toBe(true);
      // Approving twice changes nothing and issues no second invoice
      expect((await verify(id, { verified: true })).status).toBe(200);
      expect(await prisma.taxInvoice.count()).toBe(1);
    });

    it("should reject payment verification", async () => {
      const { id } = await record(1000);
      const response = await verify(id, { verified: false, notes: "Rejected slip" });
      expect(response.status).toBe(200);
      expect(((await response.json()) as any).data).toMatchObject({ verified: false, notes: "[Rejected] Rejected slip" });
      expect(Number((await installment()).amountPaid)).toBe(0);
    });

    it("should not reject an approved payment", async () => {
      const { id } = await record(1000);
      await verify(id, { verified: true });
      const response = await verify(id, { verified: false });
      expect(response.status).toBe(409);
      expect(((await response.json()) as any).error).toBe("รายการนี้อนุมัติแล้ว ปฏิเสธไม่ได้ (ออกใบกำกับภาษีแล้ว)");
    });
  });

  describe("Installment Status Updates", () => {
    it("should update installment status when payment received", async () => {
      await record(1000);
      expect(await installment()).toMatchObject({ status: "partially_paid", paidAt: null });
      await record(1500);
      const updated = await installment();
      expect([Number(updated.amountPaid), updated.status]).toEqual([2500, "paid"]);
    });
  });
});
