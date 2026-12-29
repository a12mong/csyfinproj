import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, normalize, sep } from "node:path";
import { describe, expect, it } from "vitest";

// The API is one program made of modules (docs/01_ARCHITECTURE.yml, "modules").
// These tests are what keeps it that way: they read the source, not run it.

const SRC = join(__dirname, "../../src");
const MODULES = readdirSync(join(SRC, "modules"));

/** "payments" of modules/payments/payments.service.ts, "lib" of lib/dates.ts, "index.ts" of the program itself */
const partOf = (file: string) => {
  const [top, module] = file.split(sep) as [string, string?];
  return top === "modules" ? module! : top;
};

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".ts"))
  .map((name) => {
    const text = readFileSync(join(SRC, name), "utf8");
    const imports = [...text.matchAll(/(?:\bfrom|\bimport\(|^import)\s*"(\.[^"]+)"/gm)].map((m) =>
      normalize(join(dirname(name), m[1]!.replace(/\.js$/, ".ts")))
    );
    return { name, part: partOf(name), text, imports };
  });

const sorted = (names: Iterable<string>) => [...new Set(names)].sort();

describe("Modules of the API", () => {
  it("each have one entrance, index.ts", () => {
    expect(MODULES.filter((m) => !existsSync(join(SRC, "modules", m, "index.ts")))).toEqual([]);
  });

  it("are used from outside through that entrance only, and never by their own files", () => {
    const wrong = files.flatMap(({ name, part, imports }) =>
      imports
        .filter((to) => {
          const module = partOf(to);
          if (!MODULES.includes(module)) return false;
          return (module === part) === (to === join("modules", module, "index.ts"));
        })
        .map((to) => `${name} imports ${to}`)
    );
    // The demo loader prepares the clock and closes the network before the API loads, so it
    // may not touch an entrance before that. This file holds only the names of columns.
    expect(wrong).toEqual([`${join("demo", "setup.ts")} imports ${join("modules", "contract-import", "columns.ts")}`]);
  });

  it("never need each other in a circle", () => {
    const needs = new Map(MODULES.map((m) => [m, sorted(files.filter((f) => f.part === m).flatMap((f) => f.imports.map(partOf)))]));
    const done = new Set<string>();
    const circles: string[] = [];
    const visit = (module: string, path: string[]) => {
      if (path.includes(module)) circles.push([...path.slice(path.indexOf(module)), module].join(" → "));
      if (done.has(module) || path.includes(module)) return;
      for (const next of needs.get(module) ?? []) if (next !== module) visit(next, [...path, module]);
      done.add(module);
    };
    for (const module of MODULES) visit(module, []);
    expect(circles).toEqual([]);
  });

  it("stand on lib and middleware, which know none of them", () => {
    const wrong = files
      .filter((f) => f.part === "lib" || f.part === "middleware")
      .flatMap((f) => f.imports.filter((to) => MODULES.includes(partOf(to))).map((to) => `${f.name} imports ${to}`));
    expect(wrong).toEqual([]);
  });
});

/**
 * Who writes each table. The first module owns it; reading is free for all. The
 * others wrote to it before this list was made. Don't add to them: export a
 * function from the owner and call that, so that the rules of a table stay in one place.
 */
const WRITERS: Record<string, string[]> = {
  addon: ["addons", "grn", "sales"],
  auditLog: ["audit", "contracts", "customers"],
  bikeCard: ["bike-cards"],
  cashCount: ["cash-drawer"],
  cashCountItem: ["cash-drawer"],
  cashEntry: ["cash-drawer"],
  contract: ["contracts", "contract-import", "late-fees"],
  contractParty: ["contracts", "contract-import"],
  contractSale: ["contracts"],
  customer: ["customers", "contract-import", "sales"],
  customerDeposit: ["deposits", "balances"],
  deliveryNote: ["grn", "bike-receiving"],
  deliveryNoteBike: ["bike-receiving"],
  deliveryNoteItem: ["grn"],
  depositPayout: ["deposits"],
  installment: ["contracts", "contract-import", "payments"],
  invoiceAdjustmentCategory: ["tax-invoices"],
  lateFeeWaiver: ["late-fees"],
  motorcycle: ["inventory", "bike-cards", "bike-receiving", "contract-import", "grn", "purchase-invoices"],
  notificationBatch: ["finance"],
  notificationBatchItem: ["finance"],
  notificationLog: ["notifications", "contract-import"],
  payment: ["payments", "balances", "contract-import", "deposits", "receipts", "sales", "wholesale"],
  promotionFee: ["promotion-fees"],
  purchaseInvoice: ["purchase-invoices"],
  purchaseInvoiceItem: ["purchase-invoices"],
  receipt: ["receipts"],
  receiptItem: ["receipts"],
  receivingFile: ["lib"],
  reportSet: ["reports"],
  role: ["roles"],
  rolePermission: ["roles"],
  sale: ["sales", "balances", "contract-import", "contracts", "late-fees", "payments", "wholesale"],
  saleAddon: ["sales"],
  stockAdjustment: ["addons"],
  systemSetting: ["settings", "late-fees", "lib"],
  taxInvoice: ["tax-invoices", "contract-import"],
  taxInvoiceAdjustment: ["tax-invoices"],
  user: ["users", "auth"],
  userPermission: ["permissions"],
  wholesaleBill: ["wholesale", "balances"],
};

describe("Tables", () => {
  it("are written by the modules listed for them only", () => {
    const WRITE = /\b\w+\s*\.\s*(\w+)\s*\.\s*(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\(/g;
    const writers = new Map<string, Set<string>>();
    for (const { part, text } of files) {
      if (part === "demo") continue; // fills an empty system with made-up data
      for (const [, table] of text.matchAll(WRITE)) writers.set(table!, (writers.get(table!) ?? new Set()).add(part));
    }
    const found = Object.fromEntries([...writers].map(([table, parts]) => [table, sorted(parts)]));
    expect(found).toEqual(Object.fromEntries(Object.entries(WRITERS).map(([table, parts]) => [table, sorted(parts)])));
  });
});
