import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = join(__dirname, "../../../web/src");

/** What `components/ui` already has, and how to spot one written by hand */
const HANDMADE = {
  // The page's title, with the pages above it: PageHeader
  title: /<h1\b/g,
  button: /<button\b/g,
  // A box to type in. Checkboxes, radio buttons and file pickers are not in the kit
  input: /<(?:input|textarea)\b(?![^>]*type="(?:checkbox|radio|file|hidden)")/g,
  badge: /rounded-full[^"`]*\btext-(?:xs|\[1\dpx\])|\btext-(?:xs|\[1\dpx\])[^"`]*rounded-full/g,
  notice: /\bborder-(?:red|amber|yellow|green|blue)-\d+[^"`]*\bbg-(?:red|amber|yellow|green|blue)-50\b|\bbg-(?:red|amber|yellow|green|blue)-50\b[^"`]*\bborder-(?:red|amber|yellow|green|blue)-\d+/g,
  // A white box: Card, or Stat for one with a figure in it
  card: /(?=[^"`]*\bbg-white\b)(?=[^"`]*\brounded-xl\b)(?=[^"`]*\bborder-gray-200\b)(?<=className="|className=\{`)[^"`]*/g,
};
type Part = keyof typeof HANDMADE;

/** Written by hand for a reason: a whole row or card to press, LINE's green, a box with its own content */
const KEPT: Record<string, Partial<Record<Part, number>>> = {
  "app/cash-drawer/EntryForm.tsx": { notice: 1 },
  "app/contracts/[id]/LateFeeCard.tsx": { notice: 1 },
  "app/contracts/page.tsx": { button: 2, badge: 1 },
  "app/customers/[id]/page.tsx": { button: 2, badge: 1, notice: 2 },
  // Opened by customers, outside the menu
  "app/customers/link-line/[id]/page.tsx": { title: 1, button: 1, input: 1, badge: 3, notice: 2 },
  "app/inventory/page.tsx": { button: 1, input: 1 },
  "app/login/page.tsx": { title: 1 },
  "app/payments/BillCard.tsx": { button: 2 },
  "app/payments/BillList.tsx": { button: 1 },
  "app/payments/ReceiveForm.tsx": { notice: 1 },
  "app/payments/ui.tsx": { button: 1 },
  "app/privacy-policy/page.tsx": { title: 1 },
  "app/purchase-invoices/page.tsx": { button: 2, notice: 1 },
  "app/receiving/page.tsx": { button: 1 },
  "app/reports/page.tsx": { notice: 1 },
  "app/sales/CommissionTransfer.tsx": { button: 1, notice: 1 },
  "app/sales/form/SaleModal.tsx": { button: 1, notice: 1 },
  "app/sales/form/Wholesale.tsx": { button: 2 },
  "app/sales/form/pickers.tsx": { button: 1 },
  "app/settings/page.tsx": { card: 1 },
  "app/terms-of-use/page.tsx": { title: 1 },
  "components/bike-cards/CardList.tsx": { button: 1, notice: 1 },
  "components/DashboardLayout.tsx": { button: 2 },
  "components/EditScheduleForm.tsx": { notice: 1 },
  "components/purchase-invoices/PurchaseInvoiceModal.tsx": { button: 1 },
  // Rows and pictures to press, the big camera button, and buttons on top of the camera's picture
  "components/receiving/BikeReceivingModal.tsx": { button: 4, badge: 1 },
  "components/receiving/BikeScanner.tsx": { button: 3 },
  "components/receiving/LabelPhotos.tsx": { button: 1 },
  // Shared parts themselves
  "components/Calendar.tsx": { button: 5, card: 1 },
  "components/DateInput.tsx": { button: 1, input: 1 },
  "components/FormModal.tsx": { button: 1 },
  "components/Select.tsx": { button: 1 },
  "components/SelectList.tsx": { input: 1, card: 1 },
  "components/Tabs.tsx": { button: 4 },
};

const files = readdirSync(WEB, { recursive: true, encoding: "utf8" })
  .map((name) => name.replaceAll("\\", "/"))
  .filter((name) => name.endsWith(".tsx") && !name.startsWith("components/ui/"));

describe("Titles, buttons, fields, badges and boxes in the web app", () => {
  it("come from components/ui; what is still written by hand may only become less", () => {
    const more: string[] = [];
    for (const name of files) {
      const text = readFileSync(join(WEB, name), "utf8");
      for (const part of Object.keys(HANDMADE) as Part[]) {
        const found = text.match(HANDMADE[part])?.length ?? 0;
        const allowed = KEPT[name]?.[part] ?? 0;
        if (found > allowed) more.push(`${name}: ${found} ${part} by hand, ${allowed} allowed. Use components/ui`);
      }
    }
    expect(more).toEqual([]);
  });

  it("have no exception for a file that is gone", () => {
    expect(Object.keys(KEPT).filter((name) => !existsSync(join(WEB, name)))).toEqual([]);
  });
});
