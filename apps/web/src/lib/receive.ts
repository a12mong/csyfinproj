import type { Money } from "@/components/MoneyForm";
import { API_BASE_URL, apiErrorFrom, apiFetch } from "@/lib/api";
import type { ReceiptRef } from "@/lib/sales";
import { alertInfo, toastSuccess } from "@/lib/swal";

/** One receipt for everything that was recorded together. */
export async function receiptFor(batchId: string): Promise<ReceiptRef> {
  const { data } = await apiFetch<{ data: ReceiptRef }>("/receipts", {
    method: "POST",
    body: JSON.stringify({ batch_id: batchId }),
  });
  return data;
}

/** Record money for a wholesale bill or a deposit, and write its receipt when asked. */
export async function receiveMoney(
  target: { wholesale_bill_id: string } | { deposit_id: string },
  money: Money,
  withReceipt: boolean
): Promise<void> {
  const form = new FormData();
  Object.entries(target).forEach(([key, id]) => form.append(key, id));
  form.append("amount", String(money.amount));
  form.append("payment_date", money.date);
  form.append("payment_channel", money.channel ?? "cash");
  if (money.notes) form.append("notes", money.notes);
  if (money.slip) form.append("slip_image", money.slip);
  const res = await fetch(`${API_BASE_URL}/payments`, { method: "POST", credentials: "include", body: form });
  if (!res.ok) throw await apiErrorFrom(res);
  const { data, warnings = [] } = (await res.json()) as { data: { batchId: string }; warnings?: string[] };

  let done = "บันทึกรับเงินแล้ว รออนุมัติ";
  if (withReceipt) {
    try {
      done = `ออกใบเสร็จ ${(await receiptFor(data.batchId)).receipt_number} แล้ว เงินรออนุมัติ`;
    } catch (err) {
      // The money is recorded: trying the whole form again would record it twice
      warnings.push(`บันทึกรับเงินแล้ว แต่ออกใบเสร็จไม่สำเร็จ: ${err instanceof Error ? err.message : "ลองกดออกใบเสร็จอีกครั้ง"}`);
    }
  }
  if (warnings.length > 0) alertInfo("บันทึกรับเงินแล้ว", warnings.join("\n"));
  else toastSuccess(done);
}
