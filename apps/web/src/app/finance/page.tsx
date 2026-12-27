"use client";

import { useEffect, useState, useCallback } from "react";
import dynamic from "next/dynamic";
import DashboardLayout from "@/components/DashboardLayout";
import { apiFetch } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import { useAuth } from "@/contexts/AuthContext";
import type {
  ContractSummary,
  DailySummary,
  FinanceOverview,
  MonthlySummary,
  NotificationBatch,
  UpcomingDue,
} from "./types";
import { NavTabs } from "@/components/Tabs";
import { Button, Card, Notice, PageHeader, Stat } from "@/components/ui";

function TabSkeleton() {
  return (
    <div className="p-5 space-y-3">
      {Array.from({ length: 5 }).map((_, i) => (
        <div key={i} className="h-10 bg-gray-100 rounded animate-pulse" />
      ))}
    </div>
  );
}

// Each tab is its own JS chunk — loaded the first time the user opens it.
const DueTab = dynamic(() => import("./tabs/DueTab"), { loading: TabSkeleton });
const ContractsTab = dynamic(() => import("./tabs/ContractsTab"), { loading: TabSkeleton });
const BatchesTab = dynamic(() => import("./tabs/BatchesTab"), { loading: TabSkeleton });

type TabKey = "due" | "contracts" | "batches";

export default function FinanceDashboard() {
  const { hasAction } = useAuth();
  const canSendReminder = hasAction("finance", "send_reminder");

  const [activeTab, setActiveTab] = useState<TabKey>("due");
  const [overview, setOverview] = useState<FinanceOverview | null>(null);
  const [dailySummary, setDailySummary] = useState<DailySummary | null>(null);
  const [monthlySummary, setMonthlySummary] = useState<MonthlySummary | null>(null);
  const [upcomingDue, setUpcomingDue] = useState<UpcomingDue | null>(null);
  const [dueDays, setDueDays] = useState(7);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Lazy-loaded tab data: null = not fetched yet
  const [contracts, setContracts] = useState<ContractSummary[] | null>(null);
  const [contractsLoading, setContractsLoading] = useState(false);
  const [batches, setBatches] = useState<NotificationBatch[] | null>(null);
  const [batchesLoading, setBatchesLoading] = useState(false);

  const loadCore = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [overviewRes, dailyRes, monthlyRes, upcomingRes] = await Promise.all([
        apiFetch<{ data: FinanceOverview }>("/finance/overview"),
        apiFetch<{ data: DailySummary }>("/finance/daily-summary"),
        apiFetch<{ data: MonthlySummary }>("/finance/monthly-summary"),
        apiFetch<{ data: UpcomingDue }>(`/finance/upcoming-due?days=${dueDays}`),
      ]);
      setOverview(overviewRes.data);
      setDailySummary(dailyRes.data);
      setMonthlySummary(monthlyRes.data);
      setUpcomingDue(upcomingRes.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "โหลดข้อมูลการเงินไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  }, [dueDays]);

  useEffect(() => {
    loadCore();
  }, [loadCore]);

  const fetchContracts = useCallback(async () => {
    setContractsLoading(true);
    try {
      const res = await apiFetch<{ data: ContractSummary[] }>("/finance/contracts");
      setContracts(res.data);
    } catch (err) {
      setContracts([]);
      setError(err instanceof Error ? err.message : "โหลดทะเบียนสัญญาไม่สำเร็จ");
    } finally {
      setContractsLoading(false);
    }
  }, []);

  const fetchBatches = useCallback(async () => {
    setBatchesLoading(true);
    try {
      const res = await apiFetch<{ data: NotificationBatch[] }>("/finance/notification-batches");
      setBatches(res.data);
    } catch (err) {
      setBatches([]);
      setError(err instanceof Error ? err.message : "โหลดประวัติแจ้งเตือนไม่สำเร็จ");
    } finally {
      setBatchesLoading(false);
    }
  }, []);

  // Fetch tab data only when the tab is first opened
  useEffect(() => {
    if (activeTab === "contracts" && contracts === null && !contractsLoading) {
      fetchContracts();
    }
    if (activeTab === "batches" && batches === null && !batchesLoading) {
      fetchBatches();
    }
  }, [activeTab, contracts, contractsLoading, batches, batchesLoading, fetchContracts, fetchBatches]);

  const handleRefresh = () => {
    loadCore();
    if (contracts !== null) fetchContracts();
    if (batches !== null) fetchBatches();
  };

  // After a bulk send the batch history is stale — refetch it next time it's viewed
  const handleBatchesInvalidated = () => {
    if (activeTab === "batches") fetchBatches();
    else setBatches(null);
  };

  const dueCount = upcomingDue && upcomingDue.items.length + upcomingDue.late_fee_only.length;
  const tabs: Array<{ value: TabKey; label: string }> = [
    { value: "due", label: `งวดครบกำหนด ${dueCount ?? ""}`.trim() },
    { value: "contracts", label: `ทะเบียนสัญญา ${overview?.contracts_count ?? ""}`.trim() },
    { value: "batches", label: `ประวัติแจ้งเตือน ${batches?.length ?? ""}`.trim() },
  ];

  return (
    <DashboardLayout>
      <div className="h-screen flex flex-col px-8 py-6 gap-4">
        <PageHeader
          title="การเงินและการติดตามหนี้"
          note="ภาพรวมสัญญาเช่าซื้อ การรับชำระ และรายการเกินกำหนด"
          className="shrink-0"
        >
          <Button onClick={handleRefresh} size="sm">รีเฟรชข้อมูล</Button>
        </PageHeader>

        {error && (
          <Notice tone="error" className="shrink-0">{error}</Notice>
        )}

        {/* KPI strip — one compact row */}
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 shrink-0">
          <Stat
            dense
            label="ครบกำหนดวันนี้"
            value={upcomingDue ? formatPrice(upcomingDue.summary.today_amount) : "—"}
            note={upcomingDue ? `${upcomingDue.summary.today_count} งวด` : undefined}
            tone="amber"
          />
          <Stat
            dense
            label="เกินกำหนด"
            value={upcomingDue ? formatPrice(upcomingDue.summary.overdue_amount) : "—"}
            note={upcomingDue ? `${upcomingDue.summary.overdue_count} งวดเกินกำหนด` : undefined}
            tone="red"
          />
          <Stat
            dense
            label={`ใกล้ครบกำหนด (${upcomingDue?.days ?? dueDays} วัน)`}
            value={upcomingDue ? formatPrice(upcomingDue.summary.upcoming_amount) : "—"}
            note={upcomingDue ? `${upcomingDue.summary.upcoming_count} งวด` : undefined}
            tone="blue"
          />
          <Stat
            dense
            label="หนี้คงค้างรวม"
            value={overview ? formatPrice(overview.total_outstanding) : "—"}
            note={
              overview
                ? [
                    `จากสัญญา ${overview.contracts_count} ฉบับ`,
                    ...(overview.late_fee_outstanding > 0
                      ? [`ค่าปรับค้างอีก ${formatPrice(overview.late_fee_outstanding)}`]
                      : []),
                    ...(overview.pending_approval_amount > 0
                      ? [`รับแล้วรออนุมัติ ${formatPrice(overview.pending_approval_amount)}`]
                      : []),
                  ]
                : undefined
            }
            tone="gray"
          />
          <Stat
            dense
            label="เก็บเงินวันนี้ (อนุมัติแล้ว)"
            value={dailySummary ? formatPrice(dailySummary.total_collected) : "—"}
            note={
              dailySummary
                ? [
                    `รวมค่าปรับ ${formatPrice(dailySummary.late_fees_collected)}`,
                    `รออนุมัติ ${formatPrice(dailySummary.pending_approval_amount)}`,
                    `เป้าค่างวด (ไม่รวมค่าปรับ) ${formatPrice(dailySummary.total_expected)}`,
                  ]
                : undefined
            }
            tone="green"
          />
          <Stat
            dense
            label="เก็บเงินเดือนนี้ (อนุมัติแล้ว)"
            value={monthlySummary ? formatPrice(monthlySummary.collected_month) : "—"}
            note={
              monthlySummary
                ? [
                    `รวมค่าปรับ ${formatPrice(monthlySummary.late_fees_collected_month)}`,
                    `เป้าค่างวด (ไม่รวมค่าปรับ) ${formatPrice(monthlySummary.total_expected)}`,
                    `ชำระแล้วของงวดที่ครบกำหนดเดือนนี้ ${formatPrice(monthlySummary.total_paid)}`,
                  ]
                : undefined
            }
            tone="green"
          />
        </div>

        {/* Tabbed content — fills the rest of the screen, scrolls internally */}
        <Card className="flex-1 min-h-0 flex flex-col overflow-hidden">
          <NavTabs tabs={tabs} value={activeTab} onChange={setActiveTab} className="shrink-0 px-2 pt-1" />

          <div className="flex-1 min-h-0">
            {activeTab === "due" && (
              <DueTab
                data={upcomingDue}
                loading={loading}
                dueDays={dueDays}
                onDueDaysChange={setDueDays}
                canSendReminder={canSendReminder}
                onSent={handleBatchesInvalidated}
              />
            )}
            {activeTab === "contracts" && (
              <ContractsTab
                contracts={contracts}
                loading={contractsLoading}
                canSendReminder={canSendReminder}
              />
            )}
            {activeTab === "batches" && (
              <BatchesTab batches={batches} loading={batchesLoading} onRefresh={fetchBatches} />
            )}
          </div>
        </Card>
      </div>
    </DashboardLayout>
  );
}
