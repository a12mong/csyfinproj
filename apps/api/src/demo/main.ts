/**
 * Demo data for the dev instance: `node dist/demo/main.js count|load`
 *
 *   count  how many rows are there now, and which of them loading would delete
 *   load   delete them, then fill the shop with two to three months of invented business
 *
 * The history is not written into the tables. It is replayed through the API itself,
 * day after day, with the clock set back, so that every document, stock figure, tax
 * invoice and report comes from the same code as in daily use. See docs/demo-data.md
 */
import { PrismaClient } from "@prisma/client";
import { Api } from "./api.js";
import { addDays, installClock, isSunday, realNow, setClock, uninstallClock } from "./clock.js";
import { refusal } from "./guard.js";
import { findTeam, replay, spanFrom } from "./replay.js";
import { stampingClient } from "./stamps.js";
import { clearTables, countRows, LINKED_CUSTOMERS } from "./tables.js";
import { verify } from "./verify.js";

const say = console.log.bind(console);

/** Nobody may hear of the invented business: no LINE, no text messages, no mail, no network at all. */
function closeNetwork(): void {
  for (const name of Object.keys(process.env)) {
    if (/^(LINE|SMS|SMTP)_/.test(name)) delete process.env[name];
  }
  globalThis.fetch = () => Promise.reject(new Error("The demo loader has no network"));
}

/** The API writes every message it would send to the log. Nobody needs to read those. */
function quiet(): () => string[] {
  const errors: string[] = [];
  console.log = console.warn = console.info = () => undefined;
  console.error = (...args: unknown[]) => void errors.push(args.map(String).join(" ").slice(0, 300));
  return () => errors;
}

async function load(): Promise<void> {
  const secret = process.env["JWT_SECRET"];
  if (!secret) throw new Error("JWT_SECRET is not set");
  closeNetwork();
  // Without LINE's token the API pretends to have sent a message, but not in production
  process.env["NODE_ENV"] = "demo";
  // index.ts also listens by itself: on any free port, for nobody
  process.env["PORT"] = "0";

  const span = spanFrom(realNow());
  installClock();
  const prisma = stampingClient();
  // lib/prisma.ts takes this one instead of making its own
  (globalThis as { prisma?: PrismaClient }).prisma = prisma;

  const errors = quiet();
  try {
    const { default: app } = await import("../index.js");
    const { resolveUserPermissions } = await import("../middleware/auth.js");
    const team = await findTeam(prisma, (user) => resolveUserPermissions(user.id, user.role as "admin"));

    await clearTables(prisma);
    const left = Object.entries((await countRows(prisma)).cleared).filter(([, rows]) => rows > 0);
    if (left.length > 0) throw new Error(`Not everything was cleared: ${left.map(([table]) => table).join(", ")}`);
    say(`Cleared. Replaying ${span.start} to ${span.end}`);
    await prisma.systemSetting.upsert({
      where: { key: "stock_history_since" },
      create: { key: "stock_history_since", value: span.setup },
      update: { value: span.setup },
    });

    const linkToLine = async (ids: string[]) => {
      for (const id of ids) {
        await prisma.customer.update({ where: { id }, data: { isLineLinked: true, lineId: `U${id.replace(/-/g, "")}` } });
      }
    };
    const kept = await prisma.customer.findMany({
      where: LINKED_CUSTOMERS,
      select: { id: true, name: true, phone: true, idCardNumber: true },
    });
    const api = await Api.start(app, secret);
    const shop = await replay(api, team, span, {
      linkToLine,
      taken: kept.flatMap((c) => [c.name, c.phone, c.idCardNumber]),
      onDay: (day) => {
        if (day === span.end || isMonday(day)) say(`  ${day}`);
      },
    });

    await tidyUp(prisma, kept.map((c) => c.id));
    // The audit trail is written after each answer: let the last ones land
    await new Promise((done) => setTimeout(done, 1_500));
    await setAddresses(prisma);
    setClock(realNow());
    const { problems, waiting } = await verify(prisma, api, shop);
    api.stop();
    say("Waiting for a decision on the day of the demo:", JSON.stringify(waiting));
    const unexpected = errors();
    if (unexpected.length > 0) problems.push(`the API logged ${unexpected.length} errors, first: ${unexpected[0]!}`);
    if (problems.length > 0) throw new Error(`The figures do not agree:\n- ${problems.join("\n- ")}`);
    printCounts((await countRows(prisma)).cleared);
  } finally {
    uninstallClock();
    await prisma.$disconnect();
  }
}

/** One line a week is enough to see that it goes on */
const isMonday = (day: string) => isSunday(addDays(day, -1));

/** Not one of the invented customers may be able to get a message later on. */
async function tidyUp(prisma: PrismaClient, kept: string[]): Promise<void> {
  await prisma.customer.updateMany({
    where: { isLineLinked: true, id: { notIn: kept } },
    data: { isLineLinked: false, lineId: null },
  });
  // Confirmations to customers without LINE fail for want of an SMS gateway. A screen full of those helps nobody
  await prisma.notificationLog.deleteMany({ where: { status: "failed", installmentId: null } });
}

/** Everything came from this process; in the audit trail each account has the address of a till. */
async function setAddresses(prisma: PrismaClient): Promise<void> {
  const users = await prisma.auditLog.findMany({ distinct: ["userId"], where: { userId: { not: null } }, select: { userId: true } });
  for (const [i, { userId }] of users.entries()) {
    await prisma.auditLog.updateMany({ where: { userId }, data: { ipAddress: `192.168.1.${20 + i}` } });
  }
}

function printCounts(counts: Record<string, number>): void {
  for (const [table, rows] of Object.entries(counts)) if (rows > 0) say(`  ${table.padEnd(28)} ${rows}`);
}

async function count(): Promise<void> {
  const prisma = new PrismaClient({ log: ["error"] });
  try {
    const { cleared, kept } = await countRows(prisma);
    say("Loading demo data deletes:");
    printCounts(cleared);
    say("and keeps:");
    printCounts(kept);
  } finally {
    await prisma.$disconnect();
  }
}

const commands: Record<string, () => Promise<void>> = { count, load };

async function main(): Promise<void> {
  const reason = refusal(process.env);
  if (reason) throw new Error(`Refused: ${reason}`);
  const command = commands[process.argv[2] ?? ""];
  if (!command) throw new Error("Use: node dist/demo/main.js count|load");
  await command();
}

main().then(
  // The API keeps timers running
  () => process.exit(0),
  (err: unknown) => {
    process.stderr.write(`${err instanceof Error ? (process.env["DEMO_DEBUG"] ? err.stack : err.message) : String(err)}\n`);
    process.exit(1);
  }
);
