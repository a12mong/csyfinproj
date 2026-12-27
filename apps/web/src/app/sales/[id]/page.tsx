"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/contexts/AuthContext";
import { API_BASE_URL, apiFetch } from "@/lib/api";
import { formatPrice, formatDate, TH, saleStatusLabel, interestRateLabel, installmentLabel, sumMoney, toNum, round2, outstanding } from "@/lib/format";
import { paymentState, PAYMENT_STATE_LABELS, type PaymentState } from "@/lib/paymentStatus";
import type { Installment } from "@csyfinproj/shared";
import CancelSale from "./CancelSale";
import SaleMoneyCard from "./SaleMoneyCard";
import type { SaleDetail } from "./types";

// ─── installment status badge ─────────────────────────────────────────────────

// "Overdue" is worked out from the due date; the stored status never says it
const isInstallmentOverdue = (i: Installment) => installmentLabel(i) === TH.installmentStatus.overdue;

type InstallmentRow = SaleDetail["installments"][number];

/** What was paid on an installment itself, late fees left out. */
const paidOn = (i: InstallmentRow, state: PaymentState) =>
  sumMoney((i.payments ?? []).filter((p) => !p.isLateFee && paymentState(p) === state), (p) => p.amount);

const hasWaitingPayment = (i: InstallmentRow) =>
  (i.payments ?? []).some((p) => !p.isLateFee && paymentState(p) === "pending");

/** An installment is marked paid when the money is recorded; it counts once that is approved. */
const isPaid = (i: InstallmentRow) => i.status === "paid" && !hasWaitingPayment(i);

function InstallmentBadge({ installment }: { installment: InstallmentRow }) {
  if (installment.status === "paid" && !isPaid(installment)) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-yellow-50 text-yellow-700">
        จ่ายครบ รออนุมัติ
      </span>
    );
  }
  const style = isInstallmentOverdue(installment)
    ? "bg-red-50 text-red-700"
    : installment.status === "paid"
      ? "bg-green-50 text-green-700"
      : installment.status === "partially_paid"
        ? "bg-orange-50 text-orange-700"
        : "bg-yellow-50 text-yellow-700";
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${style}`}>
      {installmentLabel(installment)}
    </span>
  );
}

const PAYMENT_STATE_STYLES: Record<PaymentState, string> = {
  approved: "text-green-600",
  pending: "text-amber-500",
  rejected: "text-red-600",
};

const INVOICE_TYPE_LABELS: Record<string, string> = {
  motorcycle: "ค่ารถ",
  down_payment: "เงินดาวน์",
  commission: "ค่าคอมมิชชัน",
  installment: "ค่างวด",
  addon: "สินค้า/บริการเสริม",
  wholesale: "ขายส่ง",
};

const ADDON_TYPE_LABELS: Record<string, string> = {
  service: "บริการ",
  part: "อะไหล่",
  accessory: "อุปกรณ์เสริม",
};

// ─── sale status badge ────────────────────────────────────────────────────────

const SALE_STATUS_STYLES: Record<string, string> = {
  active: "bg-blue-50 text-blue-700",
  completed: "bg-green-50 text-green-700",
  defaulted: "bg-red-50 text-red-700",
  cancelled: "bg-gray-100 text-gray-500",
};

// ─── page ─────────────────────────────────────────────────────────────────────

export default function SaleDetailPage() {
  const params = useParams<{ id: string }>();
  const { hasAction } = useAuth();
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchSale = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ data: SaleDetail }>(`/sales/${params.id}`);
      setSale(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูลรายการขายได้");
    } finally {
      setLoading(false);
    }
  }, [params.id]);

  useEffect(() => {
    fetchSale();
  }, [fetchSale]);

  if (loading) {
    return (
      <DashboardLayout>
        <div className="px-8 py-8">
          <div className="h-8 w-48 bg-gray-100 rounded animate-pulse mb-4" />
          <div className="bg-white rounded-xl border border-gray-200 p-6 space-y-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-6 bg-gray-100 rounded animate-pulse" />
            ))}
          </div>
        </div>
      </DashboardLayout>
    );
  }

  if (error || !sale) {
    return (
      <DashboardLayout>
        <div className="px-8 py-8">
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error ?? "ไม่พบรายการขาย"}
          </div>
          <Link
            href="/sales"
            className="mt-4 inline-block text-sm text-primary-600 hover:underline"
          >
            ← กลับไปหน้ารายการขาย
          </Link>
        </div>
      </DashboardLayout>
    );
  }

  const isInstallment = sale.paymentMethod === "installment";
  const isFinanceCompany = sale.paymentMethod === "finance_company";
  const financedLabel = isFinanceCompany ? "ยอดจัดไฟแนนซ์" : "ยอดผ่อนกับร้าน";
  const isCash = sale.paymentMethod === "cash";
  const bill = sale.wholesaleBill ?? null;
  // Paid in full by one buyer: there is no down payment and nothing is financed
  const isWholePrice = isCash || bill !== null;
  const isCancelled = sale.status === "cancelled";
  const cashOwed = isCash && (sale.receivables ?? []).some((r) => r.purpose === "motorcycle" && r.approved < r.expected);
  const showCost = hasAction("inventory", "view_cost_price");
  const discount = toNum(sale.discountAmount);

  const installments: InstallmentRow[] = sale.installments ?? [];
  const paidCount = installments.filter(isPaid).length;
  const waitingCount = installments.filter((i) => i.status === "paid" && !isPaid(i)).length;
  const overdueCount = installments.filter(isInstallmentOverdue).length;
  const totalPaid = sumMoney(installments, (i) => paidOn(i, "approved"));
  const totalWaiting = sumMoney(installments, (i) => paidOn(i, "pending"));
  // What is left to pay includes the interest once there is a contract
  const linkedContract = sale.linkedContract;
  const remaining = round2(toNum(linkedContract?.totalAmount ?? sale.financeAmount) - totalPaid);
  const toReturn = isCancelled ? [] : sale.cancelledContracts.filter((c) => c.approvedAmount > 0);

  return (
    <DashboardLayout>
      <div className="px-8 py-6 max-w-4xl">
        {/* Breadcrumb */}
        <div className="flex items-center gap-2 text-sm text-gray-500 mb-6">
          <Link href="/sales" className="hover:text-gray-700 transition-colors">
            รายการขาย
          </Link>
          <span>/</span>
          <span className="text-gray-900 font-medium">
            {formatDate(sale.saleDate)}
          </span>
        </div>

        {/* Header */}
        <div className="flex items-start justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">
              {sale.motorcycle.brand} {sale.motorcycle.model}{" "}
              {sale.motorcycle.year}
            </h1>
            <div className="flex items-center gap-3 mt-2">
              <span className="text-sm text-gray-500">
                {formatDate(sale.saleDate)}
              </span>
              <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                  SALE_STATUS_STYLES[sale.status] ?? "bg-gray-100 text-gray-500"
                }`}
              >
                {saleStatusLabel(sale)}
              </span>
            </div>
          </div>
          <CancelSale sale={sale} onCancelled={fetchSale} />
        </div>

        {isCancelled && (
          <div
            className={`mb-6 rounded-lg border px-4 py-3 text-sm ${
              sale.approvedAmount > 0
                ? "bg-red-50 border-red-300 text-red-700"
                : "bg-gray-50 border-gray-200 text-gray-600"
            }`}
          >
            <p className="font-semibold">รายการขายนี้ถูกยกเลิกแล้ว</p>
            {sale.approvedAmount > 0 && (
              <p className="mt-1">
                มีเงินรับแล้ว {formatPrice(sale.approvedAmount)} ต้องคืนเงิน/ออกใบลดหนี้นอกระบบ
              </p>
            )}
          </div>
        )}

        {/* Cash completed notice */}
        {isCash && !isCancelled && (
          cashOwed ? (
            <div className="mb-6 rounded-lg bg-amber-50 border border-amber-200 px-4 py-3 text-sm text-amber-800">
              เงินค่ารถยังไม่ได้รับการอนุมัติ ระบบจะออกใบกำกับภาษีเมื่ออนุมัติที่{" "}
              <Link href="/payments" className="font-semibold underline">
                หน้ารับชำระ
              </Link>
            </div>
          ) : (
            <div className="mb-6 flex items-center gap-2 rounded-lg bg-green-50 border border-green-200 px-4 py-3">
              <span className="text-green-600">✓</span>
              <p className="text-sm text-green-700">รายการขายเงินสดนี้เสร็จสิ้นและรับเงินแล้ว</p>
            </div>
          )
        )}

        {bill && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">
            <p>
              รถคันนี้อยู่ในบิลขายส่ง <strong>{bill.billNumber}</strong> ครบกำหนด {formatDate(bill.dueDate)} รับเงิน ออกใบเสร็จ และยกเลิกได้ที่บิล
            </p>
            <Link href={`/sales?tab=wholesale&bill=${bill.id}`} className="font-semibold underline">
              เปิดบิล
            </Link>
          </div>
        )}

        {/* Finance company notice */}
        {isFinanceCompany && (
          <div className="mb-6 rounded-lg bg-blue-50 border border-blue-200 px-4 py-3">
            <p className="text-sm text-blue-700">
              รายการขายนี้เป็นรายการขายผ่านบริษัทไฟแนนซ์ <strong>{sale.financeCompanyName ?? "บริษัทไฟแนนซ์"}</strong>
            </p>
          </div>
        )}

        {/* Linked contract notice */}
        {linkedContract && (
          <div className="mb-6 rounded-lg bg-emerald-50 border border-emerald-200 px-4 py-3 flex items-center justify-between shadow-sm">
            <p className="text-sm text-emerald-800">
              รายการขายนี้เชื่อมโยงกับสัญญาเช่าซื้อเลขที่: <strong>{linkedContract.contractNumber}</strong> (สถานะ: <span className="font-semibold">{TH.contractStatus[linkedContract.status] ?? linkedContract.status}</span>)
            </p>
            <Link
              href={`/contracts/${linkedContract.id}`}
              className="text-xs font-semibold text-emerald-700 bg-emerald-100 hover:bg-emerald-200 px-3 py-1.5 rounded-lg transition-colors border border-emerald-200"
            >
              ไปหน้าสัญญา →
            </Link>
          </div>
        )}

        {sale.cancelledContracts.length > 0 && (
          <p className="mb-6 text-xs text-gray-500">
            สัญญาที่ยกเลิกแล้ว:{" "}
            {sale.cancelledContracts.map((c, i) => (
              <span key={c.id}>
                {i > 0 && ", "}
                <Link href={`/contracts/${c.id}`} className="text-primary-600 hover:underline">
                  {c.contractNumber}
                </Link>
              </span>
            ))}
          </p>
        )}

        {toReturn.length > 0 && (
          <div role="alert" className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {toReturn.map((c) => (
              <p key={c.id}>
                สัญญา {c.contractNumber} ที่ยกเลิกแล้วรับเงินไว้ {formatPrice(c.approvedAmount)}{" "}
                ต้องคืนเงินหรือหักกับสัญญาใหม่นอกระบบ
              </p>
            ))}
          </div>
        )}

        {/* Summary cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mb-6">
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
            <p className="text-xs text-gray-500 mb-1">ราคารวม</p>
            <p className="text-lg font-bold text-gray-900">
              {formatPrice(sale.totalPrice)}
            </p>
            {discount > 0 && (
              <p className="text-xs text-green-700 mt-0.5">
                ส่วนลด -{formatPrice(discount)}
              </p>
            )}
          </div>
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
            <p className="text-xs text-gray-500 mb-1">{isWholePrice ? "ราคาสุทธิ" : "เงินดาวน์"}</p>
            <p className="text-lg font-bold text-gray-900">
              {formatPrice(isWholePrice ? toNum(sale.totalPrice) - discount : sale.downPayment)}
            </p>
          </div>
          {!isWholePrice && (
            <>
              <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
                <p className="text-xs text-gray-500 mb-1">{financedLabel}</p>
                <p className="text-lg font-bold text-gray-900">
                  {formatPrice(sale.financeAmount)}
                </p>
              </div>
              {isInstallment && !isCancelled && (
                <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
                  <p className="text-xs text-gray-500 mb-1">คงเหลือ</p>
                  <p
                    className={`text-lg font-bold ${
                      remaining > 0 ? "text-gray-900" : "text-green-600"
                    }`}
                  >
                    {formatPrice(Math.max(0, remaining))}
                  </p>
                  {totalWaiting > 0 && (
                    <p className="text-xs text-amber-600 mt-0.5">รออนุมัติ {formatPrice(totalWaiting)}</p>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Info sections */}
        <div className="grid sm:grid-cols-2 gap-4 mb-6">
          {/* Customer */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">
              ลูกค้า
            </p>
            <p className="text-sm font-semibold text-gray-900">
              {sale.customer.name}
            </p>
            <p className="text-sm text-gray-500 mt-1">{sale.customer.phone}</p>
            {sale.customer.email && (
              <p className="text-sm text-gray-500">{sale.customer.email}</p>
            )}
            <Link
              href={`/customers/${sale.customer.id}`}
              className="mt-2 inline-block text-xs text-primary-600 hover:underline"
            >
              ดูโปรไฟล์ →
            </Link>
          </div>

          {/* Motorcycle */}
          <div className="bg-white rounded-xl border border-gray-200 shadow-sm p-4">
            <p className="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-3">
              รถจักรยานยนต์
            </p>
            <p className="text-sm font-semibold text-gray-900">
              {sale.motorcycle.brand} {sale.motorcycle.model}{" "}
              {sale.motorcycle.year}
            </p>
            <p className="text-sm text-gray-500 mt-1">
              {sale.motorcycle.color}
            </p>
            <p className="text-xs text-gray-400 font-mono mt-1">
              {sale.motorcycle.chassisNumber}
            </p>
          </div>
        </div>

        <SaleMoneyCard sale={sale} onChanged={fetchSale} />

        {/* Sale details */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm divide-y divide-gray-100 mb-6">
          {[
            {
              label: "ประเภทการขาย",
              value: (
                <span>
                  {TH.paymentMethod[sale.paymentMethod] ?? sale.paymentMethod}
                </span>
              ),
            },
            ...(isFinanceCompany && sale.financeCompanyName
              ? [{ label: "สถาบันการเงิน", value: sale.financeCompanyName }]
              : []),
            ...(isFinanceCompany && sale.financeReferenceNumber
              ? [{ label: "เลขอ้างอิงไฟแนนซ์", value: sale.financeReferenceNumber }]
              : []),
            ...(!isWholePrice
              ? [{ label: financedLabel, value: formatPrice(sale.financeAmount) }]
              : []),
            ...(isFinanceCompany
              ? [
                  {
                    label: "ค่าคอมมิชชัน",
                    value: sale.commissionAwaited
                      ? "รอทราบยอด"
                      : toNum(sale.commissionAmount) > 0
                        ? formatPrice(sale.commissionAmount)
                        : "ไม่มีหรือไม่ได้ระบุ",
                  },
                ]
              : []),
            ...(sale.invoiceCustomer
              ? [{ label: "ผู้รับใบกำกับ", value: sale.invoiceCustomer.name }]
              : []),
            ...(isInstallment
              ? [
                  // Terms are agreed on the contract, not on the sale
                  ...(linkedContract
                    ? [
                        { label: "จำนวนงวด", value: `${linkedContract.numInstallments} งวด` },
                        {
                          label: "อัตราดอกเบี้ย",
                          value: interestRateLabel(linkedContract.interestMethod, linkedContract.interestRate),
                        },
                      ]
                    : []),
                  ...(sale.installments.length > 0
                    ? [
                        {
                          label: "ความคืบหน้า",
                          value: (
                            <span>
                              ชำระแล้ว {paidCount} / {installments.length} งวด
                              {waitingCount > 0 && (
                                <span className="ml-2 text-amber-600">(รออนุมัติ {waitingCount} งวด)</span>
                              )}
                              {overdueCount > 0 && (
                                <span className="ml-2 text-red-600">
                                  (เกินกำหนด {overdueCount} งวด)
                                </span>
                              )}
                            </span>
                          ),
                        },
                      ]
                    : []),
                ]
              : []),
            ...(sale.addons.length > 0
              ? [
                  {
                    label: "บริการเสริม",
                    value: sale.addons.map((a) => a.name).join(", "),
                  },
                ]
              : []),
            ...(sale.soldBy ? [{ label: "ผู้ขาย", value: sale.soldBy.name }] : []),
            ...(sale.notes
              ? [{ label: "หมายเหตุ", value: <span className="whitespace-pre-line">{sale.notes}</span> }]
              : []),
          ].map(({ label, value }) => (
            <div
              key={label}
              className="flex items-center justify-between gap-6 px-6 py-4"
            >
              <span className="text-sm text-gray-500 shrink-0">{label}</span>
              <span className="text-sm text-gray-900 text-right">{value}</span>
            </div>
          ))}
        </div>

        {/* Installment schedule — only for installment payment method */}
        {isInstallment && sale.installments.length > 0 && (
          <div>
            <h2 className="text-base font-semibold text-gray-900 mb-3">
              ตารางผ่อนชำระ
            </h2>
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50">
                      <th className="text-center px-5 py-3 font-medium text-gray-500 w-12">
                        #
                      </th>
                      <th className="text-left px-5 py-3 font-medium text-gray-500">
                        กำหนดชำระ
                      </th>
                      <th className="text-right px-5 py-3 font-medium text-gray-500">
                        ยอดที่ต้องชำระ
                      </th>
                      <th className="text-right px-5 py-3 font-medium text-gray-500">
                        ชำระแล้ว
                      </th>
                      <th className="text-left px-5 py-3 font-medium text-gray-500">
                        การชำระเงินและใบกำกับ
                      </th>
                      <th className="text-left px-5 py-3 font-medium text-gray-500">
                        สถานะ
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {installments.map((installment) => {
                      const linkedPayments = (installment as any).payments || [];
                      return (
                        <tr
                          key={installment.id}
                          className={`border-b border-gray-50 ${
                            isInstallmentOverdue(installment)
                              ? "bg-red-50/30"
                              : isPaid(installment)
                              ? "bg-green-50/20"
                              : ""
                          }`}
                        >
                          <td className="px-5 py-3 text-center text-gray-500">
                            {installment.installmentNumber}
                          </td>
                          <td className="px-5 py-3 text-gray-600">
                            {formatDate(installment.dueDate)}
                          </td>
                          <td className="px-5 py-3 text-right text-gray-900">
                            {formatPrice(Number(installment.amountDue))}
                          </td>
                          <td className="px-5 py-3 text-right text-gray-600">
                            {Number(installment.amountPaid) > 0 ? (
                              <div>
                                <p className="font-semibold text-gray-900">{formatPrice(Number(installment.amountPaid))}</p>
                                {installment.status === "partially_paid" && (
                                  <p className="text-[10px] text-orange-600 font-medium">
                                    (ขาด {formatPrice(outstanding(installment.amountDue, installment.amountPaid))})
                                  </p>
                                )}
                              </div>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="px-5 py-3 text-xs text-gray-600">
                            {linkedPayments.length > 0 ? (
                              <div className="space-y-1.5 min-w-[220px] max-w-[280px] whitespace-normal text-left">
                                {linkedPayments.map((p: any) => (
                                  <div key={p.id} className="border-b border-dashed border-gray-100 pb-1 last:border-0 last:pb-0">
                                    <div className="flex justify-between font-medium text-gray-800">
                                      <span>{formatPrice(Number(p.amount))}{p.isLateFee && " (ค่าปรับ)"}</span>
                                      <span className="text-[10px] uppercase text-gray-400">{TH.paymentChannel[p.paymentChannel] ?? p.paymentChannel}</span>
                                    </div>
                                    <div className="flex justify-between text-[10px] text-gray-400">
                                      <span>{formatDate(p.paymentDate)}</span>
                                      <span className={`${PAYMENT_STATE_STYLES[paymentState(p)]} font-semibold`}>
                                        {PAYMENT_STATE_LABELS[paymentState(p)]}
                                      </span>
                                    </div>
                                    {/* Tax Invoices linked to this payment */}
                                    {p.taxInvoices && p.taxInvoices.map((inv: any) => (
                                      <div key={inv.id} className="flex justify-between items-center bg-gray-50 rounded px-1.5 py-0.5 mt-1 text-[10px]">
                                        <span className="font-mono text-gray-600">📄 {inv.invoiceNumber}</span>
                                        <a
                                          href={`${API_BASE_URL}/payments/invoices/${inv.id}/print`}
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
                          <td className="px-5 py-3">
                            <div className="flex flex-col items-center">
                              <InstallmentBadge installment={installment} />
                              {installment.status === "partially_paid" && (
                                <span className="text-[10px] text-orange-600 mt-1 font-semibold">
                                  ค้างจ่าย: {formatPrice(outstanding(installment.amountDue, installment.amountPaid))}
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
            </div>
          </div>
        )}

        {isInstallment && sale.status === "active" && sale.installments.length === 0 && !linkedContract && toNum(sale.financeAmount) > 0 && (
          <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-5 mb-6">
            <h3 className="text-sm font-semibold text-yellow-800 mb-1">
              สัญญายังไม่ถูกสร้าง
            </h3>
            <p className="text-sm text-yellow-700 mb-3">
              รายการขายนี้เป็นการขายแบบผ่อนกับร้าน (เช่าซื้อ) จำเป็นต้องสร้างสัญญาเช่าซื้อเพื่อกำหนดจำนวนงวด ดอกเบี้ย และคำนวณตารางผ่อนชำระ
            </p>
            {hasAction("contracts", "edit") && (
              <Link
                href={`/contracts?open=new&customer_id=${sale.customerId}&sale_id=${sale.id}`}
                className="inline-flex items-center justify-center px-4 py-2 bg-yellow-600 hover:bg-yellow-700 text-white text-sm font-medium rounded-lg transition-colors shadow-sm"
              >
                สร้างสัญญาเช่าซื้อ
              </Link>
            )}
          </div>
        )}

        {/* Addons detailed list */}
        {sale.addons && sale.addons.length > 0 && (
          <div className="mt-6">
            <h2 className="text-base font-semibold text-gray-900 mb-3">
              รายละเอียดของแถมและบริการเสริม
            </h2>
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-100 bg-gray-50">
                      <th className="text-left px-5 py-3 font-medium text-gray-500">ชื่อ</th>
                      <th className="text-left px-5 py-3 font-medium text-gray-500">ประเภท</th>
                      <th className="text-left px-5 py-3 font-medium text-gray-500">รูปแบบการจ่ายเงิน</th>
                      {showCost && (
                        <th className="text-right px-5 py-3 font-medium text-gray-500">ทุนก่อน VAT</th>
                      )}
                      <th className="text-right px-5 py-3 font-medium text-gray-500">ราคาขายรวม VAT</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sale.addons.map((a: any) => (
                      <tr key={a.id} className="border-b border-gray-50 hover:bg-gray-50 transition-colors">
                        <td className="px-5 py-3 font-semibold text-gray-900 whitespace-normal min-w-[12rem]">{a.name}</td>
                        <td className="px-5 py-3 text-gray-600">{ADDON_TYPE_LABELS[a.type] ?? a.type}</td>
                        <td className="px-5 py-3 text-gray-600">
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            a.billingOption === "free_gift"
                              ? "bg-green-50 text-green-700"
                              : a.billingOption === "included_in_finance"
                              ? "bg-blue-50 text-blue-700"
                              : "bg-gray-100 text-gray-700"
                          }`}>
                            {a.billingOption === "free_gift"
                              ? "แถมฟรี"
                              : a.billingOption === "included_in_finance"
                              ? "รวมในยอดจัด"
                              : "จ่ายแยก"}
                          </span>
                        </td>
                        {showCost && (
                          <td className="px-5 py-3 text-right text-gray-500">
                            {formatPrice(a.costPrice)}
                          </td>
                        )}
                        <td className="px-5 py-3 text-right text-gray-900 font-semibold">
                          {formatPrice(Number(a.priceAtSale ?? a.price))}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* Tax Invoices direct printing */}
        {sale.taxInvoices && sale.taxInvoices.length > 0 && (
          <div className="mt-6">
            <h2 className="text-base font-semibold text-gray-900 mb-3">
              พิมพ์ใบกำกับภาษี
            </h2>
            <div className="bg-white rounded-xl border border-gray-200 shadow-sm divide-y divide-gray-100 overflow-hidden">
              {sale.taxInvoices.map((inv: any) => (
                <div key={inv.id} className="flex items-center justify-between px-5 py-4 hover:bg-gray-50 transition-colors">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-semibold text-gray-900">📄 {inv.invoiceNumber}</span>
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold bg-gray-100 text-gray-600`}>
                        {INVOICE_TYPE_LABELS[inv.type] ?? inv.type}
                      </span>
                    </div>
                    <p className="text-xs text-gray-500 mt-1">
                      ออกเมื่อ: {formatDate(inv.issuedAt)} · ยอดรวม: <span className="font-semibold text-gray-900">{formatPrice(Number(inv.totalAmount))}</span> (VAT: {formatPrice(Number(inv.vatAmount))})
                    </p>
                  </div>
                  <button
                    onClick={() => window.open(`${API_BASE_URL}/payments/invoices/${inv.id}/print`, "_blank")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-primary-600 text-white hover:bg-primary-700 text-xs font-semibold rounded-lg transition-colors shadow-sm"
                  >
                    🖨️ พิมพ์ใบกำกับ
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="mt-6">
          <Link
            href="/sales"
            className="text-sm text-gray-500 hover:text-gray-700"
          >
            ← กลับไปหน้ารายการขาย
          </Link>
        </div>
      </div>
    </DashboardLayout>
  );
}
