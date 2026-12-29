"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import DateInput from "@/components/DateInput";
import MonthInput from "@/components/MonthInput";
import PermissionGuard from "@/components/PermissionGuard";
import { NavTabs, Pills } from "@/components/Tabs";
import { buttonClass, filterClass, PageHeader } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { formatMonth, todayLocalISO } from "@/lib/format";
import { monthSetUrl, type PeriodKind } from "@/lib/taxInvoices";
import AdjustmentLog from "./AdjustmentLog";
import InvoiceModal from "./InvoiceModal";
import InvoiceTable from "./InvoiceTable";

const TABS = [
  { value: "invoices", label: "ใบกำกับภาษี" },
  { value: "adjustments", label: "รายการปรับยอด" },
] as const;
const KINDS = [
  { value: "day", label: "รายวัน" },
  { value: "month", label: "รายเดือน" },
] as const;

export default function TaxInvoicesPage() {
  return (
    <PermissionGuard page="finance">
      {/* useSearchParams needs a boundary to be built as a static page */}
      <Suspense>
        <TaxInvoices />
      </Suspense>
    </PermissionGuard>
  );
}

function TaxInvoices() {
  const canAdjust = useAuth().hasAction("finance", "adjust_invoice");
  const router = useRouter();
  const openId = useSearchParams().get("open");
  const [tab, setTab] = useState<(typeof TABS)[number]["value"]>("invoices");
  const [kind, setKind] = useState<PeriodKind>("month");
  const [day, setDay] = useState(todayLocalISO());
  const month = day.slice(0, 7);
  const pick = kind === "day" ? day : month;
  const [opened, setOpened] = useState<{ id: string; adjusting?: boolean } | null>(null);
  /** Counts up when an adjustment was made, so that the list reads again */
  const [version, setVersion] = useState(0);

  // A link from the log of what was done (?open=)
  useEffect(() => {
    if (openId) setOpened({ id: openId });
  }, [openId]);

  /** The first of another month, or today: a day of the month chosen before */
  const pickMonth = (next: string) => {
    const today = todayLocalISO();
    setDay(next === today.slice(0, 7) ? today : `${next}-01`);
  };

  return (
    <DashboardLayout>
      <div className="px-4 py-6 sm:px-8">
        <PageHeader title="ใบกำกับภาษีขาย" note="ดูและปรับยอดใบกำกับ แล้วพิมพ์ทั้งเดือนส่งสำนักงานบัญชี" className="mb-4">
          {canAdjust && (
            <Link href="/settings/invoice-categories" className={buttonClass()}>
              ตั้งค่าหมวด
            </Link>
          )}
          {kind === "month" && (
            <a
              href={monthSetUrl(month)}
              target="_blank"
              rel="noopener noreferrer"
              title="รายงานภาษีขาย รายการปรับยอด และใบกำกับทุกใบของเดือน"
              className={buttonClass({ variant: "primary" })}
            >
              พิมพ์ชุดส่งบัญชี {formatMonth(month)}
            </a>
          )}
        </PageHeader>

        <NavTabs tabs={TABS} value={tab} onChange={setTab} />
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <Pills tabs={KINDS} value={kind} onChange={setKind} />
          {kind === "day" ? (
            <DateInput aria-label="วันที่" value={day} max={todayLocalISO()} required compact onChange={(d) => d && setDay(d)} className={filterClass} />
          ) : (
            <MonthInput label="เดือน" value={month} onChange={pickMonth} />
          )}
        </div>

        {tab === "invoices" ? (
          <InvoiceTable key={pick} pick={pick} version={version} canAdjust={canAdjust} onOpen={(id, adjusting) => setOpened({ id, adjusting })} />
        ) : (
          <AdjustmentLog key={pick} pick={pick} version={version} onOpen={(id) => setOpened({ id })} />
        )}
      </div>

      {opened && (
        <InvoiceModal
          key={opened.id}
          {...opened}
          onChanged={() => setVersion((v) => v + 1)}
          onClose={() => {
            setOpened(null);
            if (openId) router.replace("/tax-invoices");
          }}
        />
      )}
    </DashboardLayout>
  );
}
