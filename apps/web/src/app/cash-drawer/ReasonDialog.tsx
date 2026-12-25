"use client";

import { useState, type FormEvent } from "react";
import FormModal from "@/components/FormModal";
import { Label, Notice, inputClass } from "../payments/ui";
import { Button, errorText } from "./parts";

/** Ask why something is rejected or sent back; whoever recorded it reads the answer. */
export function ReasonDialog({
  title,
  summary,
  placeholder,
  confirmText,
  onClose,
  onSubmit,
}: {
  title: string;
  summary: string;
  placeholder: string;
  confirmText: string;
  onClose: () => void;
  onSubmit: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (reason.trim().length < 3) {
      setError("กรุณาระบุเหตุผลอย่างน้อย 3 ตัวอักษร");
      return;
    }
    setSaving(true);
    try {
      await onSubmit(reason.trim());
    } catch (err) {
      setError(errorText(err, "บันทึกไม่สำเร็จ"));
      setSaving(false);
    }
  }

  return (
    <FormModal open onClose={onClose} title={title} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-gray-700">{summary}</p>
        <div>
          <Label required htmlFor="cash-reason">
            เหตุผล
          </Label>
          <textarea
            id="cash-reason"
            rows={3}
            maxLength={500}
            autoFocus
            placeholder={placeholder}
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
          <Button onClick={onClose}>ปิดหน้าต่าง</Button>
          <Button type="submit" tone="danger" disabled={saving}>
            {saving ? "กำลังบันทึก…" : confirmText}
          </Button>
        </div>
      </form>
    </FormModal>
  );
}
