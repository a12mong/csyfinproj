import type { PrismaClient, User } from "@prisma/client";
import { planAdjustments } from "./adjusting.js";
import type { Api, Staff } from "./api.js";
import { planDays, planVoidedReceipt } from "./closing.js";
import { addDays, addMonths, dayOf, isSunday, minutesOf } from "./clock.js";
import { planDeposits } from "./deposits.js";
import { planDefaults, planReminders } from "./installments.js";
import { planOpenReceiving, planReceiving } from "./receiving.js";
import { planSales } from "./selling.js";
import { planSetup } from "./setup.js";
import { Shop, type Span, type Team } from "./shop.js";
import { planWholesale } from "./wholesale.js";

/**
 * Two whole months and the one under way. The demo day is today, or yesterday
 * when the shop has hardly opened yet: a day needs some hours for its work.
 */
export function spanFrom(now: number): Span {
  const today = dayOf(now);
  const end = minutesOf(now) >= 11 * 60 ? today : addDays(today, -1);
  const start = `${addMonths(`${end.slice(0, 7)}-01`, -2)}`;
  const eve = addDays(start, -1);
  return { setup: isSunday(eve) ? addDays(eve, -1) : eve, start, end };
}

/** The accounts the shop uses on dev: the owner, the manager and someone at the counter. */
export async function findTeam(prisma: PrismaClient, rightsOf: (user: User) => Promise<Staff["can"]>): Promise<Team> {
  const find = async (username: string): Promise<Staff> => {
    const user = await prisma.user.findUnique({ where: { username } });
    if (!user?.active) throw new Error(`There is no active account "${username}"`);
    return {
      id: user.id,
      username,
      email: user.email,
      role: user.role,
      tokenVersion: user.tokenVersion,
      can: await rightsOf(user),
    };
  };
  const team = { admin: await find("admin"), manager: await find("staff1"), clerk: await find("staff2") };
  if (team.admin.role !== "admin") throw new Error("The account \"admin\" is not an administrator");
  return team;
}

interface Options {
  linkToLine: Shop["linkToLine"];
  /** Names and numbers of the customers who stay */
  taken: Array<string | null>;
  onDay: (day: string) => void;
}

export async function replay(api: Api, team: Team, span: Span, { linkToLine, taken, onDay }: Options): Promise<Shop> {
  const shop = new Shop(api, team, span, linkToLine);
  shop.people.avoid(taken);
  planSetup(shop);
  planDays(shop);
  planReceiving(shop);
  planOpenReceiving(shop);
  planSales(shop);
  planWholesale(shop);
  planDeposits(shop);
  planReminders(shop);
  planDefaults(shop);
  planVoidedReceipt(shop);
  planAdjustments(shop);

  await shop.runDay(span.setup);
  for (const day of shop.openDays()) {
    await shop.runDay(day);
    onDay(day);
  }
  return shop;
}
