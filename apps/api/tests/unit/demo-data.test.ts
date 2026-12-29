import { Prisma } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  addMonths,
  dayOf,
  installClock,
  minutesOf,
  momentOf,
  setClock,
  uninstallClock,
} from "../../src/demo/clock";
import { denominationsOf } from "../../src/demo/closing";
import { refusal } from "../../src/demo/guard";
import { People, invalidId } from "../../src/demo/people";
import { Random } from "../../src/demo/random";
import { spanFrom } from "../../src/demo/replay";
import { stampArgs } from "../../src/demo/stamps";
import { CLEARED_TABLES, KEPT_TABLES } from "../../src/demo/tables";
import { MODELS, Factory } from "../../src/demo/catalog";
import { idCardChecksumOk } from "../../src/modules/contract-import/values";
import { lineCredentials } from "../../src/modules/line/line-credentials";

describe("where demo data may be loaded", () => {
  const dev = {
    DEMO_DATA_TARGET: "dev",
    CORS_ORIGIN: "https://shop-dev.example.com",
    DATABASE_URL: "mysql://user:secret@db:3306/csyfinproj",
  };

  it("accepts the dev instance and a developer's machine", () => {
    expect(refusal(dev)).toBeNull();
    expect(refusal({ ...dev, CORS_ORIGIN: "https://dev.example.com" })).toBeNull();
    expect(
      refusal({ ...dev, CORS_ORIGIN: "http://localhost:3000", DATABASE_URL: "mysql://root@127.0.0.1:3307/x" })
    ).toBeNull();
  });

  it.each([
    ["nobody said dev", { DEMO_DATA_TARGET: undefined }],
    ["the live site", { CORS_ORIGIN: "https://app.example.com" }],
    ["a name that only begins like dev", { CORS_ORIGIN: "https://devices.example.com" }],
    ["one live address among several", { CORS_ORIGIN: "https://dev.example.com,https://app.example.com" }],
    ["no address at all", { CORS_ORIGIN: "" }],
    ["a shared database server", { DATABASE_URL: "mysql://user:secret@managed.example.com:25060/csyfinproj" }],
    ["no database", { DATABASE_URL: undefined }],
  ])("refuses: %s", (_, change) => {
    expect(refusal({ ...dev, ...change })).not.toBeNull();
  });
});

describe("tables", () => {
  it("knows of every table whether it is kept or cleared", () => {
    const tables = Prisma.dmmf.datamodel.models.map((m) => m.dbName ?? m.name);
    expect([...KEPT_TABLES, ...CLEARED_TABLES].filter((t) => t !== "_prisma_migrations").sort()).toEqual(tables.sort());
  });

  it("keeps accounts, rights and settings", () => {
    expect(CLEARED_TABLES).not.toContain("users");
    expect(CLEARED_TABLES).not.toContain("system_settings");
    expect(CLEARED_TABLES).not.toContain("role_permissions");
  });
});

describe("the simulated clock", () => {
  afterEach(uninstallClock);

  it("moves new Date() and Date.now(), and leaves given dates alone", () => {
    installClock();
    setClock(momentOf("2026-10-05", 9 * 60));
    expect(new Date().toISOString().slice(0, 16)).toBe("2026-10-05T02:00");
    expect(dayOf(Date.now())).toBe("2026-10-05");
    expect(Math.floor(minutesOf(Date.now()))).toBe(540);
    expect(new Date("2020-01-02T03:04:05Z").getTime()).toBe(Date.UTC(2020, 0, 2, 3, 4, 5));
    expect(new Date()).toBeInstanceOf(Date);
  });

  it("survives packages that write their own Date.now", () => {
    installClock();
    setClock(momentOf("2026-10-05", 9 * 60));
    Date.now = Date.now || (() => 0);
    expect(dayOf(Date.now())).toBe("2026-10-05");
  });

  it("goes back to the real time", () => {
    const real = Date;
    installClock();
    setClock(0);
    uninstallClock();
    expect(Date).toBe(real);
    expect(Date.now()).toBeGreaterThan(Date.UTC(2026, 0, 1));
  });

  it("counts months like a contract does", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonths("2026-12-26", -2)).toBe("2026-10-26");
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28");
  });
});

describe("the period", () => {
  const at = (day: string, hour: number) => spanFrom(momentOf(day, hour * 60));

  it("covers two whole months and the one under way", () => {
    expect(at("2026-12-26", 14)).toEqual({ setup: "2026-09-30", start: "2026-10-01", end: "2026-12-26" });
  });

  it("ends yesterday when today has hardly begun", () => {
    expect(at("2026-12-26", 9).end).toBe("2026-12-25");
    expect(at("2027-01-01", 9)).toEqual({ setup: "2026-09-30", start: "2026-10-01", end: "2026-12-31" });
  });

  it("does not set up on a Sunday", () => {
    // 31 January 2027 is one
    expect(at("2027-04-10", 14)).toMatchObject({ setup: "2027-01-30", start: "2027-02-01" });
  });
});

describe("timestamps", () => {
  const now = new Date("2026-10-05T02:00:00.000Z");

  it("fills in what the database engine would take from its own clock", () => {
    expect(stampArgs("Customer", "create", { data: { name: "a" } }, now)).toEqual({
      data: { name: "a", createdAt: now, updatedAt: now },
    });
    expect(stampArgs("Customer", "updateMany", { where: {}, data: { name: "b" } }, now)).toEqual({
      where: {},
      data: { name: "b", updatedAt: now },
    });
  });

  it("reaches rows written together with another, and keeps what is given", () => {
    const given = new Date(0);
    const { data } = stampArgs(
      "Contract",
      "create",
      { data: { createdAt: given, contractParties: { create: [{ role: "buyer" }] } } },
      now
    ) as { data: { createdAt: Date; contractParties: { create: Array<Record<string, unknown>> } } };
    expect(data.createdAt).toBe(given);
    expect(data.contractParties.create[0]).toEqual({ role: "buyer", createdAt: now, updatedAt: now });
  });

  it("leaves reading alone", () => {
    const args = { where: { id: "1" } };
    expect(stampArgs("Customer", "findUnique", args, now)).toBe(args);
  });
});

describe("invented people and bikes", () => {
  it("have ID numbers nobody can hold and phones nobody can answer", () => {
    const people = new People(new Random(1));
    const all = Array.from({ length: 200 }, () => people.next());
    for (const person of all) {
      expect(person.id_card_number).toMatch(/^\d{13}$/);
      expect(idCardChecksumOk(person.id_card_number)).toBe(false);
      expect(person.phone).toMatch(/^01\d{8}$/);
    }
    expect(new Set(all.map((p) => p.name)).size).toBe(200);
    expect(idCardChecksumOk(people.taxId())).toBe(false);
    expect(invalidId("110000000000")).toHaveLength(13);
  });

  it("never take the name or number of a customer who stays", () => {
    const first = new People(new Random(3)).next();
    const people = new People(new Random(3));
    people.avoid([first.name, first.phone, first.id_card_number, null]);
    const next = Array.from({ length: 50 }, () => people.next());
    expect(next.some((p) => p.name === first.name || p.phone === first.phone || p.id_card_number === first.id_card_number)).toBe(false);
  });

  it("have frame numbers a scan accepts", () => {
    const factory = new Factory(new Random(2));
    for (const model of MODELS) expect(factory.make(model, 2026).chassis).toMatch(/^[A-HJ-NPR-Z0-9]{11}\d{6}$/);
  });
});

describe("notes and coins", () => {
  it.each([5000, 12_345, 987.5, 43_210.75, 0])("add up to %d", (amount) => {
    const total = Object.entries(denominationsOf(amount)!).reduce((sum, [note, pieces]) => sum + Number(note) * pieces, 0);
    expect(total).toBe(amount);
  });

  it("are left out for odd satang", () => {
    expect(denominationsOf(10.1)).toBeNull();
  });
});

describe("the invented business", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("never uses the shop's LINE account, wherever its token comes from", async () => {
    vi.stubEnv("NODE_ENV", "demo");
    vi.stubEnv("LINE_CHANNEL_ACCESS_TOKEN", "made-up-token");
    // Answers without asking the database, which has the one that the shop saved
    expect(await lineCredentials()).toEqual({ source: "none", savedAt: null, token: null, secret: null });
  });
});
