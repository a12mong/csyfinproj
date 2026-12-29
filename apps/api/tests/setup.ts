import { beforeAll, afterAll, afterEach } from "vitest";
import { PrismaClient } from "@prisma/client";

// Use a test-specific database URL
const DATABASE_URL = process.env.TEST_DATABASE_URL ||
  "mysql://test:test@localhost:3306/csyfinproj_test";
// Services imported straight into a test must use the test database too
process.env.DATABASE_URL = DATABASE_URL;

export const testPrisma = new PrismaClient({
  datasources: {
    db: {
      url: DATABASE_URL,
    },
  },
});

beforeAll(async () => {
  // Run migrations for test database
  const result = await testPrisma.$executeRawUnsafe(
    "SELECT 1 FROM information_schema.tables WHERE table_schema = ? LIMIT 1",
    "csyfinproj_test"
  );

  if (!result) {
    console.log("Test database not initialized. Running migrations...");
    // Migrations will be handled by prisma migrate deploy or similar
  }
});

afterEach(async () => {
  // Clean up test data after each test
  await testPrisma.receiptItem.deleteMany({});
  await testPrisma.receipt.deleteMany({});
  await testPrisma.depositPayout.deleteMany({});
  await testPrisma.cashEntry.deleteMany({});
  await testPrisma.cashCount.deleteMany({});
  await testPrisma.taxInvoiceAdjustment.deleteMany({});
  await testPrisma.taxInvoice.deleteMany({});
  await testPrisma.notificationLog.deleteMany({});
  await testPrisma.notificationBatch.deleteMany({});
  await testPrisma.saleAddon.deleteMany({});
  await testPrisma.payment.deleteMany({});
  await testPrisma.lateFeeWaiver.deleteMany({});
  await testPrisma.installment.deleteMany({});
  await testPrisma.contractSale.deleteMany({});
  await testPrisma.contractParty.deleteMany({});
  await testPrisma.contract.deleteMany({});
  await testPrisma.customerDeposit.deleteMany({});
  await testPrisma.sale.deleteMany({});
  await testPrisma.wholesaleBill.deleteMany({});
  await testPrisma.promotionFee.deleteMany({});
  await testPrisma.purchaseInvoice.deleteMany({});
  await testPrisma.motorcycle.deleteMany({});
  await testPrisma.bikeCard.deleteMany({});
  await testPrisma.deliveryNoteItem.deleteMany({});
  await testPrisma.deliveryNote.deleteMany({});
  await testPrisma.addon.deleteMany({});
  await testPrisma.customer.deleteMany({});
  await testPrisma.user.deleteMany({});
  await testPrisma.role.deleteMany({});
});

afterAll(async () => {
  await testPrisma.$disconnect();
});
