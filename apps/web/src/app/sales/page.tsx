"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import { NavTabs } from "@/components/Tabs";
import { useAuth } from "@/contexts/AuthContext";
import { DepositForm } from "./DepositForm";
import { DepositList } from "./DepositList";
import { ReceiptList } from "./ReceiptList";
import { COMMISSIONS, SalesTable } from "./SalesTable";
import { WholesaleBillModal } from "./WholesaleBillModal";
import { WholesaleList } from "./WholesaleList";
import type { SaleKind } from "./form/figures";
import SaleModal, { type SalePreset } from "./form/SaleModal";

type Tab = "all" | SaleKind | "deposits" | "receipts";

const TABS: Record<Tab, string> = {
  all: "ทั้งหมด",
  cash: "ขายสด",
  finance_company: "ไฟแนนซ์",
  installment: "ผ่อนกับร้าน",
  wholesale: "ขายส่ง",
  deposits: "มัดจำและเงินฝาก",
  receipts: "ใบเสร็จ",
};
const isTab = (value: string | null): value is Tab => value !== null && value in TABS;
/** The kind a new sale starts with: that of the tab it is made from */
const kindOf = (tab: Tab): SaleKind | undefined =>
  tab === "all" || tab === "deposits" || tab === "receipts" ? undefined : tab;

/** Links from other pages: ?tab=, ?show=commissions (those that wait), ?bill= (a wholesale bill), ?open=new&customer_id= or &deposit_id= */
function SalesPageInner() {
  const { hasAction } = useAuth();
  const canSell = hasAction("sales", "edit");
  const router = useRouter();
  const params = useSearchParams();
  const linkedTab = params.get("tab");
  const bill = params.get("bill");
  const opensNew = params.get("open") === "new";
  const customerId = params.get("customer_id") ?? undefined;
  const depositId = params.get("deposit_id") ?? undefined;

  const tab: Tab = isTab(linkedTab) ? linkedTab : "all";
  // Raised by every change made on this page: the lists are read again
  const [version, setVersion] = useState(0);
  const [selling, setSelling] = useState<SalePreset | null>(null);
  const [takingDeposit, setTakingDeposit] = useState(false);
  const changed = () => setVersion((v) => v + 1);

  /** The address keeps the tab and the open bill, so "back" returns to them */
  const show = (next: Tab, billId?: string) =>
    router.replace(`/sales${next === "all" ? "" : `?tab=${next}${billId ? `&bill=${billId}` : ""}`}`, { scroll: false });

  useEffect(() => {
    if (opensNew) setSelling({ kind: kindOf(tab), customerId, depositId });
    // The kind follows the tab only when the form opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opensNew, customerId, depositId]);

  const button =
    "inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-4 py-2 text-sm font-medium shadow-sm transition-colors";

  return (
    <DashboardLayout>
      <div className="px-4 py-6 sm:px-8">
        <div className="mb-4 flex items-start justify-between gap-4">
          <h1 className="text-2xl font-bold text-gray-900">การขาย</h1>
          {tab === "deposits" && (canSell || hasAction("payments", "edit")) ? (
            <button type="button" onClick={() => setTakingDeposit(true)} className={`${button} bg-primary-600 text-white hover:bg-primary-700`}>
              <span>+</span> รับเงินฝาก
            </button>
          ) : (
            canSell && (
              <button
                type="button"
                onClick={() => setSelling({ kind: kindOf(tab) })}
                className={`${button} bg-primary-600 text-white hover:bg-primary-700`}
              >
                <span>+</span> สร้างรายการขาย
              </button>
            )
          )}
        </div>

        <NavTabs
          tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: TABS[value] }))}
          value={tab}
          onChange={(value) => value !== tab && show(value as Tab)}
        />

        {tab === "wholesale" ? (
          <WholesaleList version={version} onOpen={(id) => show("wholesale", id)} />
        ) : tab === "deposits" ? (
          <DepositList version={version} onSell={(id) => setSelling({ depositId: id })} onChanged={changed} />
        ) : tab === "receipts" ? (
          <ReceiptList version={version} onChanged={changed} />
        ) : (
          // Another tab starts with its own filters
          <SalesTable
            key={tab}
            method={tab === "all" ? "" : tab}
            version={version}
            initialStatus={tab === "finance_company" && params.get("show") === COMMISSIONS ? COMMISSIONS : ""}
          />
        )}
      </div>

      {canSell && selling && (
        <SaleModal
          preset={selling}
          onClose={() => {
            setSelling(null);
            // Otherwise the same link would open nothing the second time
            if (opensNew) show(tab);
          }}
          onSaved={changed}
        />
      )}
      {takingDeposit && <DepositForm onClose={() => setTakingDeposit(false)} onSaved={changed} />}
      {bill && !selling && <WholesaleBillModal key={bill} id={bill} onClose={() => show("wholesale")} onChanged={changed} />}
    </DashboardLayout>
  );
}

export default function SalesPage() {
  return (
    <Suspense>
      <SalesPageInner />
    </Suspense>
  );
}
