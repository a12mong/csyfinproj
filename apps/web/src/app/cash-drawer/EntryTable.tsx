"use client";

import { formatDate, formatPrice } from "@/lib/format";
import { Badge } from "./parts";
import { FROM_DEPOSITS, type Entry } from "./types";

export interface EntryActions {
  userId: string | undefined;
  canEdit: boolean;
  canApprove: boolean;
  approvesOwn: boolean;
  onApprove: (entries: Entry[]) => void;
  onReject: (entry: Entry) => void;
  onTakeBack: (entry: Entry) => void;
  onEdit: (entry: Entry) => void;
}

/** Rows this user may approve: waiting, and not their own unless the role allows it */
export const approvable = (entries: Entry[], { canApprove, approvesOwn, userId }: EntryActions) =>
  entries.filter((e) => e.status === "pending" && canApprove && (approvesOwn || e.recorded_by.id !== userId));

const linkClass = "text-xs font-medium hover:underline";

/** Money in and out. Without `actions` it is only for reading. */
export function EntryTable({ entries, actions }: { entries: Entry[]; actions?: EntryActions }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-gray-100 text-left text-xs text-gray-500">
            <th className="px-4 py-2 font-medium">เอกสาร</th>
            <th className="px-4 py-2 font-medium">รายการ</th>
            <th className="px-4 py-2 text-right font-medium">จำนวนเงิน</th>
            <th className="px-4 py-2 font-medium">สถานะ</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-50">
          {entries.map((e) => {
            const mine = e.recorded_by.id === actions?.userId;
            const fromDeposit = FROM_DEPOSITS.includes(e.category);
            const canDecide = actions ? approvable([e], actions).length > 0 : false;
            return (
              <tr key={e.id} className="align-top">
                <td className="px-4 py-2.5">
                  <span className="block text-gray-900">{e.doc_number}</span>
                  <span className="block text-xs text-gray-500">{formatDate(e.date)}</span>
                </td>
                <td className="min-w-[12rem] whitespace-normal px-4 py-2.5">
                  <span className="block text-gray-900">{e.description || e.category_label}</span>
                  <span className="block text-xs text-gray-500">
                    {[e.description && e.category_label, e.reference && `${fromDeposit ? "เลขที่มัดจำ" : "ใบเสร็จ"} ${e.reference}`, `โดย ${e.recorded_by.name}`]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  {e.transfer_amount > 0 && (
                    <span className="block text-xs text-gray-500">ลูกค้าโอนอีก {formatPrice(e.transfer_amount)}</span>
                  )}
                  {e.reject_reason && <span className="block text-xs text-red-600">เหตุผล: {e.reject_reason}</span>}
                </td>
                <td
                  className={`px-4 py-2.5 text-right tabular-nums ${
                    e.status === "rejected" ? "text-gray-400 line-through" : e.direction === "cash_in" ? "text-green-700" : "text-red-600"
                  }`}
                >
                  {e.direction === "cash_in" ? "+" : "−"} {formatPrice(e.amount)}
                </td>
                <td className="px-4 py-2.5">
                  <Badge status={e.status} />
                  {actions && (
                    <span className="mt-1 flex gap-3">
                      {canDecide && (
                        <button type="button" onClick={() => actions.onApprove([e])} className={`${linkClass} text-green-700`}>
                          อนุมัติ
                        </button>
                      )}
                      {/* One's own waiting row has "cancel" instead */}
                      {actions.canApprove && (mine ? e.status === "approved" : e.status !== "rejected") && (
                        <button type="button" onClick={() => actions.onReject(e)} className={`${linkClass} text-red-600`}>
                          ปฏิเสธ
                        </button>
                      )}
                      {actions.canEdit && mine && !fromDeposit && e.status !== "approved" && (
                        <button type="button" onClick={() => actions.onEdit(e)} className={`${linkClass} text-primary-600`}>
                          แก้ไข
                        </button>
                      )}
                      {mine && e.status === "pending" && (
                        <button type="button" onClick={() => actions.onTakeBack(e)} className={`${linkClass} text-red-600`}>
                          ยกเลิก
                        </button>
                      )}
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
          {entries.length === 0 && (
            <tr>
              <td colSpan={4} className="px-4 py-8 text-center text-sm text-gray-400">
                ยังไม่มีรายการเงินเข้าออก
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
