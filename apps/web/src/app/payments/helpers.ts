import { useCallback, useRef } from "react";
import type { PaginatedResponse } from "@csyfinproj/shared";
import { ApiError, apiFetch } from "@/lib/api";
import { outstanding, round2, toNum } from "@/lib/format";
import type { Bike, BillPayment, ContractRow, OpenInstallment } from "./types";

/** Contracts that still take money */
export const isLive = (status: string) => status === "active" || status === "defaulted";

export function bikeLabel(bike: Bike): string {
  return `${bike.brand} ${bike.model}${bike.color ? ` (${bike.color})` : ""} · ตัวถัง ${bike.chassisNumber}`;
}

export function bikesOf(contract: ContractRow | null | undefined): string[] {
  return (contract?.contractSales ?? []).flatMap((cs) => (cs.sale?.motorcycle ? [bikeLabel(cs.sale.motorcycle)] : []));
}

/** Text for a failed lookup. "Not found" and "not allowed" must not look the same. */
export function lookupError(err: unknown, what: string): string {
  if (err instanceof ApiError && err.status === 403) return `ไม่มีสิทธิ์ค้นหา${what}`;
  return err instanceof Error ? err.message : `ค้นหา${what}ไม่สำเร็จ`;
}

/** Text for a list that a form could not load. Names the missing right, so an admin knows what to add. */
export function loadError(err: unknown, what: string, right: string): string {
  if (err instanceof ApiError && err.status === 403) {
    return `ไม่มีสิทธิ์ดู${what} ให้ผู้ดูแลระบบเพิ่มสิทธิ์ "${right}" ให้บทบาทนี้`;
  }
  return err instanceof Error ? err.message : `โหลด${what}ไม่สำเร็จ`;
}

/**
 * Guards against late answers: `const isCurrent = begin()` before a request,
 * then drop the answer when `isCurrent()` is false because a newer one started.
 */
export function useLatest() {
  const counter = useRef(0);
  return useCallback(() => {
    const mine = ++counter.current;
    return () => mine === counter.current;
  }, []);
}

/** Every open installment of a contract, oldest due date first. */
export async function fetchOpenInstallments(contractId: string): Promise<OpenInstallment[]> {
  const all: OpenInstallment[] = [];
  for (let page = 1; ; page++) {
    const res = await apiFetch<PaginatedResponse<OpenInstallment>>(
      `/installments?contract_id=${contractId}&open=true&limit=100&page=${page}`
    );
    all.push(...res.data);
    if (res.data.length === 0 || all.length >= res.total) return all;
  }
}

export const owedOn = (inst: OpenInstallment) => Math.max(0, outstanding(inst.amountDue, inst.amountPaid));

export interface Allocation {
  installment: OpenInstallment;
  owed: number;
  applied: number;
}

/** How the API will spread an amount: oldest installment first, each up to what it owes. */
export function allocate(installments: OpenInstallment[], amount: number): Allocation[] {
  let left = round2(amount);
  const result: Allocation[] = [];
  for (const installment of installments) {
    if (left <= 0) break;
    const owed = owedOn(installment);
    const applied = Math.min(left, owed);
    if (applied <= 0) continue;
    left = round2(left - applied);
    result.push({ installment, owed, applied });
  }
  return result;
}

export { paymentNoteParts as splitNotes } from "@/lib/paymentNotes";

/** What the money of a row in the list is for. */
export function itemLabel(p: BillPayment): string {
  const number = p.installment?.installmentNumber;
  switch (p.purpose) {
    case "installment":
      return number ? `งวดที่ ${number}` : "ค่างวด";
    case "late_fee":
      return number ? `ค่าปรับงวดที่ ${number}` : "ค่าปรับ";
    case "down_payment":
      return "เงินดาวน์";
    case "motorcycle":
      return "ค่ารถ (เงินสด)";
    case "finance_payout":
      return "ยอดจัดไฟแนนซ์";
    case "commission":
      return "ค่าคอม";
    case "addon":
      return p.addon?.name ?? "สินค้า/บริการเสริม";
    case "wholesale":
      return "ค่ารถตามบิลขายส่ง";
    case "booking_deposit":
      return "มัดจำจองรถ";
    case "transfer_fee":
      return "ฝากค่าโอนเล่ม";
  }
}

/** Listed when the sale was made: the finance company has yet to send it. */
export const isExpected = (p: BillPayment) =>
  (p.purpose === "finance_payout" || p.purpose === "commission") && !p.batchId && !p.verified && !p.rejectedAt;

/** Approving this kind of money also makes a tax invoice. A wholesale bill has one of its own, made on the bill. */
export const makesInvoice = (p: BillPayment) =>
  !["late_fee", "wholesale", "booking_deposit", "transfer_fee"].includes(p.purpose);

export const isWithoutAmount = (p: BillPayment) => toNum(p.amount) === 0;
