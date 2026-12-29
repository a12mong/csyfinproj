"use client";

import { useEffect, useState, useCallback } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import PermissionGuard from "@/components/PermissionGuard";
import { apiFetch } from "@/lib/api";
import { toastSuccess, alertError, alertInfo } from "@/lib/swal";
import { TH, formatDateTime } from "@/lib/format";
import { useAuth } from "@/contexts/AuthContext";
import { AccountCards } from "./AccountCards";
import { Badge, Button, Card, EmptyRow, HeadRow, Input, LoadingRows, Notice, PageHeader, Pager, Th, type Tone } from "@/components/ui";

// ─── Types ────────────────────────────────────────────────────────────────────

interface NotificationLog {
  id: string;
  channel: string;
  message: string;
  status: string;
  sentAt: string | null;
  createdAt: string;
  customer: { id: string; name: string; phone: string } | null;
}

interface LogsResponse {
  data: NotificationLog[];
  total: number;
  page: number;
  pageSize: number;
}

// ─── Constants ────────────────────────────────────────────────────────────────

const PAGE_SIZE = 20;

const STATUS_TONES: Record<string, Tone> = {
  sent: "green",
  failed: "red",
  pending: "amber",
};

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function LineSettingsPage() {
  const { user, hasAction } = useAuth();
  const canSendReminder = hasAction("finance", "send_reminder");
  const isAdmin = user?.role === "admin";

  const [logs, setLogs] = useState<NotificationLog[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsError, setLogsError] = useState<string | null>(null);

  const [sending, setSending] = useState(false);

  // System settings (LINE OA Basic ID)
  const [oaBasicId, setOaBasicId] = useState("");
  const [savedOaBasicId, setSavedOaBasicId] = useState("");
  const [oaLoaded, setOaLoaded] = useState(false);
  const [savingOa, setSavingOa] = useState(false);

  useEffect(() => {
    apiFetch<{ data: Array<{ key: string; value: string }> }>("/settings")
      .then((res) => {
        const row = res.data.find((s) => s.key === "line_oa_basic_id");
        setOaBasicId(row?.value ?? "");
        setSavedOaBasicId(row?.value ?? "");
      })
      .catch(() => {})
      .finally(() => setOaLoaded(true));
  }, []);

  async function handleSaveOaBasicId() {
    setSavingOa(true);
    try {
      await apiFetch("/settings/line_oa_basic_id", {
        method: "PUT",
        body: JSON.stringify({ value: oaBasicId }),
      });
      setSavedOaBasicId(oaBasicId.trim());
      toastSuccess("บันทึก LINE OA Basic ID เรียบร้อยแล้ว");
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกการตั้งค่าไม่สำเร็จ");
    } finally {
      setSavingOa(false);
    }
  }

  // Fetch LINE notification logs
  const fetchLogs = useCallback(async (page: number) => {
    setLogsLoading(true);
    setLogsError(null);
    try {
      const params = new URLSearchParams({
        channel: "line",
        page: String(page),
      });
      const res = await apiFetch<LogsResponse>(`/notifications/logs?${params}`);
      setLogs(res.data);
      setLogsTotal(res.total);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : "โหลดประวัติไม่สำเร็จ");
    } finally {
      setLogsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLogs(logsPage);
  }, [logsPage, fetchLogs]);

  async function handleSendReminders() {
    setSending(true);
    try {
      const res = await apiFetch<{
        data: { sent: number; failed: number; failures: Array<{ reason: string; count: number }> };
      }>(
        "/notifications/send-reminders",
        {
          method: "POST",
          body: JSON.stringify({ channel: "line" }),
        }
      );
      const { sent, failed, failures } = res.data;
      if (sent + failed === 0) {
        alertInfo("ไม่มีงวดที่เกินกำหนด", "ไม่ได้ส่งข้อความถึงลูกค้ารายใด");
      } else if (failed === 0) {
        toastSuccess(`ส่งแจ้งเตือนแล้ว ${sent} งวด`);
      } else {
        alertInfo(
          `ส่งแจ้งเตือนแล้ว ${sent} งวด ไม่สำเร็จ ${failed} งวด`,
          failures.map((f) => `${f.reason} (${f.count})`).join(", ")
        );
      }
      // Refresh logs
      fetchLogs(1);
      setLogsPage(1);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ส่งแจ้งเตือนไม่สำเร็จ");
    } finally {
      setSending(false);
    }
  }

  return (
    <PermissionGuard page="settings">
      <DashboardLayout>
        <div className="px-8 py-6">
          {/* Header */}
          <PageHeader
            title="ตั้งค่า LINE"
            note="การเชื่อมต่อ LINE และการส่งแจ้งเตือนถึงลูกค้า"
            trail={[{ href: "/settings", label: "ตั้งค่า" }]}
            here="LINE"
          />

          <AccountCards canEdit={isAdmin} basicId={savedOaBasicId} />

          {/* LINE OA Basic ID Setting */}
          <Card className="p-6 mb-6">
            <h2 className="text-sm font-semibold text-gray-900 mb-1">
              LINE OA Basic ID
            </h2>
            <p className="text-xs text-gray-500 mb-4">
              Basic ID ของ LINE Official Account (เช่น @400rbdse) — ใช้สร้าง QR Code
              เชื่อมบัญชีลูกค้าแบบสแกนแล้วกดส่งข้อความรหัสได้ทันที โดยไม่ต้อง LINE Login
            </p>
            <div className="flex gap-2 max-w-md">
              <Input
                placeholder="@yourOAid"
                value={oaBasicId}
                onChange={(e) => setOaBasicId(e.target.value)}
                disabled={!oaLoaded || !isAdmin}
                className="flex-1 font-mono"
              />
              {isAdmin && (
                <Button onClick={handleSaveOaBasicId} disabled={savingOa || !oaLoaded} variant="primary">
                  {savingOa ? "กำลังบันทึก…" : "บันทึก"}
                </Button>
              )}
            </div>
            {oaLoaded && !oaBasicId.trim() && (
              <p className="mt-2 text-xs text-amber-600">
                ⚠ ยังไม่ได้ตั้งค่า — หน้าลูกค้าจะใช้วิธีเชื่อมต่อแบบ LINE Login (LIFF) แทน
              </p>
            )}
          </Card>

          {/* Send Reminders Section */}
          <Card className="p-6 mb-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-gray-900 mb-1">
                  แจ้งเตือนงวดที่เกินกำหนด
                </h2>
                <p className="text-sm text-gray-500">
                  ส่งข้อความ LINE ถึงลูกค้าทุกรายที่มีงวดเกินกำหนด (สัญญาที่กำลังผ่อน)
                  ลูกค้าที่ยังไม่เชื่อม LINE จะส่งไม่สำเร็จ เพราะยังไม่ได้เปิดใช้ SMS/อีเมล
                </p>
              </div>
              {canSendReminder && (
                <Button onClick={handleSendReminders} disabled={sending} variant="success" className="shrink-0">
                  {sending ? "กำลังส่ง…" : "ส่งแจ้งเตือน"}
                </Button>
              )}
            </div>
          </Card>

          {/* Notification Logs */}
          <Card
            title="ประวัติการส่งข้อความ LINE"
            action={
              <p className="text-sm text-gray-500 mt-0.5">
                {logsTotal} รายการ
              </p>
            }
          >
            {logsError && (
              <Notice tone="error" className="mx-6 mt-4">{logsError}</Notice>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <HeadRow>
                    <Th>ลูกค้า</Th>
                    <Th>ข้อความ</Th>
                    <Th>สถานะ</Th>
                    <Th>วันเวลา</Th>
                  </HeadRow>
                </thead>
                <tbody>
                  {logsLoading ? (
                    <LoadingRows columns={4} rows={5} />
                  ) : logs.length === 0 ? (
                    <EmptyRow columns={4}>ยังไม่มีประวัติการส่งข้อความ LINE</EmptyRow>
                  ) : (
                    logs.map((log) => (
                      <tr
                        key={log.id}
                        className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                      >
                        <td className="px-5 py-3 font-medium text-gray-900">
                          {log.customer?.name ?? "-"}
                        </td>
                        <td className="px-5 py-3 text-gray-600 max-w-xs truncate">
                          {log.message}
                        </td>
                        <td className="px-5 py-3">
                          <Badge tone={STATUS_TONES[log.status] ?? "gray"}>
                            {TH.notificationStatus[log.status] ?? log.status}
                          </Badge>
                        </td>
                        <td className="px-5 py-3 text-gray-500 text-xs">
                          {formatDateTime(log.sentAt ?? log.createdAt)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            <Pager inCard page={logsPage} pageSize={PAGE_SIZE} total={logsTotal} disabled={logsLoading} onChange={setLogsPage} />
          </Card>
        </div>
      </DashboardLayout>
    </PermissionGuard>
  );
}
