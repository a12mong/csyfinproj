import { BikeText } from "@/components/Bike";
import { formatDate, formatPrice, installmentLabel, sumMoney, todayLocalISO } from "@/lib/format";
import { allocate, bikesOf, owedOn } from "./helpers";
import type { OpenInstallment, Target } from "./types";
import { Notice } from "./ui";

/** Balance of the chosen contract, with the usual amounts one press away. */
export function ContractBalance({
  target,
  onAmount,
}: {
  target: Extract<Target, { kind: "contract" }>;
  onAmount: (amount: number) => void;
}) {
  const { contract, installments } = target;
  const today = todayLocalISO();
  const due = installments.filter((i) => i.dueDate.slice(0, 10) <= today);
  const total = sumMoney(installments, owedOn);
  const dueTotal = sumMoney(due, owedOn);
  const oldest = installments.find((i) => owedOn(i) > 0);

  const presets = [
    oldest && { label: `งวดที่ ${oldest.installmentNumber}`, amount: owedOn(oldest) },
    due.length > 1 && { label: `ที่ถึงกำหนดแล้ว ${due.length} งวด`, amount: dueTotal },
    installments.length > 1 && { label: `ปิดยอดทั้งสัญญา ${installments.length} งวด`, amount: total },
  ].filter((p) => !!p);

  return (
    <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 text-sm text-gray-800">
      <div>
        <p className="font-semibold">
          {contract.customer?.name} · <span className="font-mono">{contract.contractNumber}</span>
        </p>
        {contract.customer?.phone && <p className="text-xs text-gray-600">โทร {contract.customer.phone}</p>}
        {bikesOf(contract).map((bike) => (
          <BikeText key={bike.chassisNumber} bike={bike} />
        ))}
      </div>
      {installments.length === 0 ? (
        <Notice tone="success">ทุกงวดมีรายการรับชำระครบแล้ว (รวมที่รออนุมัติ)</Notice>
      ) : (
        <>
          <p>
            ถึงกำหนดแล้วค้าง <strong className={dueTotal > 0 ? "text-red-700" : ""}>{formatPrice(dueTotal)}</strong> ·
            ค้างทั้งสัญญา <strong>{formatPrice(total)}</strong>
          </p>
          <div className="flex flex-wrap gap-1.5">
            {presets.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => onAmount(p.amount)}
                className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:border-gray-400"
              >
                {p.label} {formatPrice(p.amount)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

const MAX_ROWS = 6;

/** Which installments the amount goes to, exactly as the API will split it. */
export function AllocationPreview({ installments, amount }: { installments: OpenInstallment[]; amount: number }) {
  const rows = allocate(installments, amount);
  return (
    <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900 space-y-1">
      <p className="font-medium">ระบบตัดยอดงวดที่ค้างเก่าสุดก่อนเสมอ</p>
      {rows.slice(0, MAX_ROWS).map(({ installment, owed, applied }) => (
        <p key={installment.id}>
          งวดที่ {installment.installmentNumber} (ครบกำหนด {formatDate(installment.dueDate)} ·{" "}
          {installmentLabel(installment)}) ตัด <strong>{formatPrice(applied)}</strong>
          {applied < owed ? ` เหลือค้าง ${formatPrice(owed - applied)}` : " ครบงวด"}
        </p>
      ))}
      {rows.length > MAX_ROWS && (
        <p>
          และอีก {rows.length - MAX_ROWS} งวด ถึงงวดที่ {rows[rows.length - 1]!.installment.installmentNumber}
        </p>
      )}
    </div>
  );
}
