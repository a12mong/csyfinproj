import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { factories } from "../factories";
import { todayIso } from "../helpers";
import { testPrisma as prisma } from "../setup";
import { bikes, openShop, type Shop } from "./shop";

let shop: Shop;
beforeEach(async () => {
  shop = await openShop();
});
afterEach(() => prisma.systemSetting.deleteMany({ where: { key: "date_format" } }));

/** One of every paper, and the reports */
async function everyPaper(): Promise<Record<string, string>> {
  const customer = await factories.createCustomer();
  const [cash, credit] = await bikes(2);
  const { data: sale } = await shop.staff.done("POST", "/sales", {
    invoice_customer_id: customer.id,
    buyer_customer_id: customer.id,
    motorcycle_id: cash!.id,
    total_price: 50000,
    payment_method: "cash",
    issue_receipt: true,
  });
  await shop.approveAll({ sale_id: sale.id });
  const invoice = await prisma.taxInvoice.findFirstOrThrow({ where: { saleId: sale.id } });
  const { data: bill } = await shop.staff.done("POST", "/wholesale-bills", {
    customer_id: customer.id,
    motorcycles: [{ id: credit!.id, price: 40000 }],
  });
  const { contract } = await factories.createContractDeal(shop.admin.token);
  const day = todayIso();
  const reports = "stock_movement,stock_on_hand,sales_vat,purchase_vat,daily_cash_flow,customer_deposits";
  return {
    receipt: `/receipts/${sale.receipt.id}/print`,
    "tax invoice": `/payments/invoices/${invoice.id}/print`,
    "wholesale bill": `/wholesale-bills/${bill.id}/print`,
    "contract cover": `/contracts/${contract.id}/print/cover`,
    contract: `/contracts/${contract.id}/print/full`,
    "reports of a day": `/reports/print?reports=${reports}&from=${day}&to=${day}`,
    "reports of a month": `/reports/print?reports=${reports}&from=${day.slice(0, 8)}01&to=${day}`,
  };
}

/** The years of all dates on a page: 20/07/2026 and กรกฎาคม 2026 */
const yearsOn = (html: string) =>
  [...html.matchAll(/\d\d\/\d\d\/(\d{4})|(?:คม|ยน|พันธ์) (\d{4})/g)].map((m) => Number(m[1] ?? m[2]));

describe("Dates on papers", () => {
  it("are days without a time, with the year chosen in the settings: CE until someone picks พ.ศ.", async () => {
    const papers = await everyPaper();
    const check = async (from: number) => {
      for (const [name, path] of Object.entries(papers)) {
        const { status, html } = await shop.admin.page(path);
        expect(status, name).toBe(200);
        const years = yearsOn(html);
        expect(years.length, name).toBeGreaterThan(0);
        // Installments run into next year; nothing is from the other calendar
        expect(years.filter((y) => y < from || y > from + 2), name).toEqual([]);
        // A day, never the time with it
        expect(html.replace(/<style[\s\S]*?<\/style>/g, "").match(/\d\d:\d\d/), name).toBeNull();
      }
    };
    const year = Number(todayIso().slice(0, 4));
    await check(year);
    await shop.admin.done("PUT", "/settings/date_format", { value: "buddhist" });
    await check(year + 543);
    await shop.admin.done("PUT", "/settings/date_format", { value: "gregorian" });
    await check(year);
  });

  it("are for the admin to choose", async () => {
    expect((await shop.manager.call("PUT", "/settings/date_format", { value: "buddhist" })).status).toBe(403);
  });
});
