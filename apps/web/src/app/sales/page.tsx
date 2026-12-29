"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import { NavTabs } from "@/components/Tabs";
import { useAuth } from "@/contexts/AuthContext";
import { DepositForm } from "./DepositForm";
import { DepositList } from "./DepositList";
import { PromotionFeeForm } from "./PromotionFeeForm";
import { PromotionFeeModal } from "./PromotionFeeModal";
import { PromotionList } from "./PromotionList";
import { ReceiptList } from "./ReceiptList";
import { COMMISSIONS, SalesTable } from "./SalesTable";
import { WholesaleBillModal } from "./WholesaleBillModal";
import { WholesaleList } from "./WholesaleList";
import type { SaleKind } from "./form/figures";
import SaleModal, { type SalePreset } from "./form/SaleModal";
import { Button, PageHeader } from "@/components/ui";

type Tab = "all" | SaleKind | "promotion" | "deposits" | "receipts";

const TABS: Record<Tab, string> = {
  all: "ทั้งหมด",
  cash: "ขายสด",
  finance_company: "ไฟแนนซ์",
  installment: "ผ่อนกับร้าน",
  wholesale: "ขายส่ง",
  promotion: "ค่าส่งเสริมการขาย",
  deposits: "มัดจำและเงินฝาก",
  receipts: "ใบเสร็จ",
};
const isTab = (value: string | null): value is Tab => value !== null && value in TABS;
/** The kind a new sale starts with: that of the tab it is made from */
const kindOf = (tab: Tab): SaleKind | undefined =>
  tab === "all" || tab === "promotion" || tab === "deposits" || tab === "receipts" ? undefined : tab;

/** Links from other pages: ?tab=, ?show=commissions (those that wait), ?bill= (a wholesale bill), ?fee= (a sum of commissions for a month), ?company= (a new one of this company), ?open=new&customer_id= or &deposit_id= */
function SalesPageInner() {
  const { hasAction } = useAuth();
  const canSell = hasAction("sales", "edit");
  const canRecord = canSell || hasAction("payments", "edit");
  const canInvoice = hasAction("payments", "approve_payment");
  const router = useRouter();
  const params = useSearchParams();
  const linkedTab = params.get("tab");
  const bill = params.get("bill");
  const fee = params.get("fee");
  const feeCompany = params.get("company");
  const opensNew = params.get("open") === "new";
  const customerId = params.get("customer_id") ?? undefined;
  const depositId = params.get("deposit_id") ?? undefined;

  const tab: Tab = isTab(linkedTab) ? linkedTab : "all";
  // Raised by every change made on this page: the lists are read again
  const [version, setVersion] = useState(0);
  const [selling, setSelling] = useState<SalePreset | null>(null);
  const [takingDeposit, setTakingDeposit] = useState(false);
  const [addingFee, setAddingFee] = useState(false);
  const changed = () => setVersion((v) => v + 1);

  /** The address keeps the tab and the open bill or fee, so "back" returns to them */
  const show = (next: Tab, opened: { bill?: string; fee?: string } = {}) =>
    router.replace(next === "all" ? "/sales" : `/sales?${new URLSearchParams({ tab: next, ...opened })}`, { scroll: false });

  useEffect(() => {
    if (opensNew) setSelling({ kind: kindOf(tab), customerId, depositId });
    // The kind follows the tab only when the form opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opensNew, customerId, depositId]);

  return (
    <DashboardLayout>
      <div className="px-4 py-6 sm:px-8">
        <div className="mb-4 flex items-start justify-between gap-4">
          <PageHeader title="การขาย" className="mb-0" />
          {tab === "deposits" && canRecord ? (
            <Button variant="primary" onClick={() => setTakingDeposit(true)} className="whitespace-nowrap">
              <span>+</span> รับเงินฝาก
            </Button>
          ) : tab === "promotion" && canRecord ? (
            <Button variant="primary" onClick={() => setAddingFee(true)} className="whitespace-nowrap">
              <span>+</span> {canInvoice ? "ออกใบกำกับภาษี" : "บันทึกยอดรายเดือน"}
            </Button>
          ) : (
            canSell && (
              <Button variant="primary" onClick={() => setSelling({ kind: kindOf(tab) })} className="whitespace-nowrap">
                <span>+</span> สร้างรายการขาย
              </Button>
            )
          )}
        </div>

        <NavTabs
          tabs={(Object.keys(TABS) as Tab[]).map((value) => ({ value, label: TABS[value] }))}
          value={tab}
          onChange={(value) => value !== tab && show(value as Tab)}
        />

        {tab === "wholesale" ? (
          <WholesaleList version={version} onOpen={(id) => show("wholesale", { bill: id })} />
        ) : tab === "promotion" ? (
          <PromotionList version={version} onOpen={(id) => show("promotion", { fee: id })} />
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
      {canRecord && (addingFee || feeCompany) && (
        <FormModal
          open
          onClose={() => {
            setAddingFee(false);
            // Otherwise the same link would open nothing the second time
            if (feeCompany) show("promotion");
          }}
          title="ค่าส่งเสริมการขายรายเดือน"
          fullOnPhone
        >
          <PromotionFeeForm
            company={feeCompany ?? undefined}
            canInvoice={canInvoice}
            onSaved={(added) => {
              setAddingFee(false);
              changed();
              show("promotion", { fee: added.id });
            }}
          />
        </FormModal>
      )}
      {fee && <PromotionFeeModal key={fee} id={fee} onClose={() => show("promotion")} onChanged={changed} />}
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
