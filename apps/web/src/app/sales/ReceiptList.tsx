import { useState } from "react";
import { Pills } from "@/components/Tabs";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { formatDate, formatPrice } from "@/lib/format";
import { printUrl, type Receipt } from "@/lib/sales";
import { alertError, promptReason, toastSuccess } from "@/lib/swal";
import { cell, type Column, PAGE_SIZE, ROW, SearchInput, Table, usePagedList, useSearchText } from "./list";
import { Badge, Button, Notice, Pager } from "@/components/ui";

const COLUMNS: Column[] = [
  { label: "เลขที่ใบเสร็จ" },
  { label: "ผู้จ่ายเงิน" },
  { label: "รายการ", wide: true },
  { label: "ยอดรับ", right: true },
  { label: "สถานะ" },
];

/** Every receipt, to print again or to void. */
export function ReceiptList({ version, onChanged }: { version: number; onChanged: () => void }) {
  const { hasAction } = useAuth();
  const [state, setState] = useState("all");
  const { typed, setTyped, q } = useSearchText();
  const query = new URLSearchParams({ state, ...(q && { q }) }).toString();
  const { result, error, page, setPage } = usePagedList<{ data: Receipt[]; total: number }>("/receipts", query, version);

  async function voidReceipt(receipt: Receipt) {
    const reason = await promptReason({
      title: `ยกเลิกใบเสร็จ ${receipt.receipt_number}?`,
      text: "เงินที่บันทึกไว้ยังอยู่ และออกใบเสร็จใบใหม่ได้",
      confirmText: "ยกเลิกใบเสร็จ",
      placeholder: "เหตุผล เช่น ชื่อลูกค้าผิด",
    });
    if (reason === null) return;
    try {
      await apiFetch(`/receipts/${receipt.id}/void`, { method: "POST", body: JSON.stringify({ reason }) });
      toastSuccess("ยกเลิกใบเสร็จแล้ว");
    } catch (err) {
      alertError(err instanceof Error ? err.message : "ยกเลิกใบเสร็จไม่สำเร็จ");
    }
    onChanged();
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Pills
          tabs={[
            { value: "all", label: "ทั้งหมด" },
            { value: "valid", label: "ใช้ได้" },
            { value: "void", label: "ยกเลิกแล้ว" },
          ]}
          value={state}
          onChange={setState}
        />
        <SearchInput label="ค้นหาใบเสร็จ" placeholder="ค้นหาเลขที่ ชื่อ หรือเบอร์โทร…" value={typed} onChange={setTyped} />
      </div>
      {error ? (
        <Notice tone="error" className="mb-4">{error}</Notice>
      ) : (
        <Table
          columns={COLUMNS}
          empty="ไม่มีใบเสร็จตามเงื่อนไข"
          rows={
            result &&
            result.data.map((r) => (
              <tr key={r.id} className={ROW}>
                <td className={cell()}>
                  <a
                    href={printUrl.receipt(r.id)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="whitespace-nowrap font-semibold text-primary-600 hover:underline"
                  >
                    {r.receipt_number}
                  </a>
                  <p className="text-xs text-gray-500">{formatDate(r.received_on)}</p>
                </td>
                <td className={`${cell()} text-gray-900`}>
                  {r.customer.name}
                  <p className="text-xs text-gray-500">ออกโดย {r.issued_by.name}</p>
                </td>
                <td className={`${cell({ wide: true })} text-xs text-gray-600`}>
                  {r.lines.map((l, i) => (
                    <div key={i} className="min-w-[14rem] whitespace-normal">
                      <p className="text-gray-900">{l.text}</p>
                      {l.details.map((detail) => (
                        <p key={detail}>{detail}</p>
                      ))}
                    </div>
                  ))}
                </td>
                <td className={`${cell({ right: true })} font-semibold tabular-nums ${r.voided_at ? "text-gray-400 line-through" : "text-gray-900"}`}>
                  {formatPrice(r.total_amount)}
                </td>
                <td className={cell()}>
                  {r.voided_at ? (
                    <>
                      <Badge tone="gray">ยกเลิกแล้ว</Badge>
                      {r.void_reason && <p className="mt-1 max-w-[14rem] text-xs text-gray-500">{r.void_reason}</p>}
                    </>
                  ) : (
                    <>
                      <Badge tone={r.approved ? "green" : "amber"}>{r.approved ? "อนุมัติแล้ว" : "รออนุมัติเงิน"}</Badge>
                      {hasAction("payments", "approve_payment") && (
                        <Button onClick={() => voidReceipt(r)} variant="dangerLink" size="sm" className="mt-1 block">
                          ยกเลิก
                        </Button>
                      )}
                    </>
                  )}
                </td>
              </tr>
            ))
          }
        />
      )}
      {result && <Pager pageSize={PAGE_SIZE} page={page} total={result.total} onChange={setPage} />}
    </>
  );
}
