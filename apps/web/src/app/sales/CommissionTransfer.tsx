import { useEffect, useState } from "react";
import { BikeText } from "@/components/Bike";
import DateInput from "@/components/DateInput";
import FormModal from "@/components/FormModal";
import { SlipInput } from "@/components/MoneyChannel";
import { ReceiptLink } from "@/components/ReceiptAction";
import { postWithSlip } from "@/lib/api";
import { transferFigures, type WaitingCompany } from "@/lib/commission";
import { formatPrice, round2, todayLocalISO, toNum } from "@/lib/format";
import { receiptFor } from "@/lib/receive";
import type { ReceiptRef } from "@/lib/sales";
import { alertInfo } from "@/lib/swal";
import { Field, INPUT } from "./form/pickers";
import { Box, Line, Sum } from "./form/Totals";

const PRIMARY =
  "rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50";
const SECONDARY =
  "rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50";
const MONEY = `${INPUT} text-right font-semibold tabular-nums`;

interface Saved {
  batchId: string;
  count: number;
  received: number;
}

/** One transfer of a finance company, divided over the motorcycles whose commission is in it. */
export function CommissionTransfer({ group, onClose, onSaved }: { group: WaitingCompany; onClose: () => void; onSaved: () => void }) {
  const [received, setReceived] = useState("");
  const [withheld, setWithheld] = useState("");
  const [includesVat, setIncludesVat] = useState(true);
  const [amounts, setAmounts] = useState<Record<string, string>>({});
  const [date, setDate] = useState(todayLocalISO());
  const [slip, setSlip] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);
  // What was refused no longer holds once a figure changes
  useEffect(() => setError(null), [received, withheld, includesVat, amounts, date]);

  const f = transferFigures({ received, withheld, amounts, includesVat });
  const tax = toNum(withheld);
  const isChecked = toNum(received) > 0 && f.sales.length > 0;
  /** Less came in than the commissions: that is what a company keeps back as tax */
  const mayBeTax = isChecked && f.gap < 0 && tax === 0 && -f.gap < toNum(received);

  function problem(): string | null {
    if (toNum(received) <= 0) return "กรุณาใส่ยอดที่เข้าบัญชี";
    if (f.sales.length === 0) return "กรุณาใส่ค่าคอมของรถที่อยู่ในเงินก้อนนี้";
    if (tax < 0 || Object.values(amounts).some((v) => toNum(v) < 0)) return "จำนวนเงินต้องไม่ติดลบ";
    if (tax >= toNum(received)) return "ภาษีหัก ณ ที่จ่ายต้องน้อยกว่ายอดที่เข้าบัญชี";
    if (f.gap > 0) return `ยังแบ่งไม่ครบ เหลืออีก ${formatPrice(f.gap)}`;
    if (f.gap < 0) return `แบ่งเกินยอดที่เข้าบัญชี ${formatPrice(-f.gap)}`;
    return date ? null : "กรุณาเลือกวันที่เงินเข้า";
  }

  async function save() {
    if (saving) return;
    const refused = problem();
    setError(refused);
    if (refused) return;
    setSaving(true);
    try {
      const { data, warnings } = await postWithSlip<{ data: { batch_id: string }; warnings?: string[] }>(
        "/sales/commission-transfers",
        { received_on: date, received_total: toNum(received), withheld_tax: tax, sales: f.sales },
        slip
      );
      setSaved({ batchId: data.batch_id, count: f.sales.length, received: toNum(received) });
      onSaved();
      if (warnings?.length) alertInfo("บันทึกแล้ว", warnings.join("\n"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  if (saved) {
    return (
      <FormModal open onClose={onClose} title="บันทึกแล้ว" fullOnPhone>
        <SavedTransfer company={group.company.name} saved={saved} onClose={onClose} />
      </FormModal>
    );
  }
  return (
    <FormModal
      open
      onClose={onClose}
      title={`ค่าคอมจาก ${group.company.name}`}
      maxWidth="max-w-2xl"
      fullOnPhone
      footer={
        <div className="space-y-2">
          {error && (
            <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          <button type="button" onClick={save} disabled={saving} className={`${PRIMARY} w-full`}>
            {saving ? "กำลังบันทึก…" : `บันทึก${f.sales.length > 0 ? ` ${f.sales.length} คัน` : ""}`}
          </button>
        </div>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="ยอดที่เข้าบัญชี">
            <input type="number" inputMode="decimal" min={0} step="0.01" value={received} placeholder="0" onChange={(e) => setReceived(e.target.value)} className={MONEY} />
          </Field>
          <Field label="วันที่เงินเข้าบัญชี">
            <DateInput required max={todayLocalISO()} value={date} onChange={setDate} className={INPUT} />
          </Field>
        </div>

        <div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p className="text-xs font-medium text-gray-600">ใส่ค่าคอมเฉพาะคันที่อยู่ในเงินก้อนนี้</p>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                checked={includesVat}
                onChange={(e) => setIncludesVat(e.target.checked)}
                className="h-4 w-4 rounded border-gray-300 accent-primary-600"
              />
              ยอดที่พิมพ์รวม VAT แล้ว
            </label>
          </div>
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
            {group.sales.map((sale) => {
              const typed = amounts[sale.id] ?? "";
              const type = (value: string) => setAmounts((all) => ({ ...all, [sale.id]: value }));
              return (
                <li key={sale.id} className={`flex items-center gap-3 px-3 py-2.5 ${toNum(typed) > 0 ? "bg-primary-50" : ""}`}>
                  <div className="min-w-0 flex-1">
                    <BikeText bike={sale.motorcycle} />
                    <p className="mt-0.5 text-xs text-gray-500">{sale.customer.name}</p>
                    {/* What was stated includes VAT */}
                    {sale.commission !== null && includesVat && typed === "" && (
                      <button type="button" onClick={() => type(String(sale.commission))} className="text-xs font-semibold text-primary-600 hover:underline">
                        ใช้ยอดที่แจ้งไว้ {formatPrice(sale.commission)}
                      </button>
                    )}
                  </div>
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step="0.01"
                    aria-label={`ค่าคอม ${sale.motorcycle.chassisNumber}`}
                    value={typed}
                    placeholder="0"
                    onChange={(e) => type(e.target.value)}
                    className={`${MONEY} !w-28 shrink-0`}
                  />
                </li>
              );
            })}
          </ul>
        </div>

        <Field label="ภาษีหัก ณ ที่จ่าย รวมทุกคัน (ถ้ามี)">
          <input type="number" inputMode="decimal" min={0} step="0.01" value={withheld} placeholder="0" onChange={(e) => setWithheld(e.target.value)} className={MONEY} />
        </Field>
        {mayBeTax && (
          <button
            type="button"
            onClick={() => setWithheld(String(-f.gap))}
            className="block w-full rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-left text-sm text-amber-800"
          >
            เข้าบัญชีน้อยกว่าค่าคอมรวม {formatPrice(-f.gap)} <span className="font-semibold underline">ใส่เป็นภาษีหัก ณ ที่จ่าย</span>
          </button>
        )}
        <SlipInput file={slip} onChange={setSlip} label="แนบหลักฐานการโอน (ถ้ามี)" />

        <Box>
          <Line label={`ค่าคอม ${f.sales.length} คัน ก่อน VAT`} amount={f.beforeVat} />
          <Line label="VAT" amount={f.vat} />
          <Line label="ค่าคอมรวม VAT" amount={f.total} />
          {tax > 0 && <Line label="หักภาษี ณ ที่จ่าย" amount={tax} minus />}
          <Sum label="ต้องเข้าบัญชี" amount={round2(f.total - tax)} />
          {isChecked && (
            <p className={`mt-1 text-right text-xs font-semibold ${f.gap === 0 ? "text-green-700" : "text-amber-700"}`}>
              {f.gap === 0
                ? "ตรงกับยอดที่เข้าบัญชี"
                : f.gap > 0
                  ? `เข้าบัญชีมากกว่านี้ ${formatPrice(f.gap)}`
                  : `เข้าบัญชีน้อยกว่านี้ ${formatPrice(-f.gap)}`}
            </p>
          )}
        </Box>
      </div>
    </FormModal>
  );
}

/** The money is recorded. A receipt for the finance company is written only when it wants one. */
function SavedTransfer({ company, saved, onClose }: { company: string; saved: Saved; onClose: () => void }) {
  const [receipt, setReceipt] = useState<ReceiptRef | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function issue() {
    if (issuing) return;
    setIssuing(true);
    setError(null);
    try {
      setReceipt(await receiptFor(saved.batchId));
    } catch (err) {
      setError(err instanceof Error ? err.message : "ออกใบเสร็จไม่สำเร็จ");
    } finally {
      setIssuing(false);
    }
  }

  return (
    <div className="space-y-4 text-center">
      <div>
        <p className="text-lg font-bold text-gray-900">
          ค่าคอม {saved.count} คัน เข้าบัญชี {formatPrice(saved.received)}
        </p>
        <p className="mt-1 text-sm text-gray-600">{company} · รออนุมัติที่หน้ารับชำระ</p>
        {error && (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {error}
          </p>
        )}
      </div>
      <div className="space-y-2">
        {receipt ? (
          <ReceiptLink receipt={receipt} className={`${PRIMARY} block w-full text-center`} />
        ) : (
          <button type="button" onClick={issue} disabled={issuing} className={`${SECONDARY} w-full`}>
            {issuing ? "กำลังออก…" : "ออกใบเสร็จให้ไฟแนนซ์ใบเดียว"}
          </button>
        )}
        <button type="button" onClick={onClose} className={`${SECONDARY} w-full`}>
          ปิด
        </button>
      </div>
    </div>
  );
}
