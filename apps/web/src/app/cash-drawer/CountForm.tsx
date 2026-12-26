"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import DateInput from "@/components/DateInput";
import FormModal from "@/components/FormModal";
import { ApiError, apiFetch } from "@/lib/api";
import { formatDate, formatPrice, round2, sumMoney } from "@/lib/format";
import { confirm, toastSuccess } from "@/lib/swal";
import { useLatest } from "../payments/helpers";
import { Label, Notice, inputClass } from "../payments/ui";
import { Button, Difference, StatementTable, errorText, paymentDetail, paymentLabel } from "./parts";
import { PiecesInput, countedAmount, countedPieces, emptyCounted } from "./PiecesInput";
import { PARTS_SALES, type Drawer, type RoundPayment } from "./types";

/**
 * Which customers' cash is in the drawer. New payments start ticked. For one entered
 * after its day was counted nobody but the staff can know, so they have to choose.
 */
function PaymentTicks({
  payments,
  ticks,
  onChoose,
}: {
  payments: RoundPayment[];
  ticks: Record<string, boolean>;
  onChoose: (p: RoundPayment, inDrawer: boolean) => void;
}) {
  return (
    <ul className="max-h-72 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200">
      {payments.map((p) => {
        const row = (
          <>
            <span className="min-w-0 flex-1">
              <span className="block text-sm text-gray-900">
                {paymentLabel(p)}
                {!p.verified && <span className="ml-2 text-xs text-amber-700">รออนุมัติ</span>}
              </span>
              <span className="block text-xs text-gray-500">{paymentDetail(p)}</span>
            </span>
            <span className="whitespace-nowrap text-sm font-medium tabular-nums text-gray-900">{formatPrice(p.amount)}</span>
          </>
        );
        if (p.backdated) {
          return (
            <li key={p.id} className="bg-amber-50 px-3 py-2">
              <div className="flex items-start gap-3">{row}</div>
              <fieldset className="mt-1 flex flex-wrap gap-x-5 gap-y-1 text-xs text-amber-900">
                <legend className="mb-1">บันทึกย้อนหลังของวันที่นับเงินไปแล้ว เงินก้อนนี้</legend>
                {(
                  [
                    [false, "นับไปแล้วรอบก่อน"],
                    [true, "เพิ่งใส่เก๊ะรอบนี้"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={label} className="flex items-center gap-1.5">
                    <input type="radio" name={`backdated-${p.id}`} checked={ticks[p.id] === value} onChange={() => onChoose(p, value)} />
                    {label}
                  </label>
                ))}
              </fieldset>
            </li>
          );
        }
        return (
          <li key={p.id}>
            <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-gray-50">
              <input
                type="checkbox"
                checked={ticks[p.id] ?? p.included}
                onChange={(e) => onChoose(p, e.target.checked)}
                className="mt-1 rounded border-gray-300"
              />
              {row}
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/** Count the drawer. The first time it sets the amount the drawer starts with. */
export function CountForm({ drawer, onClose, onSaved }: { drawer: Drawer; onClose: () => void; onSaved: () => void }) {
  const isStart = !drawer.started;
  const [date, setDate] = useState(drawer.today);
  const [round, setRound] = useState(drawer.round);
  const [approvedBefore, setApprovedBefore] = useState(drawer.approved_before);
  const [loading, setLoading] = useState(false);
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const [counted, setCounted] = useState(emptyCounted);
  const [notes, setNotes] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const begin = useLatest();

  /** The figures up to a day. Ticks and pieces already entered are kept. */
  const load = useCallback(
    async (day: string) => {
      const isCurrent = begin();
      setLoading(true);
      try {
        const res = await apiFetch<{ data: Drawer }>(`/cash-drawer?date=${day}`);
        if (!isCurrent()) return;
        setRound(res.data.round);
        setApprovedBefore(res.data.approved_before);
      } catch (err) {
        if (isCurrent()) setError(errorText(err, "โหลดยอดไม่สำเร็จ"));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    [begin]
  );

  // Something may have come in since the page was opened
  useEffect(() => {
    load(drawer.today);
  }, [load, drawer.today]);

  const isTicked = (p: RoundPayment) => ticks[p.id] ?? p.included;
  const ticked = round.payments.filter(isTicked);
  const leftOut = round.payments.filter((p) => !isTicked(p));
  const changed = round2(sumMoney(ticked, (p) => p.amount) - sumMoney(round.payments.filter((p) => p.included), (p) => p.amount));
  const expected = round2(round.statement.expected + changed);
  const amount = countedAmount(counted);
  const difference = amount === null ? null : round2(amount - expected);
  // Approved money that should be there: staff must say why it isn't
  const needsReason = !isStart && leftOut.some((p) => p.verified && !p.backdated);
  const unanswered = round.payments.some((p) => p.backdated && ticks[p.id] === undefined);
  const lastDate = drawer.last?.date ?? "";
  const missingParts =
    !isStart && !round.entries.some((e) => e.category === PARTS_SALES && e.date === date && e.status !== "rejected");

  async function close() {
    const typed = amount !== null || notes || Object.keys(ticks).length > 0;
    if (typed && !(await confirm({ title: "ปิดโดยไม่ส่งยอดนับ?", confirmText: "ปิด", cancelText: "กลับไปนับต่อ", icon: "warning" }))) {
      return;
    }
    onClose();
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || loading) return;
    if (amount === null) return setError("กรุณากรอกจำนวนเงินที่นับได้ ถ้าไม่มีเงินให้ใส่ 0");
    if (unanswered) return setError("กรุณาเลือกว่าเงินที่บันทึกย้อนหลังนับไปแล้วรอบก่อน หรือเพิ่งใส่เก๊ะรอบนี้");
    if (needsReason && reason.trim().length < 3) return setError("กรุณาระบุเหตุผลที่เงินสดซึ่งอนุมัติแล้วไม่ได้อยู่ในเก๊ะ");
    if (!isStart && difference !== 0 && notes.trim().length < 3) return setError("เงินขาดหรือเกิน กรุณาระบุเหตุผลในหมายเหตุ");
    setSaving(true);
    setError(null);
    const body = {
      counted: amount,
      denominations: countedPieces(counted),
      notes: notes.trim() || undefined,
      payments: round.payments.map((p) => ({ id: p.id, verified: p.verified, included: isTicked(p) })),
      ...(isStart
        ? { approved_before: approvedBefore }
        : { date, expected, left_out_reason: needsReason ? reason.trim() : undefined }),
    };
    try {
      await apiFetch(isStart ? "/cash-drawer/start" : "/cash-drawer/counts", { method: "POST", body: JSON.stringify(body) });
      toastSuccess(isStart ? "ตั้งยอดเริ่มต้นแล้ว" : "ส่งยอดนับแล้ว รอผู้จัดการอนุมัติ");
      onSaved();
    } catch (err) {
      setError(errorText(err, "บันทึกไม่สำเร็จ"));
      setSaving(false);
      if (err instanceof ApiError && err.status === 409) load(date);
    }
  }

  return (
    <FormModal open onClose={close} title={isStart ? "ตั้งยอดเงินเริ่มต้นในเก๊ะ" : "นับเงินในเก๊ะ"} maxWidth="max-w-4xl">
      <form onSubmit={submit} className="space-y-5">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
          <div className="space-y-4">
            {isStart ? (
              <p className="text-sm text-gray-600">
                นับเงินที่มีในเก๊ะตอนนี้ ระบบจะเริ่มคิดจากยอดนี้ เงินที่อนุมัติก่อนหน้านี้ถือว่ารวมอยู่แล้ว
              </p>
            ) : (
              <div className="max-w-[12rem]">
                <Label required htmlFor="count-date">
                  นับของวันที่
                </Label>
                <DateInput
                  id="count-date"
                  required
                  value={date}
                  min={lastDate}
                  max={drawer.today}
                  onChange={(day) => {
                    setDate(day);
                    setError(null);
                    if (day) load(day);
                  }}
                  className={inputClass}
                />
              </div>
            )}
            <PiecesInput
              value={counted}
              onChange={(value) => {
                setCounted(value);
                setError(null);
              }}
            />
          </div>

          <div className={`space-y-4 ${loading ? "opacity-60" : ""}`}>
            {!isStart && (
              <div className="rounded-lg border border-gray-200 px-4 py-3">
                <StatementTable statement={{ ...round.statement, expected }} />
                {changed !== 0 && (
                  <p className="mt-1 text-xs text-gray-500">
                    ปรับตามรายการที่{changed < 0 ? "เอาติ๊กออก" : "ติ๊กเพิ่ม"} {formatPrice(Math.abs(changed))}
                  </p>
                )}
              </div>
            )}
            <dl className="space-y-1 rounded-lg bg-gray-50 px-4 py-3">
              <div className="flex items-baseline justify-between">
                <dt className="text-sm text-gray-600">นับได้</dt>
                <dd className="text-lg font-bold tabular-nums text-gray-900">{amount === null ? "—" : formatPrice(amount)}</dd>
              </div>
              {!isStart && difference !== null && (
                <div className="flex items-baseline justify-between">
                  <dt className="text-sm text-gray-600">เทียบกับที่ควรมี</dt>
                  <dd>
                    <Difference value={difference} className="text-lg font-bold" />
                  </dd>
                </div>
              )}
            </dl>
            {missingParts && !loading && (
              <Notice tone="warning">
                ยังไม่มียอดขายอะไหล่ของวันที่ {formatDate(date)} ถ้ามีเงินสดจากอะไหล่ ให้ปิดหน้านี้แล้วบันทึกก่อนนับ
              </Notice>
            )}
          </div>
        </div>

        {round.payments.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-gray-700">
              เงินสดจากลูกค้า
              <span className="ml-1 font-normal text-gray-500">
                {isStart ? "ที่ยังรออนุมัติ ติ๊กรายการที่เงินอยู่ในยอดที่นับแล้ว" : "เอาติ๊กออกถ้าลูกค้าโอน หรือยังไม่ได้จ่าย"}
              </span>
            </p>
            <PaymentTicks
              payments={round.payments}
              ticks={ticks}
              onChoose={(p, value) => {
                setTicks((prev) => ({ ...prev, [p.id]: value }));
                setError(null);
              }}
            />
            {needsReason && (
              <div>
                <Label required htmlFor="count-reason">
                  เงินที่อนุมัติแล้วแต่ไม่อยู่ในเก๊ะ เพราะอะไร
                </Label>
                <input
                  id="count-reason"
                  maxLength={500}
                  placeholder="เช่น ลูกค้าโอนเข้าบัญชีร้าน"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  className={inputClass}
                />
              </div>
            )}
          </div>
        )}

        <div>
          <Label required={!isStart && difference !== null && difference !== 0} htmlFor="count-notes">
            หมายเหตุ
          </Label>
          <input
            id="count-notes"
            maxLength={500}
            placeholder={difference ? "เงินขาดหรือเกินเพราะอะไร" : "ไม่บังคับ"}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className={inputClass}
          />
        </div>

        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-end gap-2 border-t border-gray-100 pt-4">
          <Button onClick={close}>ยกเลิก</Button>
          <Button type="submit" tone="primary" disabled={saving || loading}>
            {saving ? "กำลังบันทึก…" : isStart ? "เริ่มใช้ยอดนี้" : "ส่งให้ผู้จัดการอนุมัติ"}
          </Button>
        </div>
      </form>
    </FormModal>
  );
}
