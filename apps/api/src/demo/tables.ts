import type { Prisma, PrismaClient } from "@prisma/client";

/** How the shop has set the system up. Never touched by the demo data. */
export const KEPT_TABLES = [
  "users",
  "user_permissions",
  "roles",
  "role_permissions",
  "system_settings",
  "financial_institutions",
  "report_sets",
  "invoice_adjustment_categories",
  "_prisma_migrations",
] as const;

/** Everything the shop does day by day: emptied before the demo data goes in */
export const CLEARED_TABLES = [
  "audit_logs",
  "notification_batch_items",
  "notification_batches",
  "notification_logs",
  "cash_count_items",
  "cash_entries",
  "cash_counts",
  "receipt_items",
  "receipts",
  "tax_invoice_adjustment_lines",
  "tax_invoice_adjustments",
  "tax_invoices",
  "deposit_payouts",
  "customer_deposits",
  "late_fee_waivers",
  "payments",
  "installments",
  "contract_parties",
  "contract_sales",
  "contracts",
  "sale_addons",
  "sales",
  "wholesale_bills",
  "promotion_fees",
  "receiving_files",
  "purchase_invoice_items",
  "purchase_invoices",
  "delivery_note_bikes",
  "motorcycles",
  "bike_cards",
  "delivery_note_items",
  "delivery_notes",
  "stock_adjustments",
  "addons",
  // Not all of it: see LINKED
  "customers",
] as const;

/** Customers who linked their real LINE account keep their row, without any business */
const LINKED = "(is_line_linked = 1 OR COALESCE(line_id, '') LIKE 'U%')";
export const LINKED_CUSTOMERS = {
  OR: [{ isLineLinked: true }, { lineId: { startsWith: "U" } }],
} satisfies Prisma.CustomerWhereInput;

type Db = Pick<PrismaClient, "$queryRawUnsafe" | "$executeRawUnsafe">;

async function count(db: Db, table: string, where = "TRUE"): Promise<number> {
  const [row] = await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT COUNT(*) AS n FROM \`${table}\` WHERE ${where}`);
  return Number(row!.n);
}

/** A table added since this list was written might hold settings: someone has to decide. */
async function assertAllKnown(db: Db): Promise<void> {
  const rows = await db.$queryRawUnsafe<Array<{ name: string }>>(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()"
  );
  const known = new Set<string>([...KEPT_TABLES, ...CLEARED_TABLES]);
  const unknown = rows.map((r) => r.name).filter((name) => !known.has(name));
  if (unknown.length > 0) {
    throw new Error(`Put these tables in src/demo/tables.ts first, as kept or cleared: ${unknown.join(", ")}`);
  }
}

export interface Counts {
  cleared: Record<string, number>;
  kept: Record<string, number>;
}

/** Numbers only: they are printed in the log of a public repository. */
export async function countRows(db: Db): Promise<Counts> {
  await assertAllKnown(db);
  const linked = await count(db, "customers", LINKED);
  const cleared: Record<string, number> = {};
  for (const table of CLEARED_TABLES) cleared[table] = await count(db, table);
  cleared["customers"]! -= linked;
  const kept: Record<string, number> = { "customers (linked to LINE)": linked };
  for (const table of KEPT_TABLES) kept[table] = await count(db, table);
  return { cleared, kept };
}

export async function clearTables(prisma: PrismaClient): Promise<void> {
  await assertAllKnown(prisma);
  await prisma.$transaction(
    async (tx) => {
      // The kept tables point at none of these, so nothing is left dangling
      await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 0");
      try {
        for (const table of CLEARED_TABLES) {
          await tx.$executeRawUnsafe(`DELETE FROM \`${table}\`${table === "customers" ? ` WHERE NOT ${LINKED}` : ""}`);
        }
      } finally {
        // The connection goes back to the pool
        await tx.$executeRawUnsafe("SET FOREIGN_KEY_CHECKS = 1");
      }
    },
    { maxWait: 10_000, timeout: 300_000 }
  );
}
