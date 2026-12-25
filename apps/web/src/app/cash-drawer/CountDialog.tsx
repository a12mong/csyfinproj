"use client";

import { useState } from "react";
import FormModal from "@/components/FormModal";
import { ApiError, apiFetch } from "@/lib/api";
import { formatDate, formatDateTime, formatPrice, round2, sumMoney } from "@/lib/format";
import { toastSuccess } from "@/lib/swal";
import { Notice } from "../payments/ui";
import { Badge, Button, Difference, StatementTable, errorText, paymentDetail, paymentLabel } from "./parts";
import { EntryTable, approvable, type EntryActions } from "./EntryTable";
import { ReasonDialog } from "./ReasonDialog";
import type { CountDetail, Statement } from "./types";

function Pieces({ pieces }: { pieces: Record<string, number> }) {
  const rows = Object.entries(pieces).sort(([a], [b]) => Number(b) - Number(a));
  return (
    <p className="text-xs text-gray-500">
      {rows.map(([key, n]) => `${Number(key).toLocaleString("th-TH")} × ${n.toLocaleString("th-TH")}`).join(" · ")}
    </p>
  );
}

/** The totals kept with a returned count; its rows are in the open round again */
const totalsOnly = (count: CountDetail): Statement => {
  const line = (key: string, label: string, amount: number) => ({ key, label, amount, count: 0, pending: 0 });
  return {
    opening: count.opening,
    money_in: [line("in", "เงินเข้า", count.total_in)],
    money_out: [line("out", "เงินออก", count.total_out)],
    total_in: count.total_in,
    total_out: count.total_out,
    expected: count.expected,
    parts_transfer: 0,
  };
};

/** One count with everything behind its figures; the manager approves it here or sends it back. */
export function CountDialog({
  count,
  actions,
  isNewest,
  onClose,
  onChanged,
  onStale,
}: {
  count: CountDetail;
  actions: EntryActions;
  /** Only the newest count can be sent back: a later one opens with its amount */
  isNewest: boolean;
  onClose: () => void;
  onChanged: () => void;
  /** Someone changed what is shown here: load it again */
  onStale: () => void;
}) {
  // Payments rejected since the count whose cash was in the drawer when it was counted
  const [kept, setKept] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [returning, setReturning] = useState(false);

  const mine = count.counted_by.id === actions.userId;
  const waiting = count.status === "submitted";
  const pending = count.entries.filter((e) => e.status === "pending");
  const blocked = pending.length - approvable(pending, actions).length;
  const canApprove = waiting && actions.canApprove && (!mine || actions.approvesOwn) && blocked === 0;
  const canReturn = count.status !== "returned" && isNewest && (actions.canApprove || (waiting && mine));
  const leftOut = count.payments.filter((p) => p.kind === "left_out");
  const received = count.payments.filter((p) => p.kind === "received");
  const rejected = waiting ? received.filter((p) => p.rejected) : [];
  const keptAmount = sumMoney(rejected.filter((p) => kept[p.id]), (p) => p.amount);
  const expected = round2(count.expected + keptAmount);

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
        {
          approved: true,
          expected,
          entries: pending.map((e) => ({ id: e.id, updated_at: e.updated_at })),
          kept_payment_ids: rejected.filter((p) => kept[p.id]).map((p) => p.id),
        },
        `ปิดยอดเงินในเก๊ะวันที่ ${formatDate(count.date)} แล้ว`
      );
    } catch (err) {
      setError(errorText(err, "บันทึกไม่สำเร็จ"));
      setBusy(false);
      if (err instanceof ApiError && err.status === 409) onStale();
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
          {!count.is_start && (
            <div className="rounded-lg border border-gray-200 px-4 py-3">
              <StatementTable statement={count.statement ?? totalsOnly(count)} />
              {keptAmount > 0 && (
                <p className="mt-1 text-sm text-gray-700">
                  รวมเงินที่คืนลูกค้าหลังนับ {formatPrice(keptAmount)} เป็น <strong>{formatPrice(expected)}</strong>
                </p>
              )}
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
                    <Difference value={round2(count.counted - expected)} className="text-lg font-bold" />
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

        {rejected.length > 0 && (
          <Notice tone="warning">
            <p className="font-medium">รายการรับชำระที่ถูกปฏิเสธหลังนับเงิน</p>
            <p className="text-xs">ติ๊กถ้าเงินอยู่ในเก๊ะตอนนับ แล้วคืนลูกค้าหลังจากนั้น ถ้าเป็นการบันทึกผิดไม่ต้องติ๊ก</p>
            {rejected.map((p) => (
              <label key={p.id} className="mt-1 flex items-start gap-2">
                <input
                  type="checkbox"
                  checked={kept[p.id] ?? false}
                  disabled={!canApprove}
                  onChange={(e) => setKept((prev) => ({ ...prev, [p.id]: e.target.checked }))}
                  className="mt-1 rounded border-gray-300"
                />
                <span>
                  {paymentLabel(p)} {formatPrice(p.amount)} · {paymentDetail(p)}
                </span>
              </label>
            ))}
          </Notice>
        )}

        {leftOut.length > 0 && (
          <Notice tone="warning">
            <p className="font-medium">เงินสดจากลูกค้าที่ไม่นับรวม</p>
            <ul className="mt-1 space-y-1">
              {leftOut.map((p) => (
                <li key={p.id}>
                  {paymentLabel(p)} {formatPrice(p.amount)} · {paymentDetail(p)}
                  {p.note && <span className="block text-xs">{p.note}</span>}
                </li>
              ))}
            </ul>
          </Notice>
        )}

        {received.length > rejected.length && (
          <details className="rounded-lg border border-gray-200 px-4 py-2 text-sm">
            <summary className="cursor-pointer text-gray-700">
              {count.is_start ? "เงินสดรออนุมัติที่รวมอยู่ในยอดเริ่มต้น" : "เงินสดจากลูกค้าที่นับรวม"}{" "}
              {received.length - rejected.length} รายการ
            </summary>
            <ul className="mt-2 space-y-1">
              {received
                .filter((p) => !rejected.includes(p))
                .map((p) => (
                  <li key={p.id} className="flex justify-between gap-4">
                    <span className="min-w-0 text-gray-600">
                      {paymentLabel(p)} · {paymentDetail(p)}
                    </span>
                    <span className="whitespace-nowrap tabular-nums text-gray-900">{formatPrice(p.amount)}</span>
                  </li>
                ))}
            </ul>
          </details>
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
