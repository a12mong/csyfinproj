import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WEB = join(__dirname, "../../../web/src");

/** What `components/ui` already has, and how to spot one written by hand */
const HANDMADE = {
  button: /<button\b/g,
  // A box to type in. Checkboxes, radio buttons and file pickers are not in the kit
  input: /<(?:input|textarea)\b(?![^>]*type="(?:checkbox|radio|file|hidden)")/g,
  badge: /rounded-full[^"`]*\btext-(?:xs|\[1\dpx\])|\btext-(?:xs|\[1\dpx\])[^"`]*rounded-full/g,
  notice: /\bborder-(?:red|amber|yellow|green|blue)-\d+[^"`]*\bbg-(?:red|amber|yellow|green|blue)-50\b|\bbg-(?:red|amber|yellow|green|blue)-50\b[^"`]*\bborder-(?:red|amber|yellow|green|blue)-\d+/g,
};
type Part = keyof typeof HANDMADE;

/** Written by hand for a reason: a whole row or card to press, LINE's green, a box with its own content */
const KEPT: Record<string, Partial<Record<Part, number>>> = {
  "app/cash-drawer/EntryForm.tsx": { notice: 1 },
  "app/contracts/[id]/LateFeeCard.tsx": { notice: 1 },
  "app/customers/[id]/page.tsx": { button: 2, badge: 1, notice: 2 },
  "app/customers/link-line/[id]/page.tsx": { button: 1, input: 1, badge: 3, notice: 2 },
  "app/finance/page.tsx": { button: 1, badge: 1 },
  "app/payments/ReceiveForm.tsx": { notice: 1 },
  "app/purchase-invoices/page.tsx": { button: 2, notice: 1 },
  "app/receiving/page.tsx": { button: 1 },
  "app/reports/page.tsx": { notice: 1 },
  "components/bike-cards/CardList.tsx": { button: 1, notice: 1 },
  "components/DashboardLayout.tsx": { button: 2 },
  "components/EditScheduleForm.tsx": { notice: 1 },
  "components/purchase-invoices/PurchaseInvoiceModal.tsx": { button: 1 },
  // Shared parts themselves
  "components/Calendar.tsx": { button: 5 },
  "components/DateInput.tsx": { button: 1, input: 1 },
  "components/FormModal.tsx": { button: 1 },
  "components/Select.tsx": { button: 1 },
  "components/SelectList.tsx": { input: 1 },
  "components/Tabs.tsx": { button: 4 },
};

/**
 * Not moved to the kit yet, because changes to these files were waiting for review. Take a file off when it is moved.
 * A few come with those changes and may not be here yet
 */
const TO_MOVE = [
  "app/contracts/[id]/page.tsx",
  "app/contracts/import/IncompleteContracts.tsx",
  "app/contracts/import/page.tsx",
  "app/contracts/page.tsx",
  "app/finance/[customerId]/page.tsx",
  "app/finance/tabs/ContractsTab.tsx",
  "app/inventory/[id]/page.tsx",
  "app/inventory/page.tsx",
  "app/payments/BillCard.tsx",
  "app/payments/BillList.tsx",
  "app/payments/ContractPickers.tsx",
  "app/payments/SalePicker.tsx",
  "app/payments/TargetSummary.tsx",
  "app/payments/ui.tsx",
  "app/sales/[id]/CancelSale.tsx",
  "app/sales/[id]/FinanceMoney.tsx",
  "app/sales/[id]/SaleMoneyCard.tsx",
  "app/sales/[id]/page.tsx",
  "app/sales/CommissionList.tsx",
  "app/sales/CommissionStateModal.tsx",
  "app/sales/CommissionTransfer.tsx",
  "app/sales/DepositForm.tsx",
  "app/sales/DepositList.tsx",
  "app/sales/ReceiptList.tsx",
  "app/sales/WholesaleBillModal.tsx",
  "app/sales/form/SaleModal.tsx",
  "app/sales/form/SingleSale.tsx",
  "app/sales/form/Wholesale.tsx",
  "app/sales/form/pickers.tsx",
  "app/sales/list.tsx",
  "app/sales/page.tsx",
  "components/CommissionField.tsx",
  "components/receiving/BikeReceivingModal.tsx",
  "components/receiving/BikeScanner.tsx",
  "components/receiving/LabelPhotos.tsx",
  "components/receiving/ReceivedBike.tsx",
];

const files = readdirSync(WEB, { recursive: true, encoding: "utf8" })
  .map((name) => name.replaceAll("\\", "/"))
  .filter((name) => name.endsWith(".tsx") && !name.startsWith("components/ui/"));

describe("Buttons, fields, badges and coloured boxes in the web app", () => {
  it("come from components/ui; what is still written by hand may only become less", () => {
    const more: string[] = [];
    for (const name of files.filter((file) => !TO_MOVE.includes(file))) {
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
