/**
 * The clock of the demo loader. The API runs in this process while months of shop
 * work are replayed, and must believe that each step happens on its own day.
 */
const RealDate = globalThis.Date;
/** Held on to, since some packages write `Date.now = Date.now || …` */
const systemNow = RealDate.now;

/** Simulated time minus real time */
let offset = 0;

export const realNow = (): number => systemNow();
const now = (): number => systemNow() + offset;

/** From here on `new Date()` and `Date.now()` give the simulated time, everywhere in this process. */
export function installClock(): void {
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length === 0 ? [now()] : args, newTarget) as object,
    apply: () => new RealDate(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
    set: (target, key, value) => key === "now" || Reflect.set(target, key, value),
  });
}

export function uninstallClock(): void {
  globalThis.Date = RealDate;
  offset = 0;
}

/** Set the clock. It runs on from there at normal speed. */
export function setClock(to: number): void {
  offset = to - systemNow();
}

// ─── Days of the shop ─────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const BANGKOK_MS = 7 * 3_600_000;

/** YYYY-MM-DD in Thailand */
export const dayOf = (time: number): string => new RealDate(time + BANGKOK_MS).toISOString().slice(0, 10);
export const addDays = (day: string, days: number): string =>
  new RealDate(RealDate.parse(day) + days * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number =>
  Math.round((RealDate.parse(to) - RealDate.parse(from)) / DAY_MS);
export const isSunday = (day: string): boolean => new RealDate(day).getUTCDay() === 0;
export const isSaturday = (day: string): boolean => new RealDate(day).getUTCDay() === 6;

/** The same day of the month, n months later (or earlier), or the last day of a shorter month */
export function addMonths(day: string, months: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const last = new RealDate(RealDate.UTC(y, m + months, 0)).getUTCDate();
  return new RealDate(RealDate.UTC(y, m - 1 + months, Math.min(d, last))).toISOString().slice(0, 10);
}

/** A moment of a day in Thailand; `minutes` since midnight */
export const momentOf = (day: string, minutes: number): number =>
  RealDate.parse(`${day}T00:00:00.000+07:00`) + Math.round(minutes * 60_000);
/** Minutes since midnight in Thailand */
export const minutesOf = (time: number): number => ((time + BANGKOK_MS) % DAY_MS) / 60_000;
