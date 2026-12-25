"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { alertError, confirmDelete, toastSuccess } from "@/lib/swal";
import PeriodPicker from "./PeriodPicker";
import ReportView from "./ReportView";
import SetCard from "./SetCard";
import SetForm from "./SetForm";
import { defaultPeriod, printReports } from "./period";
import type { Period, Report, ReportInfo, ReportSet } from "./types";

interface Catalog {
  reports: ReportInfo[];
  sets: ReportSet[];
}

const messageOf = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

/** One report on screen, with its own days and print button. */
function ReportPanel({ info }: { info: ReportInfo }) {
  const [period, setPeriod] = useState<Period>(() => defaultPeriod(info.period));
  const [report, setReport] = useState<Report | null>(null);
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
        setError(messageOf(err, "โหลดรายงานไม่สำเร็จ"));
      })
      .finally(() => current && setLoading(false));
    return () => {
      current = false;
    };
  }, [info.key, period]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <PeriodPicker kind={info.period} period={period} onChange={setPeriod} />
        <button
          type="button"
          onClick={() => printReports([info.key], period)}
          className="px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 transition-colors"
        >
          พิมพ์รายงานนี้
        </button>
        {loading && <span className="text-sm text-gray-400 py-2">กำลังโหลด…</span>}
      </div>
      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {report && (
        <div className={loading ? "opacity-50" : ""}>
          <ReportView report={report} />
        </div>
      )}
    </div>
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
  // Undefined = closed, null = a new set
  const [editing, setEditing] = useState<ReportSet | null | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const { data } = await apiFetch<{ data: Catalog }>("/reports");
      setCatalog(data);
      setSelected((key) => key ?? data.reports[0]?.key ?? null);
    } catch (err) {
      setError(messageOf(err, "โหลดรายงานไม่สำเร็จ"));
    }
  }, []);

  useEffect(() => {
    if (isLoading) return;
    if (allowed) load();
    else router.replace("/");
  }, [isLoading, allowed, load, router]);

  async function remove(set: ReportSet) {
    if (!(await confirmDelete(set.name))) return;
    try {
      await apiFetch(`/reports/sets/${set.id}`, { method: "DELETE" });
      toastSuccess("ลบชุดรายงานแล้ว");
      await load();
    } catch (err) {
      alertError(messageOf(err, "ลบชุดรายงานไม่สำเร็จ"));
    }
  }

  const reports = catalog?.reports ?? [];
  const info = reports.find((r) => r.key === selected);

  return (
    <DashboardLayout>
      <div className="px-8 py-8 space-y-8">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">รายงาน</h1>
          <p className="text-sm text-gray-500 mt-1">พิมพ์ทั้งชุดในปุ่มเดียว หรือเปิดดูทีละรายงาน</p>
        </div>

        {error && (
          <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {catalog && (
          <>
            <section aria-labelledby="report-sets" className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <h2 id="report-sets" className="text-base font-semibold text-gray-900">
                  ชุดรายงาน
                </h2>
                {canEditSets && (
                  <button
                    type="button"
                    onClick={() => setEditing(null)}
                    className="px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 transition-colors"
                  >
                    สร้างชุดใหม่
                  </button>
                )}
              </div>
              {catalog.sets.length === 0 ? (
                <p className="text-sm text-gray-500">ยังไม่มีชุดรายงาน</p>
              ) : (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {catalog.sets.map((set) => (
                    <SetCard
                      // Another period needs another starting day or month
                      key={`${set.id}-${set.period}`}
                      set={set}
                      reports={reports}
                      canEdit={canEditSets}
                      onEdit={() => setEditing(set)}
                      onDelete={() => remove(set)}
                    />
                  ))}
                </div>
              )}
            </section>

            <section aria-labelledby="single-reports" className="space-y-4">
              <h2 id="single-reports" className="text-base font-semibold text-gray-900">
                ดูทีละรายงาน
              </h2>
              <div className="flex flex-wrap gap-2">
                {reports.map((r) => (
                  <button
                    key={r.key}
                    type="button"
                    aria-pressed={r.key === selected}
                    onClick={() => setSelected(r.key)}
                    className={`px-4 py-2 text-sm font-medium rounded-lg border transition-colors ${
                      r.key === selected
                        ? "bg-primary-50 border-primary-500 text-primary-700"
                        : "bg-white border-gray-300 text-gray-600 hover:bg-gray-50"
                    }`}
                  >
                    {r.name}
                  </button>
                ))}
              </div>
              {info && (
                <>
                  <p className="text-sm text-gray-500">{info.description}</p>
                  <ReportPanel key={info.key} info={info} />
                </>
              )}
            </section>
          </>
        )}
      </div>

      <FormModal
        open={editing !== undefined}
        onClose={() => setEditing(undefined)}
        title={editing ? "แก้ไขชุดรายงาน" : "สร้างชุดรายงาน"}
      >
        <SetForm
          key={editing?.id ?? "new"}
          set={editing ?? null}
          reports={reports}
          onSaved={() => {
            setEditing(undefined);
            load();
          }}
          onCancel={() => setEditing(undefined)}
        />
      </FormModal>
    </DashboardLayout>
  );
}
