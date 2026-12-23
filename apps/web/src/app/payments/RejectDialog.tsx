"use client";

import { useState } from "react";
import FormModal from "@/components/FormModal";
import { Label, Notice, inputClass } from "./ui";

/** Ask why a payment is rejected; the person who recorded it reads the answer in the list. */
export function RejectDialog({
  summary,
  onClose,
  onReject,
}: {
  summary: string;
  onClose: () => void;
  onReject: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (reason.trim().length < 3) {
      setError("กรุณาระบุเหตุผลที่ปฏิเสธ (อย่างน้อย 3 ตัวอักษร)");
      return;
    }
    setSaving(true);
    await onReject(reason.trim());
    setSaving(false);
  }

  return (
    <FormModal open onClose={onClose} title="ปฏิเสธการรับชำระ">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-gray-700">{summary}</p>
        <div>
          <Label required htmlFor="reject-reason">
            เหตุผล
          </Label>
          <textarea
            id="reject-reason"
            rows={3}
            maxLength={500}
            autoFocus
            placeholder="เช่น ยอดเงินไม่เข้าบัญชี สลิปซ้ำ"
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setError(null);
            }}
            className={`${inputClass} resize-none`}
          />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-gray-100 text-gray-700 hover:bg-gray-200"
          >
            ปิดหน้าต่าง
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-sm font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:opacity-50"
          >
            {saving ? "กำลังบันทึก…" : "ยืนยันปฏิเสธ"}
          </button>
        </div>
      </form>
    </FormModal>
  );
}
