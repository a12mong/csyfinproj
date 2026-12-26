"use client";

import { FormEvent, useState } from "react";
import type { ContractDetail, ScheduleEditPreview } from "@csyfinproj/shared";
import DateInput from "@/components/DateInput";
import { apiFetch } from "@/lib/api";
import { usePreview } from "@/lib/usePreview";
import { formatDate, formatPrice, interestRateLabel } from "@/lib/format";
import { alertError, confirm, toastSuccess } from "@/lib/swal";

const INPUT =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

/**
 * Edit a contract's schedule before its first installment starts. Principal and
 * interest rate are contract terms and stay fixed; the API checks every change
 * and says what range is allowed.
 */
export default function EditScheduleForm({
  contract,
  onSaved,
  onCancel,
}: {
  contract: ContractDetail;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const first = contract.installments[0];
  const [months, setMonths] = useState(String(contract.installments.length));
  const [firstDue, setFirstDue] = useState(first?.dueDate.slice(0, 10) ?? "");
  const [amount, setAmount] = useState(first ? String(Number(first.amountDue)) : "");
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const n = Number(months);
  const monthly = Number(amount);
  const complete = Number.isInteger(n) && n >= 1 && n <= 120 && firstDue !== "";
  const params = new URLSearchParams({ num_installments: months, first_due_date: firstDue });
  if (monthly > 0) params.set("monthly_amount", amount);
  const preview = usePreview<ScheduleEditPreview>(
    complete ? `/contracts/${contract.id}/schedule/preview?${params}` : null
  );

  const result = preview.data;
  const limits = result?.limits;
  const problems = result?.lockReason ? [result.lockReason] : result?.problems ?? [];
  const schedule = result?.schedule;
  const last = schedule?.rows[schedule.rows.length - 1];
  const canSave =
    complete && monthly > 0 && !preview.loading && !!schedule && problems.length === 0 && reason.trim().length >= 3;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSave || !schedule) return;
    const ok = await confirm({
      title: "บันทึกตารางค่างวดใหม่?",
      text: `${schedule.rows.length} งวด งวดละ ${formatPrice(schedule.monthlyAmount)} รวม ${formatPrice(schedule.totalAmount)} หลังบันทึกแล้วต้องพิมพ์สัญญาใหม่ให้ลูกค้า`,
      confirmText: "บันทึก",
    });
    if (!ok) return;

    setSaving(true);
    try {
      await apiFetch(`/contracts/${contract.id}/schedule`, {
        method: "PUT",
        body: JSON.stringify({
          num_installments: n,
          first_due_date: firstDue,
          monthly_amount: monthly,
          reason: reason.trim(),
          expected_updated_at: contract.updatedAt,
        }),
      });
      toastSuccess("แก้ตารางค่างวดแล้ว");
      onSaved();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "แก้ตารางค่างวดไม่สำเร็จ");
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <p className="text-sm text-gray-600">
        ยอดจัด {formatPrice(contract.totalPrincipal)} ดอกเบี้ย{" "}
        {interestRateLabel(contract.interestMethod, contract.interestRate)} แก้สองค่านี้ไม่ได้
        ถ้ากรอกผิดให้ยกเลิกสัญญาแล้วสร้างใหม่
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="edit-months" className="block text-sm font-medium text-gray-700 mb-1">
            จำนวนงวด
          </label>
          <input
            id="edit-months"
            type="number"
            min={1}
            max={limits?.maxInstallments ?? 120}
            value={months}
            onChange={(e) => setMonths(e.target.value)}
            className={INPUT}
          />
        </div>
        <div>
          <label htmlFor="edit-first-due" className="block text-sm font-medium text-gray-700 mb-1">
            วันครบกำหนดงวดแรก
          </label>
          <DateInput
            id="edit-first-due"
            required
            min={limits?.minFirstDueDate.slice(0, 10)}
            max={limits?.maxFirstDueDate.slice(0, 10)}
            value={firstDue}
            onChange={setFirstDue}
            className={INPUT}
          />
        </div>
      </div>

      <div>
        <label htmlFor="edit-amount" className="block text-sm font-medium text-gray-700 mb-1">
          ค่างวดต่อเดือน (บาท)
        </label>
        <div className="flex gap-2">
          <input
            id="edit-amount"
            type="number"
            min={0}
            step={0.01}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className={INPUT}
          />
          <button
            type="button"
            disabled={!limits || preview.loading}
            onClick={() => limits && setAmount(String(limits.standardMonthlyAmount))}
            className="shrink-0 px-3 py-2 text-sm font-medium text-primary-600 border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50"
          >
            ใช้ยอดตามสูตร
          </button>
        </div>
        {limits && !preview.loading && (
          <p className="mt-1 text-xs text-gray-500">
            ผ่อน {n} งวด ตั้งได้ {formatPrice(limits.minMonthlyAmount)} ถึง {formatPrice(limits.maxMonthlyAmount)}{" "}
            (ตามสูตร {formatPrice(limits.standardMonthlyAmount)})
          </p>
        )}
      </div>

      {preview.error && <p className="text-sm text-red-600">{preview.error}</p>}
      {!preview.loading && problems.length > 0 && (
        <ul role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 space-y-1">
          {problems.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}

      {schedule && last && !preview.loading && problems.length === 0 && (
        <div className="overflow-x-auto rounded-lg border border-gray-200">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-gray-50 text-gray-500">
                <th className="px-3 py-2 text-left font-medium" />
                <th className="px-3 py-2 text-right font-medium">เดิม</th>
                <th className="px-3 py-2 text-right font-medium">ใหม่</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {[
                ["จำนวนงวด", `${contract.installments.length} งวด`, `${schedule.rows.length} งวด`],
                ["ค่างวด", formatPrice(first?.amountDue), formatPrice(schedule.monthlyAmount)],
                ["งวดแรก", formatDate(first?.dueDate), formatDate(schedule.rows[0]?.dueDate)],
                [
                  "งวดสุดท้าย",
                  `${formatDate(contract.installments[contract.installments.length - 1]?.dueDate)}`,
                  `${formatDate(last.dueDate)}${last.amountDue !== schedule.monthlyAmount ? ` (${formatPrice(last.amountDue)})` : ""}`,
                ],
                ["ยอดผ่อนรวม", formatPrice(contract.totalAmount), formatPrice(schedule.totalAmount)],
              ].map(([label, before, after]) => (
                <tr key={label}>
                  <td className="px-3 py-2 text-gray-500">{label}</td>
                  <td className="px-3 py-2 text-right text-gray-600">{before}</td>
                  <td className={`px-3 py-2 text-right ${before === after ? "text-gray-600" : "font-semibold text-gray-900"}`}>
                    {after}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div>
        <label htmlFor="edit-reason" className="block text-sm font-medium text-gray-700 mb-1">
          เหตุผลที่แก้ <span className="text-red-500">*</span>
        </label>
        <input
          id="edit-reason"
          type="text"
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="เช่น ลูกค้าขอเลื่อนวันครบกำหนดเป็นวันที่ 1"
          className={INPUT}
        />
        <p className="mt-1 text-xs text-gray-500">บันทึกไว้ในประวัติการใช้งาน พร้อมตารางเดิมและชื่อผู้แก้</p>
      </div>

      <div className="flex gap-3 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
        >
          ยกเลิก
        </button>
        <button
          type="submit"
          disabled={!canSave || saving}
          className="flex-1 px-5 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
        >
          {saving ? "กำลังบันทึก…" : "บันทึกตารางใหม่"}
        </button>
      </div>
    </form>
  );
}
