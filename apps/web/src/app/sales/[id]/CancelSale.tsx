"use client";

import { useState } from "react";
import { BikeText } from "@/components/Bike";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatPrice } from "@/lib/format";
import { alertError, toastSuccess } from "@/lib/swal";
import type { SaleDetail } from "./types";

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
    <div className="text-right">
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={blocked !== null}
        className="px-4 py-2 text-sm font-medium text-red-700 bg-white border border-red-300 rounded-lg hover:bg-red-50 disabled:opacity-50 disabled:hover:bg-white transition-colors"
      >
        ยกเลิกการขาย
      </button>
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
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
              มีเงินรับแล้ว {formatPrice(sale.approvedAmount)} ต้องคืนเงิน/ออกใบลดหนี้นอกระบบ
            </div>
          )}
          <div>
            <label htmlFor="cancel-reason" className="block text-sm font-medium text-gray-700 mb-1">
              เหตุผลที่ยกเลิก <span className="text-red-500">*</span>
            </label>
            <textarea
              id="cancel-reason"
              rows={3}
              maxLength={MAX_REASON}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="เช่น ลูกค้าเปลี่ยนใจ, เลือกรถผิดคัน"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 resize-none"
            />
          </div>
          <div className="flex gap-2 pt-2">
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
            >
              ไม่ยกเลิก
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={submitting || reason.trim().length < MIN_REASON}
              className="flex-1 px-5 py-2.5 bg-red-600 text-white text-sm font-medium rounded-lg hover:bg-red-700 disabled:opacity-50 transition-colors"
            >
              {submitting ? "กำลังยกเลิก…" : "ยืนยันยกเลิกการขาย"}
            </button>
          </div>
        </div>
      </FormModal>
    </div>
  );
}
