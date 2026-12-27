"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import { PaymentStateText } from "@/components/StatusBadge";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError, apiFetch } from "@/lib/api";
import { TH, formatPrice, formatDate, formatDateTime } from "@/lib/format";
import { paymentState } from "@/lib/paymentStatus";
import { Button, Card, Notice, PageHeader, Stat } from "@/components/ui";

interface DashboardSummary {
  generated_at: string;
  inventory: { total: number; in_stock: number; reserved: number; sold: number };
  customers: { total: number };
  finance: {
    active_sales: number;
    active_contracts: number;
    overdue_count: number;
    overdue_amount: number;
    due_today_count: number;
    due_today_amount: number;
    collected_today: number;
    payments_today_count: number;
    pending_approval_today: number;
    collected_month: number;
    expected_month: number;
  };
  recent_payments: Array<{
    id: string;
    amount: number;
    channel: string;
    verified: boolean;
    rejected_at: string | null;
    is_late_fee: boolean;
    payment_date: string;
    created_at: string;
    customer_name: string | null;
    contract_number: string | null;
  }>;
  upcoming_installments: Array<{
    id: string;
    installment_number: number;
    due_date: string;
    remaining: number;
    customer_name: string | null;
    contract_id: string | null;
    contract_number: string | null;
  }>;
}

// Client-side cache: paint instantly from sessionStorage, then revalidate.
// The key holds the user: figures must not reach the next person on this computer.
const cacheKey = (userId: string) => `dashboard-summary-v2:${userId}`;
const CLIENT_CACHE_MS = 5 * 60 * 1000;

function readCache(userId: string): DashboardSummary | null {
  try {
    const raw = sessionStorage.getItem(cacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { data: DashboardSummary; ts: number };
    if (Date.now() - parsed.ts > CLIENT_CACHE_MS) return null;
    return parsed.data;
  } catch {
    return null;
  }
}

function writeCache(userId: string, data: DashboardSummary) {
  try {
    sessionStorage.setItem(cacheKey(userId), JSON.stringify({ data, ts: Date.now() }));
  } catch {
    // storage full / unavailable — ignore
  }
}

function clearCache(userId: string) {
  try {
    sessionStorage.removeItem(cacheKey(userId));
  } catch {
    // storage unavailable — nothing was cached
  }
}

export default function DashboardPage() {
  const { user } = useAuth();
  const userId = user?.id;
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchSummary = useCallback(async (force = false) => {
    if (!userId) return;
    if (force) setRefreshing(true);
    try {
      const res = await apiFetch<{ data: DashboardSummary }>(
        `/dashboard/summary${force ? "?refresh=1" : ""}`
      );
      setSummary(res.data);
      writeCache(userId, res.data);
      setError(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) {
        // The right was taken away: old figures must go too
        clearCache(userId);
        setSummary(null);
        setError("ไม่มีสิทธิ์ดูแดชบอร์ด");
      } else {
        setError(err instanceof Error ? err.message : "โหลดข้อมูลสถิติไม่สำเร็จ");
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [userId]);

  useEffect(() => {
    if (!userId) return;
    const cached = readCache(userId);
    if (cached) {
      setSummary(cached);
      setLoading(false);
    }
    // Always revalidate in the background (server has its own 60s cache)
    fetchSummary();
  }, [userId, fetchSummary]);

  const fin = summary?.finance;

  return (
    <DashboardLayout>
      <div className="px-8 py-6">
        {/* Header */}
        <PageHeader
          title="แดชบอร์ด"
          note={<>ภาพรวมธุรกิจขายรถจักรยานยนต์ของคุณ {summary && ( <span className="text-gray-400"> {" "} · อัปเดตล่าสุด {formatDateTime(summary.generated_at)} </span> )}</>}
        >
          <Button onClick={() => fetchSummary(true)} disabled={refreshing} size="sm">{refreshing ? "กำลังโหลด…" : "รีเฟรชข้อมูล"}</Button>
        </PageHeader>

        {error && (
          <Notice tone="error" className="mb-6">{error}</Notice>
        )}

        {loading ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {Array.from({ length: 8 }).map((_, i) => (
              <Card
                key={i}
                className="h-24 animate-pulse"
              />
            ))}
          </div>
        ) : !summary ? null : (
          <div className="space-y-6">
            {/* Finance KPIs */}
            <div>
              <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
                การเงินวันนี้
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
                <Stat
                  label="เก็บเงินวันนี้ (อนุมัติแล้ว)"
                  value={formatPrice(fin?.collected_today ?? 0)}
                  note={`${fin?.payments_today_count ?? 0} รายการ · รออนุมัติ ${formatPrice(fin?.pending_approval_today ?? 0)}`}
                  tone="green"
                />
                <Stat
                  label="เก็บเงินเดือนนี้ (อนุมัติแล้ว)"
                  value={formatPrice(fin?.collected_month ?? 0)}
                  note={`เป้าค่างวด (ไม่รวมค่าปรับ) ${formatPrice(fin?.expected_month ?? 0)}`}
                  tone="green"
                />
                <Stat
                  label="ครบกำหนดวันนี้"
                  value={formatPrice(fin?.due_today_amount ?? 0)}
                  note={`${fin?.due_today_count ?? 0} งวดครบกำหนดวันนี้`}
                  tone="amber"
                />
                <Stat
                  label="ยอดเกินกำหนด"
                  value={formatPrice(fin?.overdue_amount ?? 0)}
                  note={`${fin?.overdue_count ?? 0} งวดเกินกำหนดชำระ`}
                  tone={(fin?.overdue_count ?? 0) > 0 ? "red" : "gray"}
                />
              </div>
            </div>

            {/* Business counters */}
            <div>
              <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
                คลังสินค้าและธุรกิจ
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
                <Stat label="รถทั้งหมด" value={summary?.inventory.total ?? 0} />
                <Stat
                  label={TH.motorcycleStatus.in_stock ?? "พร้อมขาย"}
                  value={summary?.inventory.in_stock ?? 0}
                  tone="green"
                />
                <Stat
                  label={TH.motorcycleStatus.reserved ?? "จองแล้ว"}
                  value={summary?.inventory.reserved ?? 0}
                  tone="amber"
                />
                <Stat
                  label={TH.motorcycleStatus.sold ?? "ขายแล้ว"}
                  value={summary?.inventory.sold ?? 0}
                  tone="gray"
                />
                <Stat
                  label="สัญญากำลังผ่อน"
                  value={fin?.active_contracts ?? 0}
                  tone="blue"
                />
                <Stat label="ลูกค้าทั้งหมด" value={summary?.customers.total ?? 0} />
              </div>
            </div>

            {/* Two panels: upcoming due + recent payments */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              <Card
                title="งวดใกล้ครบกำหนด"
                action={
                  <Link href="/finance" className="text-xs text-primary-600 hover:underline font-medium">
                    ดูทั้งหมด →
                  </Link>
                }
              >
                {summary && summary.upcoming_installments.length > 0 ? (
                  <ul className="divide-y divide-gray-100">
                    {summary.upcoming_installments.map((inst) => (
                      <li key={inst.id} className="px-5 py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {inst.customer_name ?? "—"}
                          </p>
                          <p className="text-xs text-gray-500 mt-0.5">
                            {inst.contract_id ? (
                              <Link
                                href={`/contracts/${inst.contract_id}`}
                                className="font-mono text-primary-600 hover:underline"
                              >
                                {inst.contract_number}
                              </Link>
                            ) : (
                              <span className="font-mono">{inst.contract_number ?? "—"}</span>
                            )}
                            {" · งวดที่ "}
                            {inst.installment_number}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="text-sm font-semibold text-gray-900">
                            {formatPrice(inst.remaining)}
                          </p>
                          <p className="text-xs text-gray-500 mt-0.5">{formatDate(inst.due_date)}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-5 py-8 text-center text-sm text-gray-400">
                    ไม่มีงวดใกล้ครบกำหนด 🎉
                  </p>
                )}
              </Card>

              <Card
                title="การชำระเงินล่าสุด"
                action={
                  <Link href="/payments" className="text-xs text-primary-600 hover:underline font-medium">
                    ดูทั้งหมด →
                  </Link>
                }
              >
                {summary && summary.recent_payments.length > 0 ? (
                  <ul className="divide-y divide-gray-100">
                    {summary.recent_payments.map((p) => (
                      <li key={p.id} className="px-5 py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {p.customer_name ?? "—"}
                          </p>
                          <p className="text-xs text-gray-500 mt-0.5">
                            <span className="font-mono">{p.contract_number ?? "—"}</span>
                            {" · "}
                            {TH.paymentChannel[p.channel] ?? p.channel}
                            {p.is_late_fee && " · ค่าปรับ"}
                            <span className="ml-1.5"><PaymentStateText payment={p} /></span>
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p
                            className={`text-sm font-semibold ${
                              paymentState(p) === "rejected" ? "text-gray-400 line-through" : "text-green-700"
                            }`}
                          >
                            +{formatPrice(p.amount)}
                          </p>
                          <p className="text-xs text-gray-500 mt-0.5">{formatDate(p.payment_date)}</p>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="px-5 py-8 text-center text-sm text-gray-400">
                    ยังไม่มีการชำระเงิน
                  </p>
                )}
              </Card>
            </div>

            {/* Quick links */}
            <div>
              <h2 className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-3">
                ทางลัด
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <Link
                  href="/inventory"
                  className="flex items-center gap-3 bg-white rounded-lg border border-gray-200 px-5 py-4 hover:border-primary-400 hover:shadow-sm transition-all"
                >
                  <span className="text-2xl">🏍</span>
                  <div>
                    <p className="text-sm font-semibold text-gray-900">คลังสินค้า</p>
                    <p className="text-xs text-gray-500">จัดการรายการสต็อก / เพิ่มรถ</p>
                  </div>
                </Link>
                <Link
                  href="/finance"
                  className="flex items-center gap-3 bg-white rounded-lg border border-gray-200 px-5 py-4 hover:border-primary-400 hover:shadow-sm transition-all"
                >
                  <span className="text-2xl">📋</span>
                  <div>
                    <p className="text-sm font-semibold text-gray-900">ค่างวด</p>
                    <p className="text-xs text-gray-500">ติดตามการชำระเงิน</p>
                  </div>
                </Link>
                <Link
                  href="/payments"
                  className="flex items-center gap-3 bg-white rounded-lg border border-gray-200 px-5 py-4 hover:border-primary-400 hover:shadow-sm transition-all"
                >
                  <span className="text-2xl">💵</span>
                  <div>
                    <p className="text-sm font-semibold text-gray-900">รับชำระ</p>
                    <p className="text-xs text-gray-500">บันทึกการรับชำระเงิน</p>
                  </div>
                </Link>
              </div>
            </div>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
