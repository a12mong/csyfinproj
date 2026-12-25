#!/usr/bin/env node
// Bring the database up to date with prisma/migrations, then check that it
// matches schema.prisma. Run by the deploy workflow inside the api container:
//
//   docker compose run --rm api node prisma/deploy-db.mjs [--accept-data-loss]
//
// Databases created before this project used migrations were kept in sync
// with `prisma db push`, so they have tables but no (or an incomplete)
// _prisma_migrations history. The first time this script meets such a
// database it switches it over, once:
//   1. `prisma db push` (the old way) brings it up to the current schema
//   2. every migration folder is marked as applied (`prisma migrate resolve`),
//      the baseline last: an interrupted switch can simply be run again
// From then on it only runs `prisma migrate deploy`.
//
// --accept-data-loss is passed to that one-time db push only (dev).
// An empty database skips the switch and is built from the migrations.

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const prismaDir = dirname(fileURLToPath(import.meta.url));
const schemaPath = join(prismaDir, "schema.prisma");
const migrationsDir = join(prismaDir, "migrations");
const acceptDataLoss = process.argv.includes("--accept-data-loss");

function prisma(args, { allowExit = [] } = {}) {
  // Never print the database URL: deploy logs are kept on GitHub
  const shown = args.map((a) => (/^[a-z]+:\/\//i.test(a) ? "$DATABASE_URL" : a));
  console.log(`$ prisma ${shown.join(" ")}`);
  try {
    execFileSync("npx", ["prisma", ...args], { stdio: "inherit" });
    return 0;
  } catch (err) {
    if (typeof err.status === "number" && allowExit.includes(err.status)) return err.status;
    throw err;
  }
}

function localMigrations() {
  return readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(migrationsDir, d.name, "migration.sql")))
    .map((d) => d.name)
    .sort();
}

async function readState(db) {
  const tables = await db.$queryRawUnsafe(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()",
  );
  const names = tables.map((t) => String(t.name ?? t.NAME ?? t.TABLE_NAME));
  const hasHistory = names.includes("_prisma_migrations");
  const appTables = names.filter((n) => n !== "_prisma_migrations").length;
  let applied = new Set();
  if (hasHistory) {
    const rows = await db.$queryRawUnsafe(
      "SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL",
    );
    applied = new Set(rows.map((r) => String(r.migration_name)));
  }
  return { appTables, applied };
}

/** Run the UPDATE and INSERT IGNORE statements of the given migrations, in order. */
async function runBackfills(names) {
  const db = new PrismaClient();
  try {
    for (const name of names) {
      const sql = readFileSync(join(migrationsDir, name, "migration.sql"), "utf8").replace(/^\s*--.*$/gm, "");
      const backfills = sql.split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter((s) => /^(?:UPDATE|INSERT\s+IGNORE)\s/i.test(s));
      for (const statement of backfills) await db.$executeRawUnsafe(statement);
      if (backfills.length > 0) console.log(`Back-filled data of ${name} (${backfills.length} statements).`);
    }
  } finally {
    await db.$disconnect();
  }
}

async function main() {
  const migrations = localMigrations();
  if (migrations.length === 0) throw new Error(`No migrations found in ${migrationsDir}`);

  const db = new PrismaClient();
  let state;
  try {
    state = await readState(db);
  } finally {
    await db.$disconnect();
  }

  const missing = migrations.filter((m) => !state.applied.has(m));

  // Once switched over, the history always holds the baseline migration, so
  // a database whose history has it is simply behind (or up to date) and
  // goes straight to migrate deploy. One with tables but no baseline in its
  // history has only ever been kept in sync by db push.
  const baseline = migrations.find((m) => m.endsWith("_baseline"));
  if (!baseline) throw new Error("No *_baseline migration found in prisma/migrations");
  const baselined = state.applied.has(baseline);

  if (state.appTables > 0 && !baselined) {
    console.log(
      `Database has ${state.appTables} tables but no migration baseline: switching it from db push to migrations (one time).`,
    );
    prisma(["db", "push", "--skip-generate", ...(acceptDataLoss ? ["--accept-data-loss"] : [])]);
    // db push only creates structure. The data back-fills in the migrations
    // (UPDATE statements that touch only rows not filled yet, INSERT IGNORE ones
    // that add only rows not there yet) still have to run.
    await runBackfills(missing);
    // The baseline goes last: it marks the switch as done, so a run that was
    // interrupted before it starts over in full.
    for (const name of [...missing.filter((m) => m !== baseline), baseline]) {
      prisma(["migrate", "resolve", "--applied", name]);
    }
  } else if (state.appTables === 0) {
    console.log("Empty database: building it from the migrations.");
  }

  prisma(["migrate", "deploy"]);

  // Fail the deploy (before the new version starts) if the database still
  // differs from schema.prisma, e.g. a schema change was merged without its
  // migration file.
  const code = prisma(
    ["migrate", "diff", "--from-url", process.env.DATABASE_URL ?? "", "--to-schema-datamodel", schemaPath, "--exit-code"],
    { allowExit: [2] },
  );
  if (code === 2) {
    console.error(
      "\nThe database does not match schema.prisma after applying all migrations (difference above).\n" +
        "A schema change is probably missing its migration: run `pnpm db:migrate --name <change>` locally and commit the new folder.",
    );
    process.exit(1);
  }
  console.log("Database is up to date with the migrations and matches schema.prisma.");
}

main().catch((err) => {
  console.error(err?.message ?? err);
  process.exit(1);
});
