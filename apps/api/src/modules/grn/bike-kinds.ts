import type { Prisma } from "@prisma/client";
import { likelyDigits, lookOf, type ReadBike, type SeenBike } from "./document-parser.js";

/**
 * What the shop knows about the models it has received corrects what a photo
 * reader gets wrong. All bikes of one model start their frame and engine numbers
 * the same and share an SKU, and those are what is misread most: the serial
 * numbers, which only the paper knows, are nearly always read right.
 *
 * It also says which cells someone has to look at: only those the readings of
 * the photo disagree on, and what is new to the shop, once for each model.
 * Everything here is for photos; the text of a PDF has nothing to doubt.
 */

/** The part of a frame number that all bikes of one model and year share. Six digits of serial number follow */
const START = 11;

/** How the bikes of one SKU look. Null is what isn't known */
export interface BikeKind {
  start: string;
  version: string | null;
  engine: { prefix: string; digits: number } | null;
  /** Codes of colours → names */
  colors: Map<string, string>;
}

export const FIELDS = ["chassis_number", "engine_number", "model_version", "model_code", "color"] as const;
export type Field = (typeof FIELDS)[number];
type Values = Record<Field, string | null>;

/** A bike as far as it is known: null is a value nobody is sure of */
export interface KnownBike {
  chassis_number: string;
  engine_number: string | null;
  model_version: string | null;
  model_code: string | null;
  color: string | null;
  /** How many bikes are the same but for their serial numbers */
  count?: number;
}

const engineIn = (number: string | null) => {
  const m = /^([A-Z0-9]*[A-Z])-?(\d{5,8})$/.exec(number ?? "");
  return m && { prefix: m[1]!, digits: m[2]!.length };
};

/** The commonest value, and how many have it. */
function most<T>(values: Array<{ value: T; count: number }>): { value: T; count: number; all: number } | null {
  const counts = new Map<T, number>();
  for (const { value, count } of values) counts.set(value, (counts.get(value) ?? 0) + count);
  const [first] = [...counts].sort((a, b) => b[1] - a[1]);
  return first ? { value: first[0], count: first[1], all: values.reduce((sum, v) => sum + v.count, 0) } : null;
}

/** The models of these bikes. An SKU that is another one read wrongly, going by its bikes, is left out. */
export function kindsOf(bikes: KnownBike[]): BikeKind[] {
  const groups = new Map<string, KnownBike[]>();
  for (const bike of bikes) {
    if (!/^[A-HJ-NPR-Z0-9]{11}\d{6}$/.test(bike.chassis_number)) continue;
    const key = `${bike.chassis_number.slice(0, START)} ${bike.model_version ?? ""}`;
    groups.set(key, [...(groups.get(key) ?? []), bike]);
  }
  const sized = [...groups.values()].map((group) => ({ group, size: group.reduce((sum, b) => sum + (b.count ?? 1), 0) }));
  const start = (group: KnownBike[]) => group[0]!.chassis_number.slice(0, START);
  const version = (group: KnownBike[]) => group[0]!.model_version;
  return sized
    .filter(({ group, size }) => {
      const others = sized.filter((o) => o.group !== group && start(o.group) === start(group) && version(o.group));
      const own = version(group);
      if (!own) return others.length === 0;
      return !others.some((o) => o.size > size * 3 && lookOf(version(o.group)!) === lookOf(own));
    })
    .map(({ group }) => {
      const count = (b: KnownBike) => b.count ?? 1;
      const engine = most(group.flatMap((b) => { const e = engineIn(b.engine_number); return e ? [{ value: `${e.prefix} ${e.digits}`, count: count(b) }] : []; }));
      const [prefix, digits] = engine?.value.split(" ") ?? [];
      const codes = new Set(group.flatMap((b) => (b.model_code && b.color ? [b.model_code] : [])));
      return {
        start: start(group),
        version: version(group),
        engine: prefix ? { prefix, digits: Number(digits) } : null,
        colors: new Map([...codes].map((code) => [code, most(group.filter((b) => b.model_code === code && b.color).map((b) => ({ value: b.color!, count: count(b) })))!.value])),
      };
    });
}

/**
 * The models of all bikes the shop has or had. A bike can enter stock as it was
 * read from the paper, though the question about its model was left open. Neither
 * it nor the others of its model on that note teach anything: a start or SKU that
 * was read wrongly would never be asked about again.
 */
export async function kindsInStock(db: Prisma.TransactionClient): Promise<BikeKind[]> {
  // One row for each model, SKU and colour, whatever the number of bikes
  const rows = await db.$queryRaw<Array<{ start: string; version: string | null; code: string | null; color: string | null; engine: string | null; digits: bigint | number | null; count: bigint }>>`
    SELECT LEFT(chassis_number, 11) AS start, model_version AS version, model_code AS code, color,
           REGEXP_REPLACE(engine_number, '-?[0-9]{5,8}$', '') AS engine,
           CHAR_LENGTH(REGEXP_SUBSTR(engine_number, '[0-9]{5,8}$')) AS digits,
           COUNT(*) AS count
    FROM motorcycles
    WHERE CHAR_LENGTH(chassis_number) = 17
      AND NOT EXISTS (
        SELECT 1
        FROM delivery_note_bikes own
        JOIN delivery_note_bikes asked
          ON asked.delivery_note_id = own.delivery_note_id AND LEFT(asked.chassis_number, 11) = LEFT(own.chassis_number, 11)
        WHERE own.motorcycle_id = motorcycles.id
          AND (JSON_CONTAINS(asked.doubtful, '"chassis_number"') OR JSON_CONTAINS(asked.doubtful, '"model_version"'))
      )
    GROUP BY 1, 2, 3, 4, 5, 6`;
  return kindsOf(
    rows.map((r) => ({
      chassis_number: `${r.start}000000`,
      engine_number: r.engine && r.digits ? `${r.engine}-${"0".repeat(Number(r.digits))}` : null,
      model_version: r.version || null,
      model_code: r.code || null,
      color: r.color || null,
      count: Number(r.count),
    }))
  );
}

// ─── Settling what was read ───────────────────────────────────────────────────

/** A value is clear when this part of its readings agree, at every character */
const CLEAR = 0.74;
const MOST = 0.6;

/** Characters a photo reader takes for each other, above all when a line hides their tops */
const CONFUSED = ["0ODQUC", "1ILT7", "2Z", "35SEB8J", "56GS", "8B69", "4AH", "9Y7", "EFRB", "BD", "MWN", "UVL"];
const alikeAt = (a: string, b: string) => a === b || CONFUSED.some((set) => set.includes(a) && set.includes(b));
const alike = (a: string, b: string) => a.length === b.length && [...a].every((c, i) => alikeAt(c, b[i]!));

const whole = (value: string | null | undefined): value is string => !!value;
const common = (values: string[]) => most(values.map((value) => ({ value, count: 1 })));

/** What most readings see at each position, and how many of all readings do at the worst one. */
function byCharacter(readings: string[], length: number): { value: string; share: number; count: number } | null {
  const inStep = readings.filter((r) => r.length === length);
  if (inStep.length === 0) return null;
  let share = 1;
  const value = Array.from({ length }, (_, i) => {
    const top = common(inStep.map((r) => r[i]!))!;
    share = Math.min(share, top.count / readings.length);
    return top.value;
  }).join("");
  return { value, share, count: inStep.length };
}

const isClear = (read: { share: number; count: number } | null, needed: number) => !!read && read.count >= needed && read.share >= CLEAR;

/**
 * Which known text a value is, though it was read otherwise: every character that
 * differs looks like the right one, or some readings saw the right one. Null when
 * none or more than one can be meant.
 */
function meant(read: string, known: string[], readings: string[]): string | null {
  if (known.includes(read)) return read;
  const fits = [...new Set(known)].flatMap((text) => {
    if (text.length !== read.length) return [];
    const wrong = [...text].flatMap((c, i) => (c === read[i] ? [] : [i]));
    const explained = wrong.every(
      (i) => alikeAt(text[i]!, read[i]!) || readings.filter((r) => r[i] === text[i]).length >= Math.max(1, readings.length / 4)
    );
    return explained && wrong.length <= text.length / 2 ? [{ text, wrong: wrong.length }] : [];
  });
  fits.sort((a, b) => a.wrong - b.wrong);
  return fits[0] && fits[0].wrong < (fits[1]?.wrong ?? Infinity) ? fits[0].text : null;
}

/**
 * The serial number in a text that has a character too many or too few, given
 * how frame numbers of a known model start.
 */
function serialAfter(text: string, start: string): string | null {
  // cost[i]: the least that has to be changed to read the start in the first i characters
  let cost = Array.from({ length: text.length + 1 }, (_, i) => i);
  for (const c of start) {
    const next = [cost[0]! + 1];
    for (let i = 1; i <= text.length; i++) {
      const wrong = text[i - 1] === c ? 0 : alikeAt(text[i - 1]!, c) ? 0.3 : 1;
      next.push(Math.min(cost[i - 1]! + wrong, cost[i]! + 1, next[i - 1]! + 1));
    }
    cost = next;
  }
  const at = cost.indexOf(Math.min(...cost));
  const serial = likelyDigits(text.slice(at));
  return cost[at]! <= 3.2 && /^\d{6}$/.test(serial) ? serial : null;
}

/** A bike of a note or a page: what stands there now, and what was seen on the photo */
export interface Settling extends Values {
  chassis_number: string;
  seen: SeenBike[];
  /** Whether the paper has a place for its engine number */
  engineCell?: boolean;
  /** Fields that a person or the bike's label settled */
  settled: ReadonlySet<Field>;
}
export type Settled = Values & { chassis_number: string; doubtful: Field[] };

/** What the settled bikes on a list teach about their models. */
function taughtBy(bikes: Settling[]): BikeKind[] {
  return kindsOf(
    bikes
      .filter((b) => b.settled.has("chassis_number"))
      .map((b) => {
        const sure = (field: Field) => (b.settled.has(field) ? b[field] : null);
        const both = b.settled.has("color") && b.settled.has("model_code");
        return {
          chassis_number: b.chassis_number,
          engine_number: sure("engine_number"),
          model_version: sure("model_version"),
          model_code: both ? b.model_code : null,
          color: both ? b.color : null,
        };
      })
  );
}

/** SKUs as Yamaha writes them: three characters and three digits. Any other was read wrongly. */
const SKU = /^[A-Z][A-Z0-9]{2}\d{3}$/;

/**
 * The values of bikes read from photos, corrected with the models that are
 * known, and which of them are doubtful. Bikes on the list whose fields were
 * settled teach the others of their model, and so do bikes that were read well:
 * what is new to the shop is then asked for one bike of each model only. `cards`
 * are the SKUs with an item card, of which there may be no bikes yet.
 */
export function settleBikes(bikes: Settling[], known: BikeKind[], cards: string[] = []): Settled[] {
  const kinds = [...known, ...taughtBy(bikes)];
  const starts = [...new Set(kinds.map((k) => k.start))];
  const asked = new Set<string>();
  const once = (question: string) => !asked.has(question) && !!asked.add(question);
  /** What stands on the paper at all: a value it doesn't have is not asked for */
  const onPaper = (field: Field) => bikes.some((b) => b.seen.some((s) => s[field]));
  const hasEngines = onPaper("engine_number") || bikes.some((b) => b.engineCell);

  const list = bikes.map((bike) => {
    const out: Settled = { ...bike, doubtful: [] };
    const free = (field: Field) => !bike.settled.has(field);
    const doubt = (...fields: Field[]) => out.doubtful.push(...fields.filter((f) => free(f) && !out.doubtful.includes(f)));
    const seen = (field: Field) => bike.seen.map((s) => s[field]).filter(whole);
    return { bike, out, free, doubt, seen };
  });

  // ── Frame numbers
  /** How frame numbers start of which the start was plainly read somewhere on the list */
  const plain = [
    ...new Set(
      list.flatMap(({ bike, seen }) => {
        const top = common(seen("chassis_number").map((f) => f.slice(0, START)));
        return top && top.count >= 3 && top.count >= top.all * MOST ? [top.value] : bike.settled.has("chassis_number") ? [bike.chassis_number.slice(0, START)] : [];
      })
    ),
  ];
  for (const { bike, out, free, doubt, seen } of list) {
    if (!free("chassis_number")) continue;
    const frames = seen("chassis_number");
    const read = bike.chassis_number.slice(0, START);
    const start = meant(read, starts, frames.map((f) => f.slice(0, START)));
    const texts = bike.seen.flatMap((s) => s.frame_text ?? []);
    const guesses = start ? [start] : starts;
    const again = guesses.flatMap((known) => {
      const serials = texts.flatMap((text) => serialAfter(text, known) ?? []);
      return serials.length > 0 ? [{ known, serials }] : [];
    });
    const only = again.length === 1 ? again[0]! : null;
    const own = start || !only ? frames.map((f) => f.slice(START)) : [];
    const serial = byCharacter([...own, ...(only?.serials ?? [])], 17 - START);
    if (!serial) {
      doubt("chassis_number");
      continue;
    }
    // Something covers the start: it is most likely that of the bike most like it. Someone has to say so
    const covered = !start && !only && !plain.includes(read);
    const same = (other: string) => [...other].filter((c, i) => c === read[i]).length;
    const likely = covered ? [...starts, ...plain].filter((s) => same(s) >= 4).sort((a, b) => same(b) - same(a))[0] : null;
    out.chassis_number = (start ?? only?.known ?? likely ?? read) + serial.value;
    if (!isClear(serial, 3) || (!start && only) || covered) doubt("chassis_number");
  }

  const groups = new Map<string, typeof list>();
  for (const line of list) {
    const start = line.out.chassis_number.slice(0, START);
    groups.set(start, [...(groups.get(start) ?? []), line]);
  }
  for (const [start, group] of groups) {
    const same = kinds.filter((k) => k.start === start);
    const pageOf = (field: Field) => group.flatMap((line) => line.seen(field));

    if (same.length === 0) {
      const first = group.find((line) => line.free("chassis_number"));
      first?.doubt("chassis_number");
    }
    // Bikes that came together have serial numbers that start alike
    for (const [field, part] of [["chassis_number", (n: string) => n.slice(START)], ["engine_number", (n: string) => n.split("-")[1] ?? ""]] as const) {
      const serials = group.map(({ out }) => part(out[field] ?? ""));
      for (const at of [0, 1]) {
        const usual = common(serials.map((s) => s[at]).filter(whole));
        if (!usual || group.length < 4 || usual.count < group.length * 0.7) continue;
        group.forEach(({ doubt }, i) => {
          const own = serials[i]![at];
          if (own && own !== usual.value && alikeAt(own, usual.value)) doubt(field);
        });
      }
    }

    // ── SKU: those the shop knows, and others that are plainly on this page
    const versions = pageOf("model_version");
    const timesOn = (version: string) => versions.filter((v) => v === version).length;
    const ofShop = [...new Set(same.map((k) => k.version).filter(whole))];
    /** Whether nearly all readings of a bike saw it */
    const isPlain = (version: string) =>
      group.some(({ seen }) => {
        const top = common(seen("model_version"));
        return top?.value === version && top.count >= 3 && top.count >= top.all * MOST;
      });
    const ofPage = [...new Set(versions)].filter(
      (v) =>
        !ofShop.includes(v) &&
        SKU.test(v) &&
        (ofShop.length > 0 ? isPlain(v) : timesOn(v) >= 2) &&
        !ofShop.some((k) => alike(k, v) && (timesOn(k) * 2 >= timesOn(v) || lettersForDigits(v, k)))
    );
    // Two that look alike are one, read in two ways
    const ofNew = ofPage.filter((v) => !ofPage.some((o) => o !== v && alike(o, v) && (timesOn(o) > timesOn(v) || (timesOn(o) === timesOn(v) && o < v))));
    const ofCards = ofShop.length > 0 ? [] : cards.filter((c) => versions.some((v) => alike(v, c)));
    const candidates = [...ofShop, ...ofCards, ...ofNew.filter((v) => !ofCards.some((c) => alike(c, v)))];
    const isKnown = (version: string) => ofShop.includes(version) || (ofCards.includes(version) && timesOn(version) >= 3);
    for (const { bike, out, free, doubt, seen } of group) {
      if (!free("model_version")) continue;
      const readings = seen("model_version");
      const top = common(readings);
      const read = top?.value ?? bike.model_version;
      const match = read ? meant(read, candidates, readings) : null;
      const likeliest = common(versions.filter((v) => candidates.includes(v)))?.value;
      const other = !match && top && SKU.test(top.value) && top.count >= 3 && top.count >= readings.length * MOST;
      if (match) out.model_version = match;
      else if (other || candidates.length === 0) out.model_version = read;
      else {
        out.model_version = candidates.length === 1 ? candidates[0]! : (likeliest ?? read);
        if (candidates.length > 1 || (ofShop.length > 0 && !likeliest)) doubt("model_version");
      }
      if (!out.model_version) {
        if (onPaper("model_version")) doubt("model_version");
      } else if (!isKnown(out.model_version) && once(`version ${start} ${out.model_version}`)) doubt("model_version");
    }

    // ── Engine number: its first part belongs to the model
    const ofEngine = same.find((k) => k.engine && group.some(({ out }) => out.model_version === k.version))?.engine ?? same.find((k) => k.engine)?.engine;
    const split = (engine: string) => { const [prefix, serial] = engine.split("-"); return prefix && serial ? [{ prefix, serial }] : []; };
    const onPage = pageOf("engine_number").flatMap(split);
    const long = common(onPage.map((e) => String(e.prefix.length)));
    const digits = common(onPage.map((e) => String(e.serial.length)));
    const prefix = long && byCharacter(onPage.map((e) => e.prefix), Number(long.value))?.value;
    const engine = ofEngine ?? (prefix && digits ? { prefix: prefix.replace(/^([EG])[SJB8]/, "$13"), digits: Number(digits.value) } : null);
    for (const { bike, out, free, doubt, seen } of group) {
      if (!free("engine_number")) continue;
      const parts = seen("engine_number").flatMap(split);
      const own = common(parts.map((e) => e.prefix));
      const differs = (a: string, b: string) => (a.length === b.length ? [...a].filter((c, i) => !alikeAt(c, b[i]!)).length : 9);
      // Nearly all readings of this bike saw another engine: then it may have one
      const other = engine && own && own.count >= 3 && own.count >= parts.length * MOST && differs(own.value, engine.prefix) > 1;
      const serial = engine && byCharacter(parts.map((e) => e.serial), engine.digits);
      if (!engine || !serial) {
        out.engine_number = bike.engine_number || null;
        if (hasEngines) doubt("engine_number");
        continue;
      }
      out.engine_number = `${other ? own.value : engine.prefix}-${serial.value}`;
      if (other || !isClear(serial, 2)) doubt("engine_number");
      else if (!ofEngine && once(`engine ${start}`)) doubt("engine_number");
    }

    // ── Colour, and its code
    const colors = new Map(same.flatMap((k) => [...k.colors]));
    const pairs = group.flatMap(({ bike }) => bike.seen.flatMap((s) => (isCode(s.model_code) && s.color ? [`${s.model_code} ${s.color}`] : [])));
    const best = [...new Set(pairs)].map((pair) => ({ pair, count: pairs.filter((p) => p === pair).length })).sort((a, b) => b.count - a.count);
    for (const { pair, count } of best) {
      const [code, color] = pair.split(" ") as [string, string];
      if (count >= 3 && !colors.has(code) && ![...colors].some(([c, name]) => name === color && alike(c, code))) colors.set(code, color);
    }
    for (const { bike, out, free, doubt, seen } of group) {
      if (!free("color") && !free("model_code")) continue;
      const codes = free("model_code") ? seen("model_code").filter(isCode) : bike.model_code ? [bike.model_code] : [];
      const names = free("color") ? seen("color") : bike.color ? [bike.color] : [];
      const code = common(codes);
      const name = common(names);
      const agreed = (top: typeof code, needed: number) => !!top && top.count >= needed && top.count >= top.all * MOST;
      const settledCode = !free("model_code");
      const named = code && colors.get(code.value);
      const coded = name ? [...colors].filter(([, color]) => color === name.value).map(([c]) => c) : [];
      const set = (model_code: string | null, color: string | null) => {
        if (free("model_code")) out.model_code = model_code;
        if (free("color")) out.color = color;
      };
      if (code && named && (!name || name.value === named)) {
        // They confirm each other, or the name got lost
        set(code.value, named);
        if (!name && !agreed(code, 2)) doubt("color");
      } else if (code && name && agreed(code, 3) && agreed(name, 3)) {
        // Both plain: the shop may write a colour otherwise than the paper does
        set(code.value, name.value);
      } else if (name && coded.length === 1 && !settledCode && !(named && agreed(code, 2))) {
        // The code got lost, or is one that nobody knows
        set(coded[0]!, name.value);
        if (!agreed(name, 2)) doubt("color");
        if (code && agreed(code, 3) && !alike(code.value, coded[0]!)) {
          out.model_code = code.value;
          doubt("model_code");
        }
      } else {
        set(code?.value ?? null, name?.value ?? null);
        if (code ? !agreed(code, 3) : onPaper("model_code") && bike.seen.length > 0) doubt("model_code");
        if (onPaper("color") && (named || !agreed(name, 2))) doubt("color");
      }
    }
  }
  // No two bikes have the same number: one of them was read wrongly
  for (const field of ["chassis_number", "engine_number"] as const) {
    for (const { out, doubt } of list) {
      if (out[field] && list.some((other) => other.out !== out && other.out[field] === out[field])) doubt(field);
    }
  }
  return list.map(({ out }) => ({ ...out, doubtful: FIELDS.filter((f) => out.doubtful.includes(f)) }));
}

/** Whether a code differs from a known one only by letters where that has the digits they look like: TSG300 for TS6300 */
const lettersForDigits = (read: string, known: string) => [...known].every((c, i) => c === read[i] || (/\d/.test(c) && /[A-Z]/.test(read[i]!)));

/** The code of a colour as Yamaha writes it */
const isCode = (code: string | null): code is string => /^\d{3}[A-Z]$/.test(code ?? "");

/** Bikes just read from a photo or PDF, corrected with what the shop knows. `check` is what someone has to look at. */
export function settleRead<B extends ReadBike>(bikes: B[], kinds: BikeKind[], cards: string[] = []): B[] {
  if (!bikes.some((b) => b.seen)) return bikes;
  const settled = settleBikes(
    bikes.map(({ seen = [], place, chassis_number, engine_number, model_version, model_code, color }) => ({
      chassis_number, engine_number, model_version, model_code, color, seen, engineCell: !!place?.engine_number, settled: new Set<Field>(),
    })),
    kinds,
    cards
  );
  return bikes.map((bike, i) => {
    const { doubtful, chassis_number, engine_number, model_version, model_code, color } = settled[i]!;
    const others = bike.check.filter((c) => !(FIELDS as readonly string[]).includes(c));
    return { ...bike, chassis_number, engine_number: engine_number ?? "", model_version, model_code, color, check: [...doubtful, ...others] };
  });
}
