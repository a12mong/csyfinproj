import type { Api, Staff } from "./api.js";
import { Factory, type Bike } from "./catalog.js";
import { addDays, dayOf, isSunday, minutesOf, momentOf, realNow, setClock } from "./clock.js";
import { slip } from "./images.js";
import { People } from "./people.js";
import { Random } from "./random.js";

export interface Team {
  /** Owner: everything */
  admin: Staff;
  /** Approves what the others record */
  manager: Staff;
  /** At the counter */
  clerk: Staff;
}

export interface Span {
  /** Paper contracts and the first stock go in on this day */
  setup: string;
  /** First day of the month the shop starts to work with the system */
  start: string;
  /** The day of the demo, still under way */
  end: string;
}

export interface StockBike extends Bike {
  id: string;
  price: number;
  /** Its engine number is known, so it can be sold */
  ready: boolean;
  /** Held for a customer */
  reserved: boolean;
}

export interface Installment {
  id: string;
  number: number;
  due: string;
  amount: number;
  paid: number;
}

/** How a customer pays */
export type Habit = "good" | "late" | "partial" | "skips" | "stops" | "settles";

export interface Contract {
  id: string;
  customerId: string;
  habit: Habit;
  installments: Installment[];
  /** `stops`: nothing comes from this installment on */
  stopsAt?: number;
  /** `settles`: pays all that is left on this day */
  settlesOn?: string;
}

interface Job {
  minutes: number;
  run: () => Promise<void>;
}

const OPENS = 8 * 60 + 30;
const CLOSES = 18 * 60 + 30;

/** The shop while its history is replayed: who works there, what it has, and what is still to happen. */
export class Shop {
  readonly people: People;
  readonly factory: Factory;
  /** The simulated day */
  today = "";
  bikes: StockBike[] = [];
  contracts: Contract[] = [];
  /** The newest receipt for an installment */
  lastReceipt: { id: string; batch: string; day: string } | null = null;
  /** Payments (by batch) the manager will refuse, and why */
  readonly refuse = new Map<string, { reason: string; again: () => void }>();
  private readonly jobs = new Map<string, Job[]>();

  constructor(
    readonly api: Api,
    readonly team: Team,
    readonly span: Span,
    /** Some customers get their messages on LINE while the history is made. Nothing is sent, see main.ts */
    readonly linkToLine: (customerIds: string[]) => Promise<void>,
    readonly random = new Random(20_260_115)
  ) {
    this.people = new People(random);
    this.factory = new Factory(random);
  }

  // ─── Days ───────────────────────────────────────────────────────────────────

  /** Closed on Sundays, except on the day of the demo */
  isOpen(day: string): boolean {
    return !isSunday(day) || day === this.span.end;
  }

  /** The day itself, or the next one the shop is open */
  openDay(day: string): string {
    return this.isOpen(day) ? day : addDays(day, 1);
  }

  /** Every day the shop is open in the period, first to last */
  openDays(from = this.span.start, to = this.span.end): string[] {
    const days: string[] = [];
    for (let day = from; day <= to; day = addDays(day, 1)) if (this.isOpen(day)) days.push(day);
    return days;
  }

  /** Let something happen on a day. What would come after the last day simply has not happened yet. */
  plan(day: string, minutes: number, run: () => Promise<void>): void {
    const open = this.openDay(day);
    if (open > this.span.end) return;
    if (open < this.today) throw new Error(`Planned for ${open}, but it is ${this.today} already`);
    const jobs = this.jobs.get(open) ?? [];
    jobs.push({ minutes, run });
    this.jobs.set(open, jobs);
  }

  /** Some time during opening hours */
  hour(from = 9, to = 16.5): number {
    return Math.round((from + this.random.next() * (to - from)) * 60);
  }

  /** The last day is only as long as it has lasted so far. */
  private timeOf(day: string, minutes: number): number {
    if (day !== dayOf(realNow())) return momentOf(day, minutes);
    const lasted = Math.min(minutesOf(realNow()) - 3, CLOSES);
    const share = (Math.min(minutes, CLOSES) - OPENS) / (CLOSES - OPENS);
    return momentOf(day, OPENS + Math.max(0, share) * (lasted - OPENS));
  }

  /** Never back in time: what was done first must stay first */
  private goTo(time: number): void {
    setClock(Math.max(time, Date.now() + 1_000));
  }

  /** Time passes between two steps of the same piece of work. */
  wait(minutes: number): void {
    if (this.today !== dayOf(realNow())) this.goTo(Date.now() + minutes * 60_000);
  }

  async runDay(day: string): Promise<void> {
    this.today = day;
    setClock(this.timeOf(day, OPENS));
    for (;;) {
      const jobs = this.jobs.get(day) ?? [];
      if (jobs.length === 0) return;
      jobs.sort((a, b) => a.minutes - b.minutes);
      const job = jobs.shift()!;
      this.goTo(this.timeOf(day, job.minutes));
      await job.run();
    }
  }

  // ─── People ─────────────────────────────────────────────────────────────────

  /** Who does it: `usually`, or the next one up who has the right. */
  who(right: string, usually: Staff): Staff {
    const { clerk, manager, admin } = this.team;
    return [usually, clerk, manager, admin].find((s) => s.can[right]) ?? admin;
  }

  /** Someone with the right who did not record it themselves */
  approver(right: string, recordedBy: string | null): Staff {
    const { manager, admin } = this.team;
    return manager.can[right] && manager.id !== recordedBy ? manager : admin;
  }

  /** At the counter it is mostly the clerk, now and then the manager. */
  counter(right: string): Staff {
    return this.who(right, this.random.chance(0.86) ? this.team.clerk : this.team.manager);
  }

  // ─── Money ──────────────────────────────────────────────────────────────────

  async slipOf(amount: number) {
    return { field: "slip_image", image: await slip(amount) };
  }

  /** Bikes on the floor that can be sold */
  forSale(): StockBike[] {
    return this.bikes.filter((b) => b.ready && !b.reserved);
  }
}
