"use client";

import { useState } from "react";
import FormModal from "@/components/FormModal";
import { apiFetch } from "@/lib/api";
import { formatDate, formatDateTime, formatPrice } from "@/lib/format";
import { toastSuccess } from "@/lib/swal";
import { Notice } from "../payments/ui";
import { Badge, Button, Difference, StatementTable, errorText, paymentDetail, paymentLabel } from "./parts";
import { EntryTable, approvable, type EntryActions } from "./EntryTable";
import { ReasonDialog } from "./ReasonDialog";
import type { CountDetail } from "./types";

function Pieces({ pieces }: { pieces: Record<string, number> }) {
  const rows = Object.entries(pieces).sort(([a], [b]) => Number(b) - Number(a));
  return (
    <p className="text-xs text-gray-500">
      {rows.map(([key, n]) => `${Number(key).toLocaleString("th-TH")} × ${n.toLocaleString("th-TH")}`).join(" · ")}
    </p>
  );
}

/** One count with everything behind its figures; the manager approves it here or sends it back. */
export function CountDialog({
  count,
  actions,
  isNewest,
  onClose,
  onChanged,
}: {
  count: CountDetail;
  actions: EntryActions;
  /** Only the newest count can be sent back: a later one opens with its amount */
  isNewest: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);

  const mine = count.counted_by.id === actions.userId;
  const waiting = count.status === "submitted";
  const pending = count.entries.filter((e) => e.status === "pending");
  const blocked = pending.length - approvable(pending, actions).length;
  const canApprove = waiting && actions.canApprove && (!mine || actions.approvesOwn) && blocked === 0;
  const canReturn = count.status !== "returned" && isNewest && (actions.canApprove || (waiting && mine));
  const outside = count.payments.filter((p) => p.kind === "left_out" || p.rejected);

  async function decide(body: Record<string, unknown>, done: string) {
    await apiFetch(`/cash-drawer/counts/${count.id}/decide`, { method: "POST", body: JSON.stringify(body) });
    toastSuccess(done);
    onChanged();
  }

  async function approve() {
    setBusy(true);
    setError(null);
    try {
      await decide(
        { approved: true, expected: count.expected, approve_entries: pending.length > 0 },
        `ปิดยอดเงินในเก๊ะวันที่ ${formatDate(count.date)} แล้ว`
      );
    } catch (err) {
      setError(errorText(err, "บันทึกไม่สำเร็จ"));
      setBusy(false);
    }
  }

  if (returning) {
    return (
      <ReasonDialog
        title={count.is_start ? "ตั้งยอดเริ่มต้นใหม่" : "ตีกลับให้นับใหม่"}
        summary={`${count.is_start ? "ยอดเริ่มต้น" : "ยอดนับ"}วันที่ ${formatDate(count.date)} · ${formatPrice(count.counted)}`}
        placeholder="เช่น ลืมนับเหรียญ"
        confirmText={count.is_start ? "ยกเลิกยอดนี้" : "ตีกลับ"}
        onClose={() => setReturning(false)}
        onSubmit={(reason) => decide({ approved: false, reason }, count.is_start ? "ยกเลิกยอดเริ่มต้นแล้ว" : "ตีกลับแล้ว ให้นับใหม่")}
      />
    );
  }

  return (
    <FormModal
      open
      onClose={onClose}
      title={`${count.is_start ? "ยอดเริ่มต้น" : "ยอดนับเงิน"}วันที่ ${formatDate(count.date)}`}
      maxWidth="max-w-4xl"
    >
      <div className="space-y-5">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          {count.statement && (
            <div className="rounded-lg border border-gray-200 px-4 py-3">
              <StatementTable statement={count.statement} />
            </div>
          )}
          <div className="space-y-3">
            <dl className="space-y-1 rounded-lg bg-gray-50 px-4 py-3">
              <div className="flex items-baseline justify-between">
                <dt className="text-sm text-gray-600">นับได้</dt>
                <dd className="text-lg font-bold tabular-nums text-gray-900">{formatPrice(count.counted)}</dd>
              </div>
              {!count.is_start && (
                <div className="flex items-baseline justify-between">
                  <dt className="text-sm text-gray-600">เทียบกับที่ควรมี</dt>
                  <dd>
                    <Difference value={count.difference} className="text-lg font-bold" />
                  </dd>
                </div>
              )}
              {count.denominations && <Pieces pieces={count.denominations} />}
            </dl>
            <div className="space-y-1 text-sm text-gray-600">
              <p>
                <Badge status={count.status} />
              </p>
              <p>
                นับโดย {count.counted_by.name} · {formatDateTime(count.counted_at)}
              </p>
              {count.decided_by && !count.is_start && (
                <p>
                  {count.status === "returned" ? "ตีกลับ" : "อนุมัติ"}โดย {count.decided_by.name} · {formatDateTime(count.decided_at)}
                </p>
              )}
              {count.notes && <p>หมายเหตุ: {count.notes}</p>}
              {count.decision_note && <p className="text-red-600">เหตุผลที่ตีกลับ: {count.decision_note}</p>}
            </div>
          </div>
        </div>

        {outside.length > 0 && (
          <Notice tone="warning">
            <p className="font-medium">เงินสดจากลูกค้าที่ไม่นับรวม</p>
            <ul className="mt-1 space-y-1">
              {outside.map((p) => (
                <li key={`${p.id}.${p.kind}`}>
                  {paymentLabel(p)} {formatPrice(p.amount)} · {paymentDetail(p)}
                  <span className="block text-xs">{p.note ?? "ปฏิเสธการรับชำระแล้ว"}</span>
                </li>
              ))}
            </ul>
          </Notice>
        )}

        {count.entries.length > 0 && (
          <div className="overflow-hidden rounded-lg border border-gray-200">
            <EntryTable entries={count.entries} actions={waiting ? actions : undefined} />
          </div>
        )}

        {waiting && actions.canApprove && mine && !actions.approvesOwn && (
          <Notice tone="info">คุณเป็นผู้นับเงินรอบนี้ ต้องให้ผู้อื่นที่มีสิทธิ์เป็นผู้อนุมัติ</Notice>
        )}
        {waiting && actions.canApprove && blocked > 0 && (
          <Notice tone="info">มี {blocked} รายการที่คุณบันทึกเอง ต้องให้ผู้อื่นที่มีสิทธิ์อนุมัติก่อน</Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex flex-wrap justify-end gap-2 border-t border-gray-100 pt-4">
          {canReturn && (
            <Button onClick={() => setReturning(true)} disabled={busy}>
              {count.is_start ? "ตั้งใหม่" : "ตีกลับให้นับใหม่"}
            </Button>
          )}
          {canApprove && (
            <Button tone="primary" onClick={approve} disabled={busy}>
              {busy ? "กำลังบันทึก…" : pending.length > 0 ? `อนุมัติยอดและ ${pending.length} รายการ` : "อนุมัติยอด"}
            </Button>
          )}
          {!canApprove && !canReturn && <Button onClick={onClose}>ปิดหน้าต่าง</Button>}
        </div>
      </div>
    </FormModal>
  );
}
