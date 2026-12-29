import type { Json } from "./api.js";
import { addDays, addMonths } from "./clock.js";
import type { Shop } from "./shop.js";

/** How far the price on the invoice was off, month by month */
const WRONG_BY = [500, -300, 1_000];

/**
 * Before a month's tax invoices go to the accounting office, the owner goes through
 * them and puts right the price of a motorcycle that was typed wrong.
 */
export function planAdjustments(shop: Shop): void {
  const { api, team, span } = shop;
  for (const [i, wrong] of WRONG_BY.entries()) {
    const month = addMonths(span.start, i);
    const next = addMonths(month, 1);
    // The month still under way: some days in, so that the demo has one to look at
    const day = next <= span.end ? addDays(next, 1) : addDays(month, 10);
    shop.plan(day, 9 * 60 + 40 + i * 10, async () => {
      const who = shop.who("finance.adjust_invoice", team.admin);
      const to = next <= span.end ? addDays(next, -1) : shop.today;
      const { data } = await api.get(who, `/tax-invoices?from=${month}&to=${to}&limit=100`);
      const invoice = (data as Json[]).find((t) => t.type === "motorcycle" && !t.adjusted && t.current.total > 10_000);
      if (!invoice) return;
      const categories = await api.get(who, "/invoice-categories");
      const { id, current } = invoice;
      const total = (current.total as number) + wrong;
      const vat = Math.round((total * 7 * 100) / 107) / 100;
      await api.post(who, `/tax-invoices/${id as string}/adjustments`, {
        category_id: (categories as Json[]).find((c) => c.is_default)!.id,
        reason: "บันทึกราคารถผิดตอนขาย แก้ตามใบจอง",
        amount: Math.round((total - vat) * 100) / 100,
        vat_amount: vat,
        seen: { amount: current.amount, vat_amount: current.vat },
      });
    });
  }
}
