"use client";

import { useState } from "react";
import { BikeText } from "@/components/Bike";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import { alertError, toastSuccess } from "@/lib/swal";
import type { SaleDetail } from "./types";
import { Button, Label, Notice, Textarea } from "@/components/ui";

const MIN_REASON = 3;
const MAX_REASON = 500;

export default function CancelSale({ sale, onCancelled }: { sale: SaleDetail; onCancelled: () => void }) {
  const { user, hasAction } = useAuth();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Its money is on the bill, and so is the choice of what to cancel
  if (sale.status === "cancelled" || sale.wholesaleBill || !hasAction("sales", "edit")) return null;

  const received = sale.approvedAmount > 0;
  const blocked = sale.linkedContract
    ? `ต้องยกเลิกสัญญา ${sale.linkedContract.contractNumber} ก่อนจึงจะยกเลิกการขายได้`
    : received && user?.role !== "admin"
      ? "รายการขายนี้รับเงินแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ"
      : null;

  async function submit() {
    if (submitting || reason.trim().length < MIN_REASON) return;
    setSubmitting(true);
    try {
      await apiFetch(`/sales/${sale.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "cancelled", cancel_reason: reason.trim() }),
      });
      toastSuccess("ยกเลิกรายการขายแล้ว");
      setOpen(false);
      onCancelled();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ไม่สามารถยกเลิกรายการขายได้");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="sm:text-right">
      <Button onClick={() => setOpen(true)} disabled={blocked !== null} variant="dangerPlain">ยกเลิกการขาย</Button>
      {blocked && <p className="text-xs text-gray-500 mt-1 max-w-[16rem]">{blocked}</p>}

      <FormModal open={open} onClose={() => setOpen(false)} title="ยกเลิกรายการขาย">
        <div className="space-y-4 text-left">
          <BikeText bike={sale.motorcycle} className="rounded-lg border border-gray-200 px-3 py-2.5" />
          <ul className="list-disc pl-5 text-sm text-gray-700 space-y-1">
            <li>รถคันนี้และสินค้าเสริมจะกลับเข้าสต็อก</li>
            <li>รายการรับเงินที่รออนุมัติจะถูกปฏิเสธทั้งหมด</li>
            <li>รายการขายที่ยกเลิกแล้วเปิดใหม่ไม่ได้</li>
          </ul>
          {received && (
            <Notice tone="error">มีเงินรับแล้ว {formatPrice(sale.approvedAmount)} ต้องคืนเงิน/ออกใบลดหนี้นอกระบบ</Notice>
          )}
          <div>
            <Label htmlFor="cancel-reason" required>เหตุผลที่ยกเลิก</Label>
            <Textarea
              id="cancel-reason"
              rows={3}
              maxLength={MAX_REASON}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="เช่น ลูกค้าเปลี่ยนใจ, เลือกรถผิดคัน"
              className="resize-none"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <Button onClick={() => setOpen(false)} size="lg">ไม่ยกเลิก</Button>
            <Button
              onClick={submit}
              disabled={submitting || reason.trim().length < MIN_REASON}
              variant="danger"
              size="lg"
              className="flex-1"
            >
              {submitting ? "กำลังยกเลิก…" : "ยืนยันยกเลิกการขาย"}
            </Button>
          </div>
        </div>
      </FormModal>
    </div>
  );
}
