"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import { apiFetch } from "@/lib/api";
import { toastSuccess, alertError, alertInfo, confirm } from "@/lib/swal";
import { useAuth } from "@/contexts/AuthContext";
import FormModal from "@/components/FormModal";
import EditScheduleForm from "@/components/EditScheduleForm";
import Select from "@/components/Select";
import StatusBadge from "@/components/StatusBadge";
import { paymentNoteParts } from "@/lib/paymentNotes";
import { PAYMENT_STATE_LABELS, paymentState, type PaymentState } from "@/lib/paymentStatus";
import LateFeeCard from "./LateFeeCard";
import { formatPrice, formatDate, TH, interestRateLabel, installmentLabel, isAdvancePartial, sumMoney, todayLocalISO, toNum, round2, outstanding } from "@/lib/format";
import type { ContractDetail, ContractLateFees, ContractParty, ContractPayment } from "@csyfinproj/shared";

// ─── Status configs ────────────────────────────────────────────────────────────

const CONTRACT_STATUS_STYLES: Record<string, string> = {
  active: "bg-blue-50 text-blue-700",
  completed: "bg-green-50 text-green-700",
  defaulted: "bg-red-50 text-red-700",
  cancelled: "bg-gray-100 text-gray-500",
};

type ContractStatus = ContractDetail["status"];
type InstallmentPayment = ContractPayment & { taxInvoices?: Array<{ id: string; invoiceNumber: string }> };
type InstallmentRow = ContractDetail["installments"][number] & { payments?: InstallmentPayment[] };

/** Label and color of an installment as of today. */
function installmentBadge(inst: InstallmentRow, contractStatus: ContractStatus): { label: string; className: string } {
  if (inst.status === "paid") {
    return hasWaitingPayment(inst)
      ? { label: "จ่ายครบ รออนุมัติ", className: "bg-yellow-50 text-yellow-700" }
      : { label: installmentLabel(inst), className: "bg-green-50 text-green-700" };
  }
  // Nothing is due on a cancelled contract any more
  if (contractStatus === "cancelled") return { label: "ยกเลิก", className: "bg-gray-100 text-gray-500" };
  if (inst.dueDate.slice(0, 10) < todayLocalISO()) {
    return { label: installmentLabel(inst), className: "bg-red-50 text-red-700" };
  }
  if (inst.status === "partially_paid") return { label: installmentLabel(inst), className: "bg-sky-50 text-sky-700" };
  return { label: installmentLabel(inst), className: "bg-gray-100 text-gray-600" };
}

const hasWaitingPayment = (inst: InstallmentRow) =>
  (inst.payments ?? []).some((p) => !p.isLateFee && paymentState(p) === "pending");

const PAYMENT_STATE_TEXT: Record<PaymentState, string> = {
  approved: "text-green-600",
  pending: "text-amber-500",
  rejected: "text-red-600",
};

/** Statuses staff can move a contract to from the one it has. */
const NEXT_STATUSES: Record<ContractStatus, ContractStatus[]> = {
  active: ["active", "completed", "defaulted", "cancelled"],
  defaulted: ["defaulted", "active", "completed", "cancelled"],
  completed: ["completed", "active", "cancelled"],
  cancelled: ["cancelled"],
};

/** Every payment of the contract once; some hang only on an installment. */
function paymentsOf(contract: ContractDetail): ContractPayment[] {
  const all = [...contract.payments, ...contract.installments.flatMap((i: InstallmentRow) => i.payments ?? [])];
  return [...new Map(all.map((p) => [p.id, p])).values()];
}

const CONTRACT_PARTY_ROLE_LABELS: Record<ContractParty["role"], string> = {
  owner: "ผู้ให้เช่าซื้อ (สถาบันการเงิน)",
  buyer: "ผู้เช่าซื้อ (ลูกค้า)",
  seller: "ผู้ขาย (ร้านค้า)",
};

const CONTRACT_PARTY_ROLE_SHORT: Record<ContractParty["role"], string> = {
  owner: "ผู้ให้เช่าซื้อ",
  buyer: "ผู้เช่าซื้อ",
  seller: "ผู้ขาย",
};

const CONTRACT_PARTY_ROLE_STYLES: Record<ContractParty["role"], string> = {
  owner: "bg-purple-50 text-purple-700",
  buyer: "bg-blue-50 text-blue-700",
  seller: "bg-green-50 text-green-700",
};

// ─── Info Row component ────────────────────────────────────────────────────────

function InfoRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between py-1.5">
      <span className="text-sm text-gray-500">{label}</span>
      <span className="text-sm font-medium text-gray-900 text-right max-w-[60%]">{value}</span>
    </div>
  );
}

// ─── Update Status Modal ───────────────────────────────────────────────────────

const MIN_CANCEL_REASON = 3;

function UpdateStatusPanel({ contract, onUpdated }: { contract: ContractDetail; onUpdated: () => Promise<void> }) {
  const [status, setStatus] = useState<ContractStatus>(contract.status);
  const [notes, setNotes] = useState(contract.notes ?? "");
  const [cancelReason, setCancelReason] = useState("");
  const [cancelReasonError, setCancelReasonError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [lateFees, setLateFees] = useState<number | null>(null);
  const { user } = useAuth();

  useEffect(() => {
    apiFetch<{ data: ContractLateFees }>(`/late-fees/contracts/${contract.id}`)
      .then((res) => setLateFees(res.data.outstanding))
      .catch(() => {});
  }, [contract]);

  const payments = paymentsOf(contract);
  const waiting = payments.filter((p) => paymentState(p) === "pending");
  const waitingAmount = sumMoney(waiting, (p) => p.amount);
  const approvedAmount = sumMoney(payments.filter((p) => paymentState(p) === "approved"), (p) => p.amount);
  const owed = sumMoney(
    contract.installments.filter((i) => i.status !== "paid"),
    (i) => outstanding(i.amountDue, i.amountPaid)
  );

  const changesStatus = status !== contract.status;
  const cancelling = changesStatus && status === "cancelled";
  const notesChanged = notes.trim() !== (contract.notes ?? "").trim();
  // The API refuses it too
  const adminMustCancel = approvedAmount > 0 && user?.role !== "admin" && contract.status !== "cancelled";
  const canClose = owed <= 0 && (lateFees ?? 0) <= 0 && waiting.length === 0;
  const blocked = changesStatus && status === "completed" && !canClose;

  function question(): Parameters<typeof confirm>[0] {
    if (status === "cancelled") {
      const money = [
        waiting.length > 0 &&
          `มีเงินรออนุมัติ ${waiting.length} รายการ รวม ${formatPrice(waitingAmount)} ต้องไปกดปฏิเสธที่หน้ารับชำระ`,
        approvedAmount > 0 && `รับเงินที่อนุมัติแล้ว ${formatPrice(approvedAmount)} ระบบไม่คืนเงินให้ ต้องตกลงกับลูกค้าเอง`,
      ].filter(Boolean);
      return {
        title: "ยกเลิกสัญญานี้?",
        text: [...money, "ยกเลิกแล้วเปิดใหม่ไม่ได้ ต้องสร้างสัญญาใหม่"].join(" · "),
        confirmText: "ยืนยันยกเลิกสัญญา",
        cancelText: "ปิดหน้าต่าง",
        icon: "warning",
      };
    }
    if (status === "completed") {
      return {
        title: "ปิดสัญญานี้?",
        text: "ค่างวด ค่าปรับ และรายการรออนุมัติไม่มีค้าง ยอดค้าง 0 บาท",
        confirmText: "ปิดสัญญา",
        cancelText: "ปิดหน้าต่าง",
      };
    }
    return {
      title: `เปลี่ยนสถานะเป็น "${TH.contractStatus[status]}"?`,
      text: status === "defaulted" ? "ยังรับชำระค่างวดของสัญญานี้ได้ตามเดิม" : undefined,
      confirmText: "เปลี่ยนสถานะ",
      cancelText: "ปิดหน้าต่าง",
    };
  }

  async function handleSave() {
    const reason = cancelReason.trim();
    if (cancelling && reason.length < MIN_CANCEL_REASON) {
      setCancelReasonError("กรุณาระบุเหตุผลที่ยกเลิกสัญญา");
      return;
    }
    if (changesStatus && !(await confirm(question()))) return;

    setSaving(true);
    try {
      const res = await apiFetch<{ pending_payments?: number }>(`/contracts/${contract.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...(changesStatus && { status }),
          // Same marker as on a cancelled sale
          ...(cancelling
            ? { notes: [notes.trim(), `[ยกเลิก] ${reason}`].filter(Boolean).join("\n") }
            : notesChanged && { notes: notes.trim() }),
        }),
      });
      if (res.pending_payments) {
        alertInfo("ยกเลิกสัญญาแล้ว", `ยังมีรายการรออนุมัติ ${res.pending_payments} รายการ กรุณากดปฏิเสธที่หน้ารับชำระ`);
      } else {
        toastSuccess("อัปเดตสัญญาแล้ว");
      }
      await onUpdated();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ไม่สามารถอัปเดตสัญญาได้");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="contract-status" className="block text-sm font-medium text-gray-700 mb-1">สถานะ</label>
        <Select
          id="contract-status"
          value={status}
          onChange={(e) => setStatus(e.target.value as ContractStatus)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 bg-white"
        >
          {NEXT_STATUSES[contract.status]
            .filter((s) => !(s === "cancelled" && adminMustCancel))
            .map((s) => (
              <option key={s} value={s}>{TH.contractStatus[s]}</option>
            ))}
        </Select>
        {adminMustCancel && (
          <p className="mt-1 text-xs text-gray-500">สัญญานี้รับเงินแล้ว ยกเลิกได้เฉพาะผู้ดูแลระบบ</p>
        )}
      </div>
      {blocked && (
        <div role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          <p className="font-medium">ยังปิดสัญญาไม่ได้</p>
          <ul className="mt-1 space-y-0.5">
            {owed > 0 && <li>ค้างค่างวด {formatPrice(owed)}</li>}
            {(lateFees ?? 0) > 0 && <li>ค้างค่าปรับ {formatPrice(lateFees)}</li>}
            {waiting.length > 0 && <li>รออนุมัติ {waiting.length} รายการ รวม {formatPrice(waitingAmount)}</li>}
          </ul>
        </div>
      )}
      {cancelling && (
        <div>
          <label htmlFor="contract-cancel-reason" className="block text-sm font-medium text-gray-700 mb-1">
            เหตุผลที่ยกเลิก <span className="text-red-500">*</span>
          </label>
          <textarea
            id="contract-cancel-reason"
            rows={2}
            maxLength={500}
            value={cancelReason}
            onChange={(e) => {
              setCancelReason(e.target.value);
              setCancelReasonError(null);
            }}
            aria-invalid={cancelReasonError !== null}
            placeholder="เช่น ลูกค้าเปลี่ยนใจ, ทำสัญญาผิดคัน"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 resize-none"
          />
          {cancelReasonError && <p role="alert" className="mt-1 text-xs text-red-600">{cancelReasonError}</p>}
        </div>
      )}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">หมายเหตุ</label>
        <textarea
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 resize-none"
          placeholder="หมายเหตุเพิ่มเติม (ไม่บังคับ)…"
        />
      </div>
      <button
        type="button"
        onClick={handleSave}
        disabled={saving || blocked || (!changesStatus && !notesChanged)}
        className="w-full px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
      >
        {saving ? "กำลังบันทึก…" : "บันทึกการเปลี่ยนแปลง"}
      </button>
    </div>
  );
}

// ─── Page ──────────────────────────────────────────────────────────────────────

export default function ContractDetailPage() {
  const params = useParams<{ id: string }>();
  const [contract, setContract] = useState<ContractDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showActions, setShowActions] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  const [editingSchedule, setEditingSchedule] = useState(false);
  const { hasAction, hasPermission } = useAuth();
  const canEdit = hasPermission("contracts", "canEdit");

  const handlePrint = (type: "full" | "cover") => {
    const apiBaseUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1";
    window.open(`${apiBaseUrl}/contracts/${params.id}/print/${type}`, "_blank");
  };

  // Updates the figures without blanking the page
  const refreshContract = useCallback(async () => {
    const res = await apiFetch<{ data: ContractDetail }>(`/contracts/${params.id}`);
    setContract(res.data);
  }, [params.id]);

  const fetchContract = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      await refreshContract();
    } catch (err) {
      setError(err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูลสัญญาได้");
    } finally {
      setLoading(false);
    }
  }, [refreshContract]);

  useEffect(() => {
    fetchContract();
  }, [fetchContract]);

  // The button is at the top of the page, the form it opens may be below the screen
  useEffect(() => {
    if (showActions) actionsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [showActions]);

  // From the latest figures: someone else may have edited since this page was opened
  async function openScheduleEdit() {
    try {
      await refreshContract();
      setEditingSchedule(true);
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูลสัญญาได้");
    }
  }

  if (loading) {
    return (
      <DashboardLayout>
        <div className="px-8 py-8">
          <div className="space-y-4">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-24 bg-gray-100 rounded-xl animate-pulse" />
            ))}
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (error || !contract) {
    return (
      <DashboardLayout>
        <div className="px-8 py-8">
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error ?? "ไม่พบสัญญา"}
          </div>
          <Link href="/contracts" className="mt-4 inline-block text-sm text-primary-600 hover:underline">
            ← กลับไปหน้าสัญญา
          </Link>
        </div>
      </DashboardLayout>
    );
  }

  const installments: InstallmentRow[] = contract.installments;
  // An installment is marked paid when the money is recorded; it counts once that is approved
  const recordedInstallments = installments.filter((i) => i.status === "paid");
  const waitingInstallments = recordedInstallments.filter(hasWaitingPayment).length;
  const paidInstallments = recordedInstallments.length - waitingInstallments;
  const installmentPayments = paymentsOf(contract).filter((p) => !p.isLateFee);
  const totalPaid = sumMoney(installmentPayments.filter((p) => paymentState(p) === "approved"), (p) => p.amount);
  const totalWaiting = sumMoney(installmentPayments.filter((p) => paymentState(p) === "pending"), (p) => p.amount);
  const totalAmount = toNum(contract.totalAmount);
  // A cancelled contract is owed nothing any more
  const isCancelled = contract.status === "cancelled";
  const remainingAmount = isCancelled ? 0 : Math.max(0, round2(totalAmount - totalPaid));
  const remainingInstallments = isCancelled ? 0 : installments.length - paidInstallments;

  // Determine if installments have amortization data
  const hasAmortizationData = contract.installments.some(
    (i) => i.principalPortion != null || i.interestPortion != null
  );

  // On the shop's card the hire-purchase price includes the down payment
  const isFlat = contract.interestMethod === "flat_monthly";
  const downPayment = sumMoney(contract.contractSales, (cs) => cs.sale.downPayment);

  // Contract parties from the response (may be undefined for older contracts)
  const contractParties: ContractParty[] = contract.contractParties ?? [];

  return (
    <DashboardLayout>
      <div className="px-8 py-6 max-w-7xl">
        {/* Breadcrumb */}
        <div className="flex items-center gap-2 text-sm text-gray-500 mb-6">
          <Link href="/contracts" className="hover:text-gray-700 transition-colors">สัญญาเช่าซื้อ</Link>
          <span>/</span>
          <span className="font-mono text-gray-700">{contract.contractNumber}</span>
        </div>

        {/* Header */}
        <div className="flex flex-wrap items-start justify-between gap-3 mb-6">
          <div>
            <div className="flex items-center gap-3 mb-1">
              <h1 className="text-2xl font-bold text-gray-900 font-mono whitespace-nowrap">
                {contract.contractNumber}
              </h1>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                  CONTRACT_STATUS_STYLES[contract.status] ?? "bg-gray-100 text-gray-500"
                }`}
              >
                {TH.contractStatus[contract.status] ?? contract.status}
              </span>
            </div>
            <p className="text-sm text-gray-500">
              ลูกค้า: <span className="font-medium text-gray-700">{contract.customer.name}</span>
              {" · "}
              {contract.customer.phone}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => handlePrint("full")}
              className="px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 transition-colors shadow-sm"
            >
              พิมพ์สัญญาฉบับเต็ม
            </button>
            <button
              onClick={() => handlePrint("cover")}
              className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
            >
              พิมพ์ใบปะหน้า
            </button>
            {canEdit && (
              <button
                onClick={() => setShowActions((v) => !v)}
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                {showActions ? "ซ่อนเมนูจัดการ" : "จัดการสัญญา"}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left — main content */}
          <div className="lg:col-span-2 space-y-6">
            {/* Contract Summary */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm divide-y divide-gray-100">
              <div className="px-5 py-4">
                <h2 className="text-sm font-semibold text-gray-900">สรุปสัญญา</h2>
              </div>
              <div className="px-5 py-4 divide-y divide-gray-50">
                {downPayment > 0 && (
                  <>
                    <InfoRow label="ราคาเช่าซื้อ (รวมดาวน์)" value={formatPrice(round2(totalAmount + downPayment))} />
                    <InfoRow label="เงินดาวน์" value={formatPrice(downPayment)} />
                  </>
                )}
                <InfoRow label="ยอดจัด" value={formatPrice(contract.totalPrincipal)} />
                <InfoRow label="อัตราดอกเบี้ย" value={interestRateLabel(contract.interestMethod, contract.interestRate)} />
                <InfoRow label="ดอกเบี้ยรวม" value={formatPrice(contract.totalInterest)} />
                <InfoRow
                  label="ยอดผ่อนรวม"
                  value={
                    <span className="font-semibold text-gray-900">
                      {formatPrice(contract.totalAmount)}
                    </span>
                  }
                />
                <InfoRow label="จำนวนงวด" value={`${contract.numInstallments} งวด`} />
                <InfoRow label="วันที่เริ่มสัญญา" value={formatDate(contract.startDate)} />
                <InfoRow
                  label="ชำระแล้วรวม (อนุมัติแล้ว)"
                  value={
                    <span className={totalPaid >= totalAmount ? "text-green-700" : ""}>
                      {formatPrice(totalPaid)}
                    </span>
                  }
                />
                {totalWaiting > 0 && (
                  <InfoRow
                    label="รออนุมัติ"
                    value={<span className="text-amber-600">{formatPrice(totalWaiting)}</span>}
                  />
                )}
                <InfoRow
                  label={totalWaiting > 0 && !isCancelled ? "คงเหลือ (ยังไม่หักยอดรออนุมัติ)" : "คงเหลือ"}
                  value={formatPrice(remainingAmount)}
                />
                {contract.notes && <InfoRow label="หมายเหตุ" value={<span className="whitespace-pre-line">{contract.notes}</span>} />}
                <InfoRow
                  label="สร้างโดย"
                  value={contract.createdBy?.name ?? "—"}
                />
              </div>
            </div>

            {/* Contract Parties (3-party display) */}
            {contractParties.length > 0 && (
              <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-gray-100">
                  <h2 className="text-sm font-semibold text-gray-900">
                    คู่สัญญา ({contractParties.length})
                  </h2>
                </div>
                <div className="divide-y divide-gray-100">
                  {contractParties.map((party) => (
                    <div key={party.id} className="px-5 py-3 flex items-center justify-between">
                      <div>
                        <p className="text-sm font-medium text-gray-900">{party.partyName}</p>
                        <p className="text-xs text-gray-500 mt-0.5">
                          {CONTRACT_PARTY_ROLE_LABELS[party.role] ?? party.role}
                        </p>
                      </div>
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                          CONTRACT_PARTY_ROLE_STYLES[party.role] ?? "bg-gray-100 text-gray-500"
                        }`}
                      >
                        {CONTRACT_PARTY_ROLE_SHORT[party.role] ?? party.role}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Linked Sales */}
            {contract.contractSales.length > 0 && (
              <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-5 py-4 border-b border-gray-100">
                  <h2 className="text-sm font-semibold text-gray-900">
                    รายการขายที่เชื่อมโยง ({contract.contractSales.length})
                  </h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-gray-100 bg-gray-50">
                        <th className="text-left px-5 py-3 font-medium text-gray-500">วันที่</th>
                        <th className="text-left px-5 py-3 font-medium text-gray-500">รถจักรยานยนต์</th>
                        <th className="text-right px-5 py-3 font-medium text-gray-500">ยอดผ่อนกับร้าน</th>
                        <th className="px-5 py-3" />
                      </tr>
                    </thead>
                    <tbody>
                      {contract.contractSales.map((cs) => (
                        <tr key={cs.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                          <td className="px-5 py-3 text-gray-600">{formatDate(cs.sale.saleDate)}</td>
                          <td className="px-5 py-3">
                            <p className="font-medium text-gray-900">
                              {cs.sale.motorcycle.brand} {cs.sale.motorcycle.model}{" "}
                              {cs.sale.motorcycle.year}
                            </p>
                            <p className="text-xs text-gray-500">{cs.sale.motorcycle.chassisNumber}</p>
                          </td>
                          <td className="px-5 py-3 text-right text-gray-900">
                            {formatPrice(cs.sale.financeAmount)}
                          </td>
                          <td className="px-5 py-3 text-right">
                            <Link
                              href={`/sales/${cs.sale.id}`}
                              className="text-primary-600 hover:text-primary-700 text-xs font-medium"
                            >
                              ดูรายละเอียด
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Right — sidebar */}
          <div className="space-y-6">
            {/* Customer Card */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm px-5 py-4">
              <h2 className="text-sm font-semibold text-gray-900 mb-3">ลูกค้า</h2>
              <p className="text-sm font-medium text-gray-900">{contract.customer.name}</p>
              <p className="text-xs text-gray-500 mt-0.5">{contract.customer.phone}</p>
              {contract.customer.idCardNumber && (
                <p className="text-xs text-gray-500">{contract.customer.idCardNumber}</p>
              )}
              <Link
                href={`/customers/${contract.customer.id}`}
                className="mt-3 block text-xs text-primary-600 hover:text-primary-700"
              >
                ดูโปรไฟล์ลูกค้า →
              </Link>
            </div>

            {/* Progress */}
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm px-5 py-4">
              <h2 className="text-sm font-semibold text-gray-900 mb-3">ความคืบหน้าการชำระ</h2>
              {contract.installments.length > 0 ? (
                <>
                  <div className="flex justify-between text-xs text-gray-500 mb-1.5">
                    <span>ชำระแล้ว {paidInstallments} งวด</span>
                    <span>คงเหลือ {remainingInstallments} งวด</span>
                  </div>
                  <div className="w-full bg-gray-100 rounded-full h-2">
                    <div
                      className="bg-primary-600 h-2 rounded-full transition-all"
                      style={{
                        width: `${Math.round((paidInstallments / contract.installments.length) * 100)}%`,
                      }}
                    />
                  </div>
                  <p className="text-xs text-gray-500 mt-1.5 text-right">
                    ชำระแล้ว {Math.round((paidInstallments / contract.installments.length) * 100)}%
                  </p>
                </>
              ) : (
                <p className="text-xs text-gray-400">ยังไม่มีงวดผ่อนชำระ</p>
              )}
            </div>

            {/* Actions */}
            {showActions && canEdit && (
              <div ref={actionsRef} className="bg-white rounded-xl border border-gray-200 shadow-sm px-5 py-4">
                <h2 className="text-sm font-semibold text-gray-900 mb-3">อัปเดตสัญญา</h2>
                <UpdateStatusPanel key={contract.updatedAt} contract={contract} onUpdated={refreshContract} />
              </div>
            )}
          </div>
        </div>

        {/* Full width: the schedule has nine columns */}
        <div className="space-y-6 mt-6">
          {/* Installment Schedule */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-900">
                ตารางผ่อนชำระ
              </h2>
              <div className="flex items-center gap-3">
                <span className="text-xs text-gray-500">
                  ชำระแล้ว {paidInstallments} / {contract.installments.length} งวด
                  {waitingInstallments > 0 && ` · รออนุมัติ ${waitingInstallments} งวด`}
                </span>
                {hasAction("contracts", "edit_schedule") &&
                  (contract.scheduleLockReason ? (
                    <span className="text-xs text-gray-400">แก้ตารางไม่ได้: {contract.scheduleLockReason}</span>
                  ) : (
                    <button
                      type="button"
                      onClick={openScheduleEdit}
                      className="px-3 py-1.5 text-xs font-medium text-primary-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
                    >
                      แก้ตารางค่างวด
                    </button>
                  ))}
              </div>
            </div>
            {contract.installments.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-gray-400">
                ยังไม่มีการสร้างงวดผ่อนชำระ
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50">
                      <th className="text-center px-2.5 2xl:px-4 py-3 font-medium text-gray-500">#</th>
                      <th className="text-left px-2.5 2xl:px-4 py-3 font-medium text-gray-500">กำหนดชำระ</th>
                      {hasAmortizationData && (
                        <>
                          <th className="text-right px-2.5 2xl:px-4 py-3 font-medium text-gray-500">เงินต้น</th>
                          <th className="text-right px-2.5 2xl:px-4 py-3 font-medium text-gray-500">ดอกเบี้ย</th>
                        </>
                      )}
                      <th className="text-right px-2.5 2xl:px-4 py-3 font-medium text-gray-500">ยอดที่ต้องชำระ</th>
                      {hasAmortizationData && (
                        <th className="text-right px-2.5 2xl:px-4 py-3 font-medium text-gray-500">
                          {isFlat ? "คงเหลือ" : "เงินต้นคงเหลือ"}
                        </th>
                      )}
                      <th className="text-right px-2.5 2xl:px-4 py-3 font-medium text-gray-500">ชำระแล้ว</th>
                      <th className="text-left px-2.5 2xl:px-4 py-3 font-medium text-gray-500">การชำระเงินและใบกำกับ</th>
                      <th className="text-center px-2.5 2xl:px-4 py-3 font-medium text-gray-500">สถานะ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {isFlat && downPayment > 0 && (
                      <tr className="border-b border-gray-50">
                        <td className="px-2.5 2xl:px-4 py-3 text-center text-gray-500">ดาวน์</td>
                        <td className="px-2.5 2xl:px-4 py-3 text-gray-600">{formatDate(contract.startDate)}</td>
                        <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-500">—</td>
                        <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-500">—</td>
                        <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-900">{formatPrice(downPayment)}</td>
                        <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-500">{formatPrice(totalAmount)}</td>
                        <td colSpan={3} className="px-2.5 2xl:px-4 py-3 text-xs text-gray-400">
                          ดูการรับเงินดาวน์ที่รายการขาย
                        </td>
                      </tr>
                    )}
                    {installments.map((inst) => {
                      const linkedPayments = inst.payments ?? [];
                      const badge = installmentBadge(inst, contract.status);
                      return (
                        <tr key={inst.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                          <td className="px-2.5 2xl:px-4 py-3 text-center text-gray-500">{inst.installmentNumber}</td>
                          <td className="px-2.5 2xl:px-4 py-3 text-gray-600">{formatDate(inst.dueDate)}</td>
                          {hasAmortizationData && (
                            <>
                              <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-700">
                                {inst.principalPortion != null
                                  ? formatPrice(Number(inst.principalPortion))
                                  : "—"}
                              </td>
                              <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-500">
                                {inst.interestPortion != null && Number(inst.interestPortion) > 0
                                  ? formatPrice(Number(inst.interestPortion))
                                  : "—"}
                              </td>
                            </>
                          )}
                          <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-900">{formatPrice(Number(inst.amountDue))}</td>
                          {hasAmortizationData && (
                            <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-500">
                              {inst.remainingBalance != null
                                ? formatPrice(Number(inst.remainingBalance))
                                : "—"}
                            </td>
                          )}
                          <td className="px-2.5 2xl:px-4 py-3 text-right text-gray-600">
                            {Number(inst.amountPaid) > 0 ? (
                              <div>
                                <p className="font-semibold text-gray-900">{formatPrice(Number(inst.amountPaid))}</p>
                                {inst.status === "partially_paid" && (
                                  <p
                                    className={`text-[10px] font-medium ${
                                      isAdvancePartial(inst.status, inst.dueDate)
                                        ? "text-sky-600"
                                        : "text-orange-600"
                                    }`}
                                  >
                                    (คงเหลือ {formatPrice(outstanding(inst.amountDue, inst.amountPaid))})
                                  </p>
                                )}
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          
                          {/* Payments & Invoices checklist */}
                          <td className="px-2.5 2xl:px-4 py-3 text-xs text-gray-600">
                            {linkedPayments.length > 0 ? (
                              <div className="space-y-1.5 min-w-[220px] max-w-[280px] whitespace-normal">
                                {linkedPayments.map((p) => (
                                  <div key={p.id} className="border-b border-dashed border-gray-100 pb-1 last:border-0 last:pb-0">
                                    <div className="flex justify-between font-medium text-gray-800">
                                      <span>{formatPrice(p.amount)}{p.isLateFee && " (ค่าปรับ)"}</span>
                                      <span className="text-[10px] uppercase text-gray-400">{TH.paymentChannel[p.paymentChannel] ?? p.paymentChannel}</span>
                                    </div>
                                    <div className="flex justify-between text-[10px] text-gray-400">
                                      <span>{formatDate(p.paymentDate)}</span>
                                      <span className={`${PAYMENT_STATE_TEXT[paymentState(p)]} font-semibold`}>
                                        {PAYMENT_STATE_LABELS[paymentState(p)]}
                                      </span>
                                    </div>
                                    {/* Tax Invoices linked to this payment */}
                                    {p.taxInvoices?.map((inv) => (
                                      <div key={inv.id} className="flex justify-between items-center bg-gray-50 rounded px-1.5 py-0.5 mt-1 text-[10px]">
                                        <span className="font-mono text-gray-600">📄 {inv.invoiceNumber}</span>
                                        <a
                                          href={`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000/api/v1"}/payments/invoices/${inv.id}/print`}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="text-primary-600 hover:text-primary-700 font-semibold"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                          }}
                                        >
                                          พิมพ์
                                        </a>
                                      </div>
                                    ))}
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-gray-400 font-light">—</span>
                            )}
                          </td>

                          <td className="px-2.5 2xl:px-4 py-3 text-center">
                            <div className="flex flex-col items-center">
                              <span
                                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${badge.className}`}
                              >
                                {badge.label}
                              </span>
                              {inst.status === "partially_paid" && (
                                <span
                                  className={`text-[10px] mt-1 font-semibold ${
                                    isAdvancePartial(inst.status, inst.dueDate)
                                      ? "text-sky-600"
                                      : "text-orange-600"
                                  }`}
                                >
                                  คงเหลือ: {formatPrice(outstanding(inst.amountDue, inst.amountPaid))}
                                </span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <LateFeeCard contract={contract} onChanged={refreshContract} />

          {/* Payment History */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
            <div className="px-5 py-4 border-b border-gray-100">
              <h2 className="text-sm font-semibold text-gray-900">
                ประวัติการชำระเงิน ({contract.payments.length})
              </h2>
            </div>
            {contract.payments.length === 0 ? (
              <div className="px-5 py-8 text-center text-sm text-gray-400">
                ยังไม่มีการบันทึกการชำระเงิน
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50">
                      <th className="text-left px-5 py-3 font-medium text-gray-500">วันที่</th>
                      <th className="text-right px-5 py-3 font-medium text-gray-500">จำนวนเงิน</th>
                      <th className="text-left px-5 py-3 font-medium text-gray-500">ช่องทาง</th>
                      <th className="text-center px-5 py-3 font-medium text-gray-500">การอนุมัติ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contract.payments.map((payment) => {
                      const { note, reason } = paymentNoteParts(payment.notes);
                      return (
                        <tr key={payment.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                          <td className="px-5 py-3 text-gray-600">
                            {formatDate(payment.paymentDate)}
                            {(note || reason) && (
                              <div className="text-xs text-gray-500 whitespace-normal min-w-[12rem]">
                                {note && <p className="whitespace-pre-line">{note}</p>}
                                {reason && <p>เหตุผลที่ปฏิเสธ: {reason}</p>}
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-3 text-right font-medium text-gray-900">
                            {formatPrice(payment.amount)}
                            {payment.isLateFee && <span className="block text-xs font-normal text-gray-500">ค่าปรับ</span>}
                          </td>
                          <td className="px-5 py-3 text-gray-600">
                            {TH.paymentChannel[payment.paymentChannel] ?? payment.paymentChannel.replace("_", " ")}
                          </td>
                          <td className="px-5 py-3 text-center">
                            <StatusBadge status={paymentState(payment)} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
      <FormModal
        open={editingSchedule && !contract.scheduleLockReason}
        onClose={() => setEditingSchedule(false)}
        title={`แก้ตารางค่างวด ${contract.contractNumber}`}
        maxWidth="max-w-xl"
      >
        <EditScheduleForm
          contract={contract}
          onCancel={() => setEditingSchedule(false)}
          onSaved={() => {
            setEditingSchedule(false);
            fetchContract();
          }}
        />
      </FormModal>
    </DashboardLayout>
  );
}
