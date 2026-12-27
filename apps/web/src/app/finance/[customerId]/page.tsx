"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import Link from "next/link";
import { BikeText } from "@/components/Bike";
import DashboardLayout from "@/components/DashboardLayout";
import { InstallmentBadge } from "@/components/StatusBadge";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/contexts/AuthContext";
import {
  formatPrice,
  formatDate,
  outstanding,
  todayLocalISO,
  TH,
} from "@/lib/format";
import { isPaidUnapproved } from "@/lib/paymentStatus";
import type { CustomerDetail } from "@/app/customers/[id]/types";
import type {
  ContractListItem,
  ContractDetail,
  ContractInstallment,
  PaginatedResponse,
} from "@csyfinproj/shared";
import { Notice, PageHeader, Th } from "@/components/ui";

// The API caps list endpoints at 100 rows per page.
const CONTRACTS_LIMIT = 100;

/** Contracts whose money is still owed, as on the server. */
const isLive = (contract: ContractDetail) => contract.status === "active" || contract.status === "defaulted";

/** Past its due date and not paid. Due today is not overdue. */
const isOverdue = (inst: ContractInstallment, today: string) =>
  inst.status !== "paid" && inst.dueDate.slice(0, 10) < today;

export default function CustomerFinancePage() {
  const params = useParams<{ customerId: string }>();
  const customerId = params.customerId;
  const { hasPermission } = useAuth();
  const canReceivePayment = hasPermission("payments", "canEdit");
  const today = todayLocalISO();

  const [customer, setCustomer] = useState<CustomerDetail | null>(null);
  const [contracts, setContracts] = useState<ContractDetail[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      setLoading(true);
      setError(null);
      try {
        // Installments belong to contracts: list the customer's contracts,
        // then load each contract's detail (which includes its installments).
        const [customerRes, contractsRes] = await Promise.all([
          apiFetch<{ data: CustomerDetail }>(`/customers/${customerId}`),
          apiFetch<PaginatedResponse<ContractListItem>>(
            `/contracts?customer_id=${encodeURIComponent(customerId)}&limit=${CONTRACTS_LIMIT}`
          ),
        ]);
        const details = await Promise.all(
          (contractsRes.data ?? []).map((c) =>
            apiFetch<{ data: ContractDetail }>(`/contracts/${c.id}`).then(
              (r) => r.data
            )
          )
        );
        setCustomer(customerRes.data);
        setContracts(details);
      } catch (err) {
        setError(err instanceof Error ? err.message : "โหลดข้อมูลลูกค้าไม่สำเร็จ");
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [customerId]);

  const liveInstallments = contracts.filter(isLive).flatMap((contract) => contract.installments ?? []);
  const waitingCount = liveInstallments.filter(isPaidUnapproved).length;
  const paidCount = liveInstallments.filter((i) => i.status === "paid").length - waitingCount;
  const lateFeeOf = (contractId: string) =>
    customer?.contracts.find((c) => c.id === contractId)?.late_fee_outstanding ?? 0;

  return (
    <DashboardLayout>
      <div className="px-8 py-6">
        {/* Back link */}
        <div className="mb-4">
          <Link
            href="/finance"
            className="text-sm text-primary-600 hover:text-primary-700"
          >
            &larr; กลับไปหน้าการเงิน
          </Link>
        </div>

        {loading ? (
          <div className="space-y-4">
            {Array.from({ length: 3 }).map((_, i) => (
              <div
                key={i}
                className="h-20 bg-gray-100 rounded-xl animate-pulse"
              />
            ))}
          </div>
        ) : error ? (
          <Notice tone="error">{error}</Notice>
        ) : (
          <>
            {/* Customer Header */}
            {customer && (
              <div className="bg-white rounded-xl border border-gray-200 px-6 py-5 mb-6">
                <div className="flex items-start justify-between">
                  <div>
                    <PageHeader
                      title={customer.name}
                      note={<>{customer.phone} {customer.email && ( <span className="ml-2">&middot; {customer.email}</span> )}</>}
                      className="mb-0"
                    />
                    <p className="text-xs text-gray-400 font-mono mt-0.5">
                      เลขบัตรประชาชน: {customer.idCardNumber}
                    </p>
                  </div>
                  <Link
                    href={`/customers/${customerId}`}
                    className="text-sm text-primary-600 hover:text-primary-700 font-medium"
                  >
                    ข้อมูลลูกค้า
                  </Link>
                </div>

                {/* Summary */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-5 pt-5 border-t border-gray-100">
                  <div>
                    <p className="text-xs text-gray-500">ยอดค่างวดคงเหลือ</p>
                    <p
                      className={`text-xl font-bold mt-0.5 ${
                        customer.totalDebt > 0 ? "text-red-600" : "text-green-600"
                      }`}
                    >
                      {formatPrice(customer.totalDebt)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">ค่าปรับค้าง</p>
                    <p
                      className={`text-xl font-bold mt-0.5 ${
                        customer.late_fee_debt > 0 ? "text-red-600" : "text-gray-900"
                      }`}
                    >
                      {formatPrice(customer.late_fee_debt)}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">เกินกำหนด</p>
                    <p
                      className={`text-xl font-bold mt-0.5 ${
                        customer.overdueCount > 0 ? "text-red-600" : "text-gray-900"
                      }`}
                    >
                      {customer.overdueCount} งวด
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-gray-500">ชำระครบแล้ว</p>
                    <p className="text-xl font-bold text-green-600 mt-0.5">
                      {paidCount} / {liveInstallments.length} งวด
                    </p>
                    {waitingCount > 0 && (
                      <p className="text-xs text-yellow-700">รออนุมัติอีก {waitingCount} งวด</p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Installment Schedule */}
            {contracts.length === 0 ? (
              <div className="bg-white rounded-xl border border-gray-200 px-5 py-12 text-center text-sm text-gray-400">
                ลูกค้ารายนี้ยังไม่มีสัญญาผ่อน
              </div>
            ) : (
              <div className="space-y-6">
                {contracts.map((contract) => (
                  <div
                    key={contract.id}
                    className="bg-white rounded-xl border border-gray-200 overflow-hidden"
                  >
                    {/* Contract header */}
                    <div className="px-6 py-4 border-b border-gray-100 bg-gray-50 flex items-center justify-between">
                      <div>
                        <p className="text-sm font-semibold text-gray-900">
                          {contract.contractNumber}
                        </p>
                        {(contract.contractSales ?? []).map(
                          (cs) => cs.sale?.motorcycle && <BikeText key={cs.id} bike={cs.sale.motorcycle} className="mt-0.5" />
                        )}
                        <p className="text-xs text-gray-500 mt-0.5">
                          เริ่มสัญญา {formatDate(contract.startDate)} &middot;{" "}
                          {contract.numInstallments} งวด &middot;{" "}
                          {formatPrice(contract.totalAmount)} &middot;{" "}
                          {TH.contractStatus[contract.status] ?? contract.status}
                        </p>
                        {lateFeeOf(contract.id) > 0 && (
                          <p className="text-xs font-semibold text-red-600 mt-0.5">
                            ค่าปรับค้าง {formatPrice(lateFeeOf(contract.id))}
                          </p>
                        )}
                      </div>
                      <Link
                        href={`/contracts/${contract.id}`}
                        className="text-xs text-primary-600 hover:text-primary-700 font-medium"
                      >
                        ดูสัญญา
                      </Link>
                    </div>

                    {/* Installments table */}
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="border-b border-gray-100">
                            <Th>งวดที่</Th>
                            <Th>ครบกำหนด</Th>
                            <Th align="right">ค่างวด</Th>
                            <Th align="right">ชำระแล้ว</Th>
                            <Th align="right">คงเหลือ</Th>
                            <Th align="center">สถานะ</Th>
                            <Th />
                          </tr>
                        </thead>
                        <tbody>
                          {[...(contract.installments ?? [])]
                            .sort((a, b) => a.installmentNumber - b.installmentNumber)
                            .map((inst) => {
                              const overdue = isLive(contract) && isOverdue(inst, today);
                              const balance = outstanding(inst.amountDue, inst.amountPaid);
                              return (
                                <tr
                                  key={inst.id}
                                  className={`border-b border-gray-50 hover:bg-gray-50 transition-colors ${
                                    overdue ? "bg-red-50/40" : ""
                                  }`}
                                >
                                  <td className="px-5 py-3 text-gray-500 font-mono text-xs">
                                    {inst.installmentNumber}
                                  </td>
                                  <td
                                    className={`px-5 py-3 ${
                                      overdue
                                        ? "text-red-600 font-medium"
                                        : "text-gray-600"
                                    }`}
                                  >
                                    {formatDate(inst.dueDate)}
                                    {overdue && (
                                      <span className="ml-1 text-xs text-red-400">
                                        &#9888;
                                      </span>
                                    )}
                                  </td>
                                  <td className="px-5 py-3 text-right font-medium text-gray-900">
                                    {formatPrice(inst.amountDue)}
                                  </td>
                                  <td className="px-5 py-3 text-right text-gray-600">
                                    {formatPrice(inst.amountPaid)}
                                  </td>
                                  <td
                                    className={`px-5 py-3 text-right font-medium ${
                                      balance > 0
                                        ? "text-red-600"
                                        : "text-green-600"
                                    }`}
                                  >
                                    {formatPrice(balance)}
                                  </td>
                                  <td className="px-5 py-3 text-center">
                                    {isLive(contract) || inst.status === "paid" ? (
                                      <InstallmentBadge installment={inst} />
                                    ) : (
                                      <span className="text-xs text-gray-400">—</span>
                                    )}
                                  </td>
                                  <td className="px-5 py-3 text-right">
                                    {canReceivePayment && isLive(contract) && inst.status !== "paid" && (
                                      <Link
                                        href={`/payments?installmentId=${inst.id}`}
                                        className="text-primary-600 hover:text-primary-700 text-xs font-medium"
                                      >
                                        รับชำระ
                                      </Link>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
