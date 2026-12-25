"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import PermissionGuard from "@/components/PermissionGuard";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatDate, formatDateTime, formatPrice, sumMoney } from "@/lib/format";
import { alertError, confirm, toastSuccess } from "@/lib/swal";
import { useLatest } from "../payments/helpers";
import { Notice } from "../payments/ui";
import { CountDialog } from "./CountDialog";
import { CountForm } from "./CountForm";
import { EntryForm, type EntryFormMode } from "./EntryForm";
import { EntryTable, approvable, type EntryActions } from "./EntryTable";
import { HistoryTab } from "./HistoryTab";
import { Badge, Button, Card, Difference, StatementTable, errorText, paymentDetail, paymentLabel } from "./parts";
import { ReasonDialog } from "./ReasonDialog";
import type { CountDetail, Drawer, Entry } from "./types";

type Tab = "now" | "history";

function DrawerContent() {
  const { user, hasAction } = useAuth();
  const canEdit = hasAction("cash_drawer", "edit");
  const canApprove = hasAction("cash_drawer", "approve_cash");
  const approvesOwn = hasAction("cash_drawer", "approve_own");

  const [tab, setTab] = useState<Tab>("now");
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Raised by every change made here: the figures and an open count are read again
  const [version, setVersion] = useState(0);
  const [form, setForm] = useState<EntryFormMode | null>(null);
  const [counting, setCounting] = useState(false);
  const [openCount, setOpenCount] = useState<CountDetail | null>(null);
  const [rejecting, setRejecting] = useState<Entry | null>(null);
  const begin = useLatest();
  const changed = () => setVersion((v) => v + 1);

  const load = useCallback(async () => {
    const isCurrent = begin();
    try {
      const res = await apiFetch<{ data: Drawer }>("/cash-drawer");
      if (!isCurrent()) return;
      setDrawer(res.data);
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(errorText(err, "โหลดยอดเงินในเก๊ะไม่สำเร็จ"));
    }
  }, [begin]);

  useEffect(() => {
    load();
  }, [load, version]);

  const showCount = useCallback(async (id: string) => {
    try {
      setOpenCount((await apiFetch<{ data: CountDetail }>(`/cash-drawer/counts/${id}`)).data);
    } catch (err) {
      alertError(errorText(err, "โหลดยอดนับไม่สำเร็จ"));
    }
  }, []);

  async function decideEntries(entries: Entry[], body: Record<string, unknown>, done: string) {
    await apiFetch("/cash-drawer/entries/decide", {
      method: "POST",
      body: JSON.stringify({ entries: entries.map((e) => ({ id: e.id, updated_at: e.updated_at })), ...body }),
    });
    toastSuccess(done);
  }

  /** Run a decision made from a list, then read everything again: also after a refusal, someone else may have decided. */
  async function fromList(run: () => Promise<void>) {
    try {
      await run();
    } catch (err) {
      alertError(errorText(err, "บันทึกไม่สำเร็จ"));
    }
    changed();
    if (openCount) showCount(openCount.id);
  }

  const summary = (entries: Entry[]) =>
    entries.length === 1
      ? `${entries[0]!.doc_number} · ${entries[0]!.description || entries[0]!.category_label} · ${formatPrice(entries[0]!.amount)}`
      : `${entries.length} รายการ รวม ${formatPrice(sumMoney(entries, (e) => e.amount))}`;

  const actions: EntryActions = {
    userId: user?.id,
    canEdit,
    canApprove,
    approvesOwn,
    onApprove: async (entries) => {
      const ok = await confirm({ title: "อนุมัติรายการเงินในเก๊ะ?", text: summary(entries), confirmText: "อนุมัติ" });
      if (!ok) return;
      await fromList(() =>
        decideEntries(entries, { approved: true }, `อนุมัติ ${entries.length} รายการแล้ว`)
      );
    },
    onReject: setRejecting,
    onTakeBack: async (entry) => {
      const ok = await confirm({ title: "ยกเลิกรายการนี้?", text: summary([entry]), confirmText: "ยกเลิกรายการ", cancelText: "ไม่ยกเลิก", icon: "warning" });
      if (ok) await fromList(() => decideEntries([entry], { approved: false }, "ยกเลิกรายการแล้ว"));
    },
    onEdit: (entry) => setForm({ kind: "edit", entry }),
  };

  const round = drawer?.round;
  const toApprove = round ? approvable(round.entries, actions) : [];
  const unpaid = round?.payments.filter((p) => !p.included) ?? [];
  const inDrawer = round?.payments.filter((p) => p.included) ?? [];
  const countedToday = drawer?.last !== null && !drawer?.last?.is_start && drawer?.last?.date === drawer?.today;

  return (
    // gap and not space-y, whose margin would push the dialogs below off the top of the screen
    <div className="flex flex-col gap-6 px-8 py-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">รายการเบ็ดเตล็ด</h1>
          <p className="mt-1 text-sm text-gray-500">เงินสดเข้าออก ยอดขายอะไหล่ และการนับเงินประจำวัน</p>
        </div>
        {drawer?.started && canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setForm({ kind: "new", direction: "cash_in" })}>+ เงินเข้า</Button>
            <Button onClick={() => setForm({ kind: "new", direction: "cash_out" })}>− เงินออก</Button>
            <Button onClick={() => setForm({ kind: "parts" })}>ยอดขายอะไหล่</Button>
            <Button tone="primary" disabled={countedToday} onClick={() => setCounting(true)}>
              {countedToday ? "นับเงินของวันนี้แล้ว" : "นับเงิน"}
            </Button>
          </div>
        )}
      </div>

      {error && <Notice tone="error">{error}</Notice>}
      {!drawer && !error && <div className="h-64 animate-pulse rounded-xl bg-gray-100" />}

      {drawer && !drawer.started && (
        <Card title="เริ่มใช้หน้ารายการเบ็ดเตล็ด">
          <div className="space-y-3 px-5 py-5 text-sm text-gray-600">
            <p>นับเงินที่มีในเก๊ะตอนนี้หนึ่งครั้งเพื่อตั้งยอดเริ่มต้น หลังจากนั้นระบบจะบอกได้ว่าแต่ละวันควรมีเงินเท่าไร</p>
            {canApprove ? (
              <Button tone="primary" onClick={() => setCounting(true)}>
                ตั้งยอดเริ่มต้น
              </Button>
            ) : (
              <p>ให้ผู้จัดการที่มีสิทธิ์อนุมัติรายการเบ็ดเตล็ดเป็นผู้ตั้งยอด</p>
            )}
          </div>
        </Card>
      )}

      {drawer?.started && (
        <div className="flex gap-1 border-b border-gray-200">
          {(
            [
              ["now", "ตอนนี้"],
              ["history", "ประวัติการนับ"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={tab === key}
              onClick={() => setTab(key)}
              className={`-mb-px border-b-2 px-4 py-2 text-sm font-medium transition-colors ${
                tab === key ? "border-primary-600 text-primary-700" : "border-transparent text-gray-500 hover:text-gray-800"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      )}

      {drawer?.started && tab === "history" && <HistoryTab today={drawer.today} version={version} onOpen={showCount} />}

      {drawer?.started && round && tab === "now" && (
        <>
          {drawer.returned && (
            <Notice tone="warning">
              ยอดนับวันที่ {formatDate(drawer.returned.date)} ถูกตีกลับโดย {drawer.returned.decided_by?.name}:{" "}
              {drawer.returned.decision_note} กรุณานับใหม่
            </Notice>
          )}

          {drawer.waiting.length > 0 && (
            <Card title="ยอดนับรอผู้จัดการอนุมัติ">
              <ul className="divide-y divide-gray-100">
                {drawer.waiting.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                    <span>
                      <span className="font-medium text-gray-900">วันที่ {formatDate(c.date)}</span>
                      <span className="block text-xs text-gray-500">
                        นับโดย {c.counted_by.name} · {formatDateTime(c.counted_at)}
                      </span>
                    </span>
                    <span className="tabular-nums text-gray-700">
                      ควรมี {formatPrice(c.expected)} · นับได้ {formatPrice(c.counted)} ·{" "}
                      <Difference value={c.difference} className="font-semibold" />
                    </span>
                    <Button onClick={() => showCount(c.id)}>{canApprove ? "ตรวจและอนุมัติ" : "ดูรายละเอียด"}</Button>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(20rem,1fr)_2fr]">
            <Card title="ควรมีในเก๊ะตอนนี้">
              <div className="px-5 py-4">
                <p className={`text-3xl font-bold tabular-nums ${round.statement.expected < 0 ? "text-red-600" : "text-gray-900"}`}>
                  {formatPrice(round.statement.expected)}
                </p>
                {drawer.last && (
                  <p className="mb-3 mt-1 text-xs text-gray-500">
                    นับตั้งแต่{drawer.last.is_start ? "ตั้งยอดเริ่มต้น" : "การนับครั้งก่อน"} {formatDateTime(drawer.last.counted_at)}
                  </p>
                )}
                <StatementTable statement={round.statement} />
                {round.statement.expected < 0 && (
                  <div className="mt-3">
                    <Notice tone="error">เงินออกมากกว่าเงินที่มี น่าจะยังบันทึกเงินเข้าไม่ครบ</Notice>
                  </div>
                )}
              </div>
            </Card>

            <div className="min-w-0 space-y-6">
              <Card
                title="เงินเข้าออกตั้งแต่นับครั้งก่อน"
                action={
                  toApprove.length > 1 && (
                    <button
                      type="button"
                      onClick={() => actions.onApprove(toApprove)}
                      className="text-sm font-medium text-green-700 hover:underline"
                    >
                      อนุมัติทั้งหมด {toApprove.length} รายการ
                    </button>
                  )
                }
              >
                <EntryTable entries={round.entries} actions={actions} />
              </Card>

              {(inDrawer.length > 0 || unpaid.length > 0 || round.handed_back.length > 0) && (
                <Card
                  title="เงินสดจากลูกค้า"
                  action={
                    hasAction("payments", "view") && (
                      <Link href="/payments" className="text-sm font-medium text-primary-600 hover:underline">
                        ไปหน้ารับชำระ
                      </Link>
                    )
                  }
                >
                  <ul className="divide-y divide-gray-50">
                    {[...inDrawer, ...unpaid].map((p) => (
                      <li key={p.id} className="flex items-start justify-between gap-4 px-5 py-2.5 text-sm">
                        <span className="min-w-0">
                          <span className="block text-gray-900">{paymentLabel(p)}</span>
                          <span className="block text-xs text-gray-500">{paymentDetail(p)}</span>
                          {!p.included && (
                            <span className="block text-xs text-amber-700">
                              ยังไม่นับรวม: {p.backdated ? "บันทึกย้อนหลังของวันที่นับไปแล้ว ระบบจะถามตอนนับเงิน" : "ลูกค้ายังไม่ได้จ่าย และยังรออนุมัติ"}
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className={`tabular-nums ${p.included ? "text-green-700" : "text-gray-400"}`}>
                            {p.included && "+ "}
                            {formatPrice(p.amount)}
                          </span>
                          {!p.verified && <Badge status="pending" />}
                        </span>
                      </li>
                    ))}
                    {round.handed_back.map((p) => (
                      <li key={p.id} className="flex items-start justify-between gap-4 px-5 py-2.5 text-sm">
                        <span className="min-w-0">
                          <span className="block text-gray-900">{paymentLabel(p)}</span>
                          <span className="block text-xs text-gray-500">{paymentDetail(p)}</span>
                          <span className="block text-xs text-red-600">ถูกปฏิเสธหลังนับเงินไปแล้ว ถือว่าคืนลูกค้า</span>
                        </span>
                        <span className="shrink-0 tabular-nums text-red-600">− {formatPrice(p.amount)}</span>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          </div>
        </>
      )}

      {drawer && counting && (
        <CountForm
          drawer={drawer}
          onClose={() => {
            setCounting(false);
            // What made someone give up may be that another person was faster
            changed();
          }}
          onSaved={() => {
            setCounting(false);
            changed();
          }}
        />
      )}
      {openCount && !form && !rejecting && (
        <CountDialog
          key={openCount.id}
          count={openCount}
          actions={actions}
          isNewest={openCount.id === drawer?.last?.id}
          onClose={() => setOpenCount(null)}
          onChanged={() => {
            setOpenCount(null);
            changed();
          }}
          onStale={() => {
            showCount(openCount.id);
            changed();
          }}
        />
      )}
      {drawer && form && (
        <EntryForm
          mode={form}
          drawer={drawer}
          onClose={() => setForm(null)}
          onSaved={() => {
            setForm(null);
            changed();
            if (openCount) showCount(openCount.id);
          }}
        />
      )}
      {rejecting && (
        <ReasonDialog
          title="ปฏิเสธรายการเงินในเก๊ะ"
          summary={summary([rejecting])}
          placeholder="เช่น ยอดไม่ตรงใบเสร็จ"
          confirmText="ยืนยันปฏิเสธ"
          onClose={() => setRejecting(null)}
          onSubmit={async (reason) => {
            await decideEntries([rejecting], { approved: false, reason }, "ปฏิเสธรายการแล้ว");
            setRejecting(null);
            changed();
            if (openCount) showCount(openCount.id);
          }}
        />
      )}
    </div>
  );
}

export default function CashDrawerPage() {
  return (
    <PermissionGuard page="cash_drawer">
      <DashboardLayout>
        <DrawerContent />
      </DashboardLayout>
    </PermissionGuard>
  );
}
