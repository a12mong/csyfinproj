import { useEffect, useState } from "react";
import { BikeText } from "@/components/Bike";
import { CommissionField } from "@/components/CommissionField";
import FormModal from "@/components/FormModal";
import { apiFetch } from "@/lib/api";
import type { BikeLike } from "@/lib/bike";
import type { CommissionState } from "@/lib/commission";
import { toNum } from "@/lib/format";
import { toastSuccess } from "@/lib/swal";

const DONE: Record<CommissionState, string> = {
  awaited: "อยู่ในรายการรอค่าคอมแล้ว",
  known: "บันทึกยอดค่าคอมแล้ว รอไฟแนนซ์โอน",
  none: "บันทึกแล้วว่าไม่มีค่าคอม",
};

/** Says what is known of one motorcycle's commission. The money itself is recorded when it comes in. */
export function CommissionStateModal({
  sale,
  onClose,
  onSaved,
}: {
  /** `commission`: null while nobody knows it */
  sale: { id: string; motorcycle: BikeLike; commission: number | null };
  onClose: () => void;
  onSaved: () => void;
}) {
  // Whoever opens this has just heard the amount
  const [state, setState] = useState<CommissionState>("known");
  const [amount, setAmount] = useState(sale.commission === null ? "" : String(sale.commission));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [state, amount]);

  async function save() {
    if (saving) return;
    const refused = state === "known" && toNum(amount) <= 0 ? "กรุณาใส่ยอดค่าคอม" : null;
    setError(refused);
    if (refused) return;
    setSaving(true);
    try {
      await apiFetch(`/sales/${sale.id}/commission`, {
        method: "PUT",
        body: JSON.stringify(state === "known" ? { state, amount: toNum(amount) } : { state }),
      });
      toastSuccess(DONE[state]);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
      setSaving(false);
    }
  }

  return (
    <FormModal open onClose={onClose} title="ระบุค่าคอม" fullOnPhone>
      <div className="space-y-4">
        <BikeText bike={sale.motorcycle} />
        <CommissionField state={state} amount={amount} onState={setState} onAmount={setAmount} />
        {state === "known" && (
          <p className="text-xs text-gray-500">ยังไม่นับเป็นรายได้ จนกว่าจะบันทึกว่าเงินเข้าบัญชีและอนุมัติแล้ว</p>
        )}
        {error && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={save}
          disabled={saving}
          className="w-full rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50"
        >
          {saving ? "กำลังบันทึก…" : "บันทึก"}
        </button>
      </div>
    </FormModal>
  );
}
