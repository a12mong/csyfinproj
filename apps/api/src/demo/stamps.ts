import { Prisma, PrismaClient } from "@prisma/client";

/**
 * `@default(now())` and `@updatedAt` are filled in by Prisma's engine, which reads
 * the clock of the machine and knows nothing of the simulated one. This client
 * writes them out itself, so a row made on a simulated day also says so.
 */

type Data = Record<string, unknown>;

interface Stamped {
  /** Fields with @default(now()) */
  created: string[];
  /** Fields with @updatedAt */
  updated: string[];
  /** Relation fields and the model they lead to */
  relations: Map<string, string>;
}

const isNow = (value: unknown) =>
  typeof value === "object" && value !== null && (value as { name?: unknown }).name === "now";

const MODELS = new Map<string, Stamped>(
  Prisma.dmmf.datamodel.models.map((model) => [
    model.name,
    {
      created: model.fields.filter((f) => isNow(f.default)).map((f) => f.name),
      updated: model.fields.filter((f) => f.isUpdatedAt).map((f) => f.name),
      relations: new Map(model.fields.filter((f) => f.kind === "object").map((f) => [f.name, f.type])),
    },
  ])
);

const each = (value: unknown, change: (item: Data) => Data): unknown =>
  Array.isArray(value) ? value.map((v) => change(v as Data)) : change(value as Data);

function stampFields(data: Data, fields: string[], now: Date): Data {
  const missing = fields.filter((f) => data[f] === undefined);
  return missing.length === 0 ? data : { ...data, ...Object.fromEntries(missing.map((f) => [f, now])) };
}

/** Writes inside a relation field: { create }, { createMany: { data } }, { update: { where, data } }, … */
function stampNested(model: string, writes: Data, now: Date): Data {
  const out = { ...writes };
  if (out["create"]) out["create"] = each(out["create"], (d) => stampCreate(model, d, now));
  if (out["createMany"]) {
    const many = out["createMany"] as Data;
    out["createMany"] = { ...many, data: each(many["data"], (d) => stampCreate(model, d, now)) };
  }
  if (out["connectOrCreate"]) {
    out["connectOrCreate"] = each(out["connectOrCreate"], (d) => ({
      ...d,
      create: stampCreate(model, d["create"] as Data, now),
    }));
  }
  for (const key of ["update", "updateMany"]) {
    if (!out[key]) continue;
    out[key] = each(out[key], (d) =>
      "data" in d ? { ...d, data: stampUpdate(model, d["data"] as Data, now) } : stampUpdate(model, d, now)
    );
  }
  if (out["upsert"]) out["upsert"] = each(out["upsert"], (d) => stampUpsert(model, d, now));
  return out;
}

function stampRelations(model: string, data: Data, now: Date): Data {
  const { relations } = MODELS.get(model)!;
  const out = { ...data };
  for (const [field, target] of relations) {
    if (out[field] && typeof out[field] === "object") out[field] = stampNested(target, out[field] as Data, now);
  }
  return out;
}

export function stampCreate(model: string, data: Data, now: Date): Data {
  const { created, updated } = MODELS.get(model)!;
  return stampRelations(model, stampFields(data, [...created, ...updated], now), now);
}

export function stampUpdate(model: string, data: Data, now: Date): Data {
  return stampRelations(model, stampFields(data, MODELS.get(model)!.updated, now), now);
}

function stampUpsert(model: string, args: Data, now: Date): Data {
  return {
    ...args,
    create: stampCreate(model, args["create"] as Data, now),
    update: stampUpdate(model, args["update"] as Data, now),
  };
}

export function stampArgs(model: string, operation: string, args: Data, now: Date): Data {
  switch (operation) {
    case "create":
    case "createMany":
      return { ...args, data: each(args["data"], (d) => stampCreate(model, d, now)) };
    case "update":
    case "updateMany":
      return { ...args, data: stampUpdate(model, args["data"] as Data, now) };
    case "upsert":
      return stampUpsert(model, args, now);
    default:
      return args;
  }
}

export function stampingClient(): PrismaClient {
  return new PrismaClient({ log: ["error"] }).$extends({
    query: {
      $allModels: {
        $allOperations: ({ model, operation, args, query }) =>
          query(stampArgs(model, operation, (args ?? {}) as Data, new Date()) as typeof args),
      },
    },
  }) as unknown as PrismaClient;
}
