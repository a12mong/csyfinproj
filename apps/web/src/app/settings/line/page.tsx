"use client";

import { useEffect, useState, useCallback } from "react";
import DashboardLayout from "@/components/DashboardLayout";
import PermissionGuard from "@/components/PermissionGuard";
import { apiFetch } from "@/lib/api";
import { toastSuccess, alertError, alertInfo } from "@/lib/swal";
import { TH, formatDateTime } from "@/lib/format";
import { useAuth } from "@/contexts/AuthContext";
import { Badge, Button, EmptyRow, HeadRow, Input, LoadingRows, Notice, PageHeader, Pager, Th, type Tone } from "@/components/ui";

// ─── Types ────────────────────────────────────────────────────────────────────

interface LineStatus {
  configured: boolean;
  hasAccessToken: boolean;
  hasChannelSecret: boolean;
  webhookUrl: string;
}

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
  const [lineStatus, setLineStatus] = useState<LineStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const [logs, setLogs] = useState<NotificationLog[]>([]);
  const [logsTotal, setLogsTotal] = useState(0);
  const [logsPage, setLogsPage] = useState(1);
  const [logsLoading, setLogsLoading] = useState(true);
  const [logsError, setLogsError] = useState<string | null>(null);

  const [sending, setSending] = useState(false);

  // System settings (LINE OA Basic ID)
  const [oaBasicId, setOaBasicId] = useState("");
  const [oaLoaded, setOaLoaded] = useState(false);
  const [savingOa, setSavingOa] = useState(false);

  useEffect(() => {
    apiFetch<{ data: Array<{ key: string; value: string }> }>("/settings")
      .then((res) => {
        const row = res.data.find((s) => s.key === "line_oa_basic_id");
        setOaBasicId(row?.value ?? "");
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
      toastSuccess("บันทึก LINE OA Basic ID เรียบร้อยแล้ว");
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกการตั้งค่าไม่สำเร็จ");
    } finally {
      setSavingOa(false);
    }
  }

  // Fetch LINE config status
  useEffect(() => {
    setStatusLoading(true);
    apiFetch<{ data: LineStatus }>("/notifications/line-status")
      .then((res) => setLineStatus(res.data))
      .catch(() => setLineStatus(null))
      .finally(() => setStatusLoading(false));
  }, []);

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

          {/* Connection Status Card */}
          <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
            <h2 className="text-sm font-semibold text-gray-900 mb-4">
              สถานะการเชื่อมต่อ
            </h2>
            {statusLoading ? (
              <div className="space-y-3">
                <div className="h-4 bg-gray-100 rounded animate-pulse w-48" />
                <div className="h-4 bg-gray-100 rounded animate-pulse w-64" />
              </div>
            ) : lineStatus ? (
              <div className="space-y-3">
                <div className="flex items-center gap-3">
                  <span
                    className={`w-2.5 h-2.5 rounded-full ${
                      lineStatus.configured ? "bg-green-500" : "bg-yellow-500"
                    }`}
                  />
                  <span className="text-sm text-gray-700">
                    {lineStatus.configured
                      ? "เชื่อมต่อ LINE แล้ว"
                      : "ยังตั้งค่า LINE ไม่ครบ"}
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
                  <div className="flex items-center gap-2 text-sm">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        lineStatus.hasAccessToken
                          ? "bg-green-500"
                          : "bg-gray-400"
                      }`}
                    />
                    <span className="text-gray-600">Channel Access Token</span>
                    <span
                      className={`text-xs font-medium ${
                        lineStatus.hasAccessToken
                          ? "text-green-600"
                          : "text-gray-400"
                      }`}
                    >
                      {lineStatus.hasAccessToken
                        ? "ตั้งค่าแล้ว"
                        : "ยังไม่ได้ตั้งค่า"}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-sm">
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        lineStatus.hasChannelSecret
                          ? "bg-green-500"
                          : "bg-gray-400"
                      }`}
                    />
                    <span className="text-gray-600">Channel Secret</span>
                    <span
                      className={`text-xs font-medium ${
                        lineStatus.hasChannelSecret
                          ? "text-green-600"
                          : "text-gray-400"
                      }`}
                    >
                      {lineStatus.hasChannelSecret
                        ? "ตั้งค่าแล้ว"
                        : "ยังไม่ได้ตั้งค่า"}
                    </span>
                  </div>
                </div>
                <div className="mt-3 p-3 bg-gray-50 rounded-lg">
                  <p className="text-xs text-gray-500 mb-1">
                    Webhook URL (นำไปวางใน LINE Developers Console → Messaging API)
                  </p>
                  <div className="flex items-center gap-2">
                    <code className="text-sm text-gray-700 break-all flex-1">
                      {lineStatus.webhookUrl}
                    </code>
                    <Button
                      onClick={() => {
                        navigator.clipboard
                          .writeText(lineStatus.webhookUrl)
                          .then(() => toastSuccess("คัดลอก Webhook URL แล้ว"));
                      }}
                      size="sm"
                      className="shrink-0"
                    >
                      คัดลอก
                    </Button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-gray-400">
                    หมายเหตุ: LINE ต้องเข้าถึง URL นี้ได้จากอินเทอร์เน็ต (HTTPS) —
                    localhost ใช้ทดสอบกับ LINE จริงไม่ได้ ต้องใช้โดเมนที่ deploy แล้วหรือ tunnel เช่น ngrok
                  </p>
                </div>

                {/* LINE-side configuration checklist */}
                <div className="mt-3 rounded-lg border border-gray-200 p-4">
                  <p className="text-xs font-semibold text-gray-700 mb-2">
                    ✅ Checklist การตั้งค่าฝั่ง LINE (ทำครั้งเดียว)
                  </p>
                  <ul className="text-xs text-gray-600 space-y-1.5 list-disc pl-4">
                    <li>
                      <b>LINE Developers Console</b> → Messaging API: วาง Webhook URL ด้านบน
                      แล้วเปิด <b>Use webhook = ON</b> (กด Verify เพื่อทดสอบได้)
                    </li>
                    <li>
                      Channel ต้องเป็นของ OA เดียวกับ <b>LINE OA Basic ID</b> ที่ตั้งไว้ด้านล่าง
                      (token/secret คนละ OA = ข้อความไม่เข้าระบบ)
                    </li>
                    <li>
                      <b>LINE OA Manager</b> (manager.line.biz) → ตั้งค่าการตอบกลับ:
                      ปิด <b>ตอบกลับอัตโนมัติ (Auto-response)</b> เพื่อไม่ให้ตอบซ้อนกับระบบ
                      (เปิดโหมด Chat ควบคู่กับ Webhook ได้ แอดมินยังคุยกับลูกค้าได้ปกติ)
                    </li>
                    <li>
                      แนะนำตั้ง <b>Greeting message</b> ตอน Add Friend เช่น
                      &quot;หากมาเชื่อมต่อบัญชี กรุณากดส่งข้อความรหัสที่เตรียมไว้ให้ได้เลยครับ&quot;
                    </li>
                  </ul>
                </div>
                {!lineStatus.configured && (
                  <Notice tone="warning" className="mt-3">
                    ต้องตั้งค่า{" "}
                    <code className="font-mono text-xs bg-yellow-100 px-1 py-0.5 rounded">LINE_CHANNEL_ACCESS_TOKEN</code> และ{" "}
                    <code className="font-mono text-xs bg-yellow-100 px-1 py-0.5 rounded">LINE_CHANNEL_SECRET</code>{" "}
                    บนเซิร์ฟเวอร์ก่อน จึงจะส่งข้อความ LINE ได้
                  </Notice>
                )}
              </div>
            ) : (
              <div className="text-sm text-gray-500">
                โหลดสถานะการเชื่อมต่อ LINE ไม่สำเร็จ
              </div>
            )}
          </div>

          {/* LINE OA Basic ID Setting */}
          <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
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
          </div>

          {/* Send Reminders Section */}
          <div className="bg-white rounded-xl border border-gray-200 p-6 mb-6">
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
          </div>

          {/* Notification Logs */}
          <div className="bg-white rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100">
              <h2 className="text-sm font-semibold text-gray-900">
                ประวัติการส่งข้อความ LINE
              </h2>
              <p className="text-sm text-gray-500 mt-0.5">
                {logsTotal} รายการ
              </p>
            </div>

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
          </div>
        </div>
      </DashboardLayout>
    </PermissionGuard>
  );
}
