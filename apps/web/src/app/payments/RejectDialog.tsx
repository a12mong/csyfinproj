"use client";

import { useState } from "react";
import FormModal from "@/components/FormModal";
import { formatPrice } from "@/lib/format";
import { isWithoutAmount, itemLabel } from "./helpers";
import type { BillPayment } from "./types";
import { Button, Label, Notice, Textarea } from "@/components/ui";

/** Ask why payments are rejected; the person who recorded them reads the answer in the list. */
export function RejectDialog({
  customer,
  payments,
  onClose,
  onReject,
}: {
  customer: string;
  payments: BillPayment[];
  onClose: () => void;
  onReject: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const receipts = [...new Set(payments.flatMap((p) => p.receipt?.receipt_number ?? []))];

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
    <FormModal open onClose={onClose} title={`ปฏิเสธการรับชำระ ${payments.length} รายการ`}>
      <form onSubmit={submit} className="space-y-4">
        <div className="text-sm text-gray-700">
          <p className="font-semibold text-gray-900">{customer}</p>
          <ul>
            {payments.map((p) => (
              <li key={p.id} className="flex justify-between gap-4 py-0.5">
                <span>{itemLabel(p)}</span>
                <span className="tabular-nums">{isWithoutAmount(p) ? "ยังไม่กรอกยอด" : formatPrice(p.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
        {receipts.length > 0 && (
          <Notice tone="warning">
            ใบเสร็จ {receipts.join(", ")} จะถูกยกเลิกทั้งใบ ถ้าในใบมีรายการอื่นที่รับเงินจริง ให้ออกใบใหม่หลังปฏิเสธ
          </Notice>
        )}
        <div>
          <Label required htmlFor="reject-reason">เหตุผล</Label>
          <Textarea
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
            className="resize-none"
          />
        </div>
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>ปิดหน้าต่าง</Button>
          <Button type="submit" disabled={saving} variant="danger">{saving ? "กำลังบันทึก…" : "ยืนยันปฏิเสธ"}</Button>
        </div>
      </form>
    </FormModal>
  );
}
