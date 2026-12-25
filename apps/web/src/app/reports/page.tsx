"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import PeriodPicker from "./PeriodPicker";
import ReportView from "./ReportView";
import SetManager from "./SetManager";
import SetPrinter from "./SetPrinter";
import { NavTabs, Pills } from "@/components/Tabs";
import { defaultPeriod, printReports } from "./period";
import type { Period, Report, ReportInfo, ReportSet } from "./types";

interface Catalog {
  reports: ReportInfo[];
  sets: ReportSet[];
}

const messageOf = (err: unknown) => (err instanceof Error ? err.message : "โหลดรายงานไม่สำเร็จ");

function ErrorBox({ children }: { children: string }) {
  return (
    <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
      {children}
    </div>
  );
}

/** One report: a pill for each of its sheets, its days, and the sheet itself. */
function ReportPanel({ info }: { info: ReportInfo }) {
  const [period, setPeriod] = useState<Period>(() => defaultPeriod(info.period));
  const [report, setReport] = useState<Report | null>(null);
  const [tab, setTab] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    apiFetch<{ data: Report }>(`/reports/${info.key}?${new URLSearchParams({ ...period })}`)
      .then((res) => current && setReport(res.data))
      .catch((err) => {
        if (!current) return;
        // Figures of other days must not stay under the new ones
        setReport(null);
        setError(messageOf(err));
      })
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [info.key, period]);

  const sheets = report?.sheets ?? [];
  const sheet = sheets.find((s) => s.tab === tab) ?? sheets[0];
  const pills = sheets.flatMap((s) => (s.tab ? [{ value: s.tab, label: s.tab }] : []));

  return (
    <>
      <div className="flex flex-col lg:flex-row lg:items-center gap-3 mb-4">
        {pills.length > 1 && <Pills tabs={pills} value={sheet?.tab ?? ""} onChange={setTab} />}
        <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 lg:ml-auto">
          <PeriodPicker kind={info.period} period={period} onChange={setPeriod} />
          <button
            type="button"
            onClick={() => printReports([info.key], period)}
            className="px-4 py-1.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg shadow-sm hover:bg-gray-50 transition-colors whitespace-nowrap"
          >
            พิมพ์รายงานนี้
          </button>
        </div>
      </div>

      {error && <ErrorBox>{error}</ErrorBox>}
      {report && report.checks.length > 0 && (
        <ul
          aria-label="ตรวจก่อนใช้"
          className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs leading-5 text-amber-800"
        >
          {report.checks.map((check) => (
            <li key={check}>⚠ {check}</li>
          ))}
        </ul>
      )}
      {sheet ? (
        <div aria-busy={loading} className={loading ? "opacity-50" : ""}>
          <ReportView sheet={sheet} />
        </div>
      ) : (
        loading && <div aria-busy className="h-64 animate-pulse rounded-xl bg-gray-100" />
      )}
    </>
  );
}

export default function ReportsPage() {
  const { hasPermission, isLoading } = useAuth();
  const router = useRouter();
  const allowed = (["inventory", "finance", "cash_drawer"] as const).some((page) => hasPermission(page, "canView"));
  const canEditSets = hasPermission("finance", "canEdit");

  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [managing, setManaging] = useState(false);

  const load = useCallback(async () => {
    try {
      const { data } = await apiFetch<{ data: Catalog }>("/reports");
      setCatalog(data);
      setSelected((key) => key ?? data.reports[0]?.key ?? null);
    } catch (err) {
      setError(messageOf(err));
    }
  }, []);

  useEffect(() => {
    if (isLoading) return;
    if (allowed) load();
    else router.replace("/");
  }, [isLoading, allowed, load, router]);

  const { reports, sets } = catalog ?? { reports: [], sets: [] };
  const info = reports.find((r) => r.key === selected);

  return (
    <DashboardLayout>
      <div className="px-8 py-6">
        <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 mb-4">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">รายงาน</h1>
            <p className="text-sm text-gray-500 mt-1">{info?.description}</p>
          </div>
          {catalog && (
            <SetPrinter sets={sets} reports={reports} onManage={canEditSets ? () => setManaging(true) : null} />
          )}
        </div>

        {error && <ErrorBox>{error}</ErrorBox>}
        {info && (
          <>
            <NavTabs
              tabs={reports.map((r) => ({ value: r.key, label: r.name }))}
              value={info.key}
              onChange={setSelected}
            />
            <ReportPanel key={info.key} info={info} />
          </>
        )}
      </div>

      {managing && <SetManager sets={sets} reports={reports} onChanged={load} onClose={() => setManaging(false)} />}
    </DashboardLayout>
  );
}
