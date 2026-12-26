import { round2, sumMoney, toNum } from "@/lib/format";
import type { CommissionState } from "@/lib/commission";
import type { Deposit } from "@/lib/sales";

export type SaleKind = "cash" | "finance_company" | "installment" | "wholesale";
export type BillingOption = "pay_separately" | "included_in_finance" | "free_gift";

export const KINDS: Record<SaleKind, { label: string; short: string }> = {
  cash: { label: "ขายสด", short: "ขายสด" },
  finance_company: { label: "ผ่านไฟแนนซ์", short: "ไฟแนนซ์" },
  installment: { label: "ผ่อนกับร้าน", short: "ผ่อน" },
  wholesale: { label: "ขายส่ง", short: "ขายส่ง" },
};

export interface ChosenAddon {
  id: string;
  name: string;
  price: number;
  option: BillingOption;
}

/** What is typed into the form: text, as the inputs hold it */
export interface Prices {
  price: string;
  discount: string;
  down: string;
  commission: string;
  transferFee: string;
}

/** Take from the deposits in their order, each up to what it still holds and what is left to pay. */
export function takeDeposits(deposits: Deposit[], due: number): Array<{ deposit: Deposit; amount: number }> {
  let left = due;
  return deposits.map((deposit) => {
    const amount = Math.max(0, Math.min(deposit.balance, left));
    left = round2(left - amount);
    return { deposit, amount };
  });
}

/** Everything the totals box shows for one motorcycle. The API works out the same when it saves. */
export function saleFigures(
  kind: Exclude<SaleKind, "wholesale">,
  prices: Prices,
  addons: ChosenAddon[],
  deposits: Deposit[],
  commissionState: CommissionState
) {
  const price = toNum(prices.price);
  const discount = toNum(prices.discount);
  const net = Math.max(0, round2(price - discount));
  // Cash is paid in full: there is no down payment to choose
  const down = kind === "cash" ? net : toNum(prices.down);
  const separately = addons.filter((a) => a.option === "pay_separately");
  const financed = addons.filter((a) => a.option === "included_in_finance");
  const uses = takeDeposits(deposits, Math.min(down, net));
  const fromDeposits = sumMoney(uses, (u) => u.amount);
  const transferFee = toNum(prices.transferFee);
  const commission = kind === "finance_company" && commissionState === "known" ? toNum(prices.commission) : 0;
  const financeAmount = Math.max(0, round2(net - down + sumMoney(financed, (a) => a.price)));
  return {
    price,
    discount,
    net,
    down,
    separately,
    uses,
    fromDeposits,
    transferFee,
    /** New money from the customer on the day */
    today: round2(down - fromDeposits + sumMoney(separately, (a) => a.price) + transferFee),
    /** Owed on installments, or sent by the finance company */
    financeAmount,
    commission,
    commissionAwaited: kind === "finance_company" && commissionState === "awaited",
    /** What the sale earns the shop, without the money it only holds */
    income: round2(net + sumMoney([...separately, ...financed], (a) => a.price) + commission),
  };
}

export interface WholesaleLine {
  id: string;
  price: string;
}

export function wholesaleFigures(lines: WholesaleLine[], deposits: Deposit[], paidNow: string) {
  const total = sumMoney(lines, (l) => l.price);
  const uses = takeDeposits(deposits, total);
  const fromDeposits = sumMoney(uses, (u) => u.amount);
  const today = toNum(paidNow);
  return { total, uses, fromDeposits, today, left: round2(total - fromDeposits - today) };
}
