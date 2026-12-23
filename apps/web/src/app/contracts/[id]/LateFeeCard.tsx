"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { ContractDetail, ContractLateFees, LateFeeLine } from "@csyfinproj/shared";
import FormModal from "@/components/FormModal";
import LateFeeFields, { fromLateFeeForm, lateFeeError, toLateFeeForm } from "@/components/LateFeeFields";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatDate, formatPrice, toNum, todayLocalISO } from "@/lib/format";
import { alertError, toastSuccess } from "@/lib/swal";

/**
 * What the API adds for the card. Optional: an API that is still on the version
 * before these fields simply doesn't send them.
 */
type FeeLine = LateFeeLine & {
  /** Taken off this installment's fee because too much was received on another */
  credit_applied?: number;
};
type ContractFees = Omit<ContractLateFees, "lines"> & {
  lines: FeeLine[];
  /** Received beyond every fee of the contract */
  overpaid?: number;
  /** Staff chose "no late fee" for this contract; false = never set */
  decided_none?: boolean;
  waivers?: Array<{
    installment_number: number;
    amount: number;
    reason: string;
    created_by: { id: string; name: string } | null;
    created_at: string;
  }>;
};

/** A contract's late fees: what is owed per installment, the terms, and waiving. */
export default function LateFeeCard({ contract, onChanged }: { contract: ContractDetail; onChanged: () => void }) {
  const { hasAction } = useAuth();
  const open = contract.status === "active" || contract.status === "defaulted";
  const canManage = open && hasAction("contracts", "late_fee");
  const [fees, setFees] = useState<ContractFees | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [waiving, setWaiving] = useState<FeeLine | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ data: ContractFees }>(`/late-fees/contracts/${contract.id}`);
      setFees(res.data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "โหลดค่าปรับไม่สำเร็จ");
    }
  }, [contract.id]);

  // Again when the contract changes: a new status or schedule moves the fees
  useEffect(() => {
    load();
  }, [load, contract]);

  function saved(next: ContractFees) {
    setFees(next);
    setEditing(false);
    setWaiving(null);
    // Waiving the last fee can close the contract
    onChanged();
  }

  return (
    <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
      <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold text-gray-900">ค่าปรับชำระล่าช้า</h2>
        {canManage && fees && (
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="px-3 py-1.5 text-xs font-medium text-primary-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
          >
            {fees.terms ? "แก้เงื่อนไขค่าปรับ" : "ตั้งค่าปรับ"}
          </button>
        )}
      </div>

      <div className="px-5 py-4 text-sm space-y-3">
        {error && <p className="text-red-600">{error}</p>}
        {fees && (
          <>
            <p className="text-gray-600">
              {fees.terms
                ? `คิด ${fees.terms.text}`
                : fees.decided_none
                  ? "ไม่คิดค่าปรับ (กำหนดไว้กับสัญญานี้)"
                  : "ยังไม่ได้ตั้งค่าปรับให้สัญญานี้ จึงไม่คิดค่าปรับ"}
              {fees.terms && fees.from && ` เฉพาะงวดที่ครบกำหนดตั้งแต่ ${formatDate(fees.from)}`}
            </p>
            {(fees.overpaid ?? 0) > 0 && (
              <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-amber-800">
                รับค่าปรับเกิน {formatPrice(fees.overpaid)} ต้องคืนลูกค้าหรือตกลงกับลูกค้า (ทำนอกระบบ)
              </p>
            )}
            {fees.lines.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-gray-500 border-b border-gray-100">
                      <th className="py-2 text-left font-medium">งวด</th>
                      <th className="py-2 text-right font-medium">ช้า (วัน)</th>
                      <th className="py-2 text-right font-medium">ค่าปรับ</th>
                      <th className="py-2 text-right font-medium">รับแล้ว</th>
                      <th className="py-2 text-right font-medium">ยกเว้น</th>
                      <th className="py-2 text-right font-medium">ค้าง</th>
                      {canManage && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {fees.lines.map((line) => (
                      <tr key={line.installment_id} className="border-b border-gray-50">
                        <td className="py-2 text-gray-700">
                          {line.installment_number}
                          <span className="ml-2 text-xs text-gray-400">{formatDate(line.due_date)}</span>
                        </td>
                        <td className="py-2 text-right text-gray-600">{line.days_late}</td>
                        <td className="py-2 text-right text-gray-900">
                          {formatPrice(line.fee)}
                          {line.capped && <span className="block text-[10px] text-gray-400">จำกัดที่เพดาน</span>}
                        </td>
                        <td className="py-2 text-right text-gray-600">{line.paid > 0 ? formatPrice(line.paid) : "—"}</td>
                        <td className="py-2 text-right text-gray-600">{line.waived > 0 ? formatPrice(line.waived) : "—"}</td>
                        <td className="py-2 text-right font-semibold text-gray-900">
                          {formatPrice(line.outstanding)}
                          {(line.credit_applied ?? 0) > 0 && (
                            <span className="block text-[10px] font-normal text-gray-500">
                              หักจากค่าปรับที่รับเกิน {formatPrice(line.credit_applied)}
                            </span>
                          )}
                        </td>
                        {canManage && (
                          <td className="py-2 pl-3 text-right">
                            {line.outstanding > 0 && (
                              <button
                                type="button"
                                onClick={() => setWaiving(line)}
                                className="text-xs font-medium text-primary-600 hover:text-primary-700"
                              >
                                ยกเว้น
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {fees.terms && (
              <div className="flex items-center justify-between">
                <span className="text-gray-500">ค่าปรับค้างถึงวันนี้</span>
                <span className={`font-semibold ${fees.outstanding > 0 ? "text-red-600" : "text-gray-900"}`}>
                  {formatPrice(fees.outstanding)}
                </span>
              </div>
            )}
            {(fees.waivers?.length ?? 0) > 0 && (
              <div>
                <p className="text-xs font-medium text-gray-500 mb-1">รายการที่ยกเว้น</p>
                <ul className="space-y-1 text-xs text-gray-600">
                  {fees.waivers!.map((w, i) => (
                    <li key={i}>
                      {formatDate(w.created_at)} · งวดที่ {w.installment_number} · {formatPrice(w.amount)} · {w.reason}
                      {w.created_by && ` · โดย ${w.created_by.name}`}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {open && fees.outstanding > 0 && (
              <p className="text-xs text-gray-500">
                รับค่าปรับได้ที่หน้า{" "}
                <Link href={`/payments?contractId=${contract.id}`} className="text-primary-600 hover:underline">รับชำระ</Link>{" "}
                สัญญาจะปิดเมื่อรับหรือยกเว้นค่าปรับครบ
              </p>
            )}
          </>
        )}
      </div>

      {fees && (
        <FormModal open={editing} onClose={() => setEditing(false)} title="เงื่อนไขค่าปรับของสัญญานี้">
          <TermsForm contract={contract} fees={fees} onSaved={saved} />
        </FormModal>
      )}
      {waiving && (
        <FormModal open onClose={() => setWaiving(null)} title={`ยกเว้นค่าปรับงวดที่ ${waiving.installment_number}`}>
          <WaiveForm contractId={contract.id} line={waiving} onSaved={saved} />
        </FormModal>
      )}
    </div>
  );
}

const INPUT =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";
const SAVE =
  "w-full px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors";

function TermsForm({
  contract,
  fees,
  onSaved,
}: {
  contract: ContractDetail;
  fees: ContractFees;
  onSaved: (fees: ContractFees) => void;
}) {
  const [form, setForm] = useState(() => toLateFeeForm(fees.terms));
  const [unset, setUnset] = useState(fees.terms === null && !fees.decided_none);
  // First set-up: don't charge for installments that were already late
  const [from, setFrom] = useState(fees.terms ? fees.from?.slice(0, 10) ?? "" : todayLocalISO());
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const res = await apiFetch<{ data: ContractFees }>(`/late-fees/contracts/${contract.id}`, {
        method: "PUT",
        body: JSON.stringify({ terms: fromLateFeeForm(form), from: from || null }),
      });
      toastSuccess("บันทึกเงื่อนไขค่าปรับแล้ว");
      onSaved(res.data);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <LateFeeFields
        form={form}
        unset={unset}
        onChange={(next) => {
          setForm(next);
          setUnset(false);
        }}
        exampleAmount={toNum(contract.installments[0]?.amountDue)}
      />
      {form.type !== "none" && (
        <div>
          <label htmlFor="contract-late-fee-from" className="block text-sm text-gray-700 mb-1">
            คิดกับงวดที่ครบกำหนดตั้งแต่ (เว้นว่าง = ทุกงวด)
          </label>
          <input
            id="contract-late-fee-from"
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className={INPUT}
          />
        </div>
      )}
      <p className="text-xs text-gray-500">
        ค่าปรับที่ยังไม่ได้รับจะคิดใหม่ตามเงื่อนไขนี้ ตรวจให้ตรงกับสัญญาที่ลูกค้าเซ็น
      </p>
      <button type="button" onClick={save} disabled={saving || unset || lateFeeError(form) !== null} className={SAVE}>
        {saving ? "กำลังบันทึก…" : "บันทึก"}
      </button>
    </div>
  );
}

function WaiveForm({
  contractId,
  line,
  onSaved,
}: {
  contractId: string;
  line: FeeLine;
  onSaved: (fees: ContractFees) => void;
}) {
  const [amount, setAmount] = useState(String(line.outstanding));
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const value = Number(amount);
  const valid = value > 0 && value <= line.outstanding && reason.trim().length >= 3;

  async function save() {
    setSaving(true);
    try {
      const res = await apiFetch<{ data: ContractFees }>(`/late-fees/contracts/${contractId}/waive`, {
        method: "POST",
        body: JSON.stringify({ installment_id: line.installment_id, amount: value, reason: reason.trim() }),
      });
      toastSuccess("ยกเว้นค่าปรับแล้ว");
      onSaved(res.data);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ยกเว้นค่าปรับไม่สำเร็จ");
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="waive-amount" className="block text-sm text-gray-700 mb-1">
          จำนวนที่ยกเว้น (ค้าง {formatPrice(line.outstanding)})
        </label>
        <input
          id="waive-amount"
          type="number"
          min={0.01}
          max={line.outstanding}
          step={0.01}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className={INPUT}
        />
      </div>
      <div>
        <label htmlFor="waive-reason" className="block text-sm text-gray-700 mb-1">
          เหตุผล <span className="text-red-500">*</span>
        </label>
        <input id="waive-reason" value={reason} onChange={(e) => setReason(e.target.value)} className={INPUT} />
      </div>
      <button type="button" onClick={save} disabled={saving || !valid} className={SAVE}>
        {saving ? "กำลังบันทึก…" : "ยกเว้นค่าปรับ"}
      </button>
    </div>
  );
}
