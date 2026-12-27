import { Segments } from "@/components/Tabs";
import { COMMISSION_STATES, vatOf, type CommissionState } from "@/lib/commission";
import { formatPrice, toNum } from "@/lib/format";

/** What is known of a finance company's commission before it comes in. */
export function CommissionField({
  state,
  amount,
  onState,
  onAmount,
}: {
  state: CommissionState;
  amount: string;
  onState: (state: CommissionState) => void;
  onAmount: (amount: string) => void;
}) {
  const { beforeVat, vat } = vatOf([toNum(amount)]);
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-gray-600">ค่าคอมจากไฟแนนซ์</p>
      <Segments
        label="ค่าคอมจากไฟแนนซ์"
        options={(Object.keys(COMMISSION_STATES) as CommissionState[]).map((value) => ({ value, ...COMMISSION_STATES[value] }))}
        value={state}
        onChange={onState}
      />
      {state === "awaited" && (
        <p className="text-xs text-gray-500">รถคันนี้จะอยู่ในรายการรอค่าคอม ใส่ยอดได้เมื่อไฟแนนซ์แจ้งหรือเมื่อเงินเข้า</p>
      )}
      {state === "known" && (
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-gray-600">ค่าคอม (รวม VAT ก่อนหักภาษี ณ ที่จ่าย)</span>
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={amount}
            placeholder="0"
            onChange={(e) => onAmount(e.target.value)}
            className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-right text-sm font-semibold tabular-nums placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {toNum(amount) > 0 && (
            <span className="mt-1 block text-right text-xs tabular-nums text-gray-500">
              ก่อน VAT {formatPrice(beforeVat)} · VAT {formatPrice(vat)}
            </span>
          )}
        </label>
      )}
    </div>
  );
}
