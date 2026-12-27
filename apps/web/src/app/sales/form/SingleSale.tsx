import type { Addon, Motorcycle } from "@csyfinproj/shared";
import { formatPrice, toNum } from "@/lib/format";
import { CommissionField } from "@/components/CommissionField";
import { MoneyChannel, type MoneyHow } from "@/components/MoneyChannel";
import type { CommissionState } from "@/lib/commission";
import Select from "@/components/Select";
import type { BillingOption, ChosenAddon, Prices, SaleKind, saleFigures } from "./figures";
import { Field, INPUT } from "./pickers";
import { Box, Line, Sum } from "./Totals";

export interface Finance {
  company: string;
  reference: string;
  commission: CommissionState;
}

const BILLING: Record<BillingOption, string> = {
  pay_separately: "ลูกค้าจ่ายแยก",
  included_in_finance: "รวมในยอดจัด",
  free_gift: "แถมฟรี",
};

const isOut = (a: Addon) => a.type !== "service" && toNum(a.stockQty) <= 0;

/** Price, finance company, add-ons and what the customer pays today for one motorcycle. */
export function SingleSale({
  kind,
  bike,
  prices,
  onPrices,
  finance,
  onFinance,
  companies,
  catalog,
  addons,
  onAddons,
  notes,
  onNotes,
}: {
  kind: Exclude<SaleKind, "wholesale">;
  bike: Motorcycle | null;
  prices: Prices;
  onPrices: (prices: Prices) => void;
  finance: Finance;
  onFinance: (finance: Finance) => void;
  /** Names to choose from; another one can be typed */
  companies: string[];
  /** Null while loading */
  catalog: Addon[] | null;
  addons: ChosenAddon[];
  onAddons: (addons: ChosenAddon[]) => void;
  notes: string;
  onNotes: (notes: string) => void;
}) {
  const money = (key: keyof Prices, label: string, placeholder = "0", error?: string | null) => (
    <Field label={label} error={error}>
      <input
        type="number"
        inputMode="decimal"
        min={0}
        step="0.01"
        value={prices[key]}
        placeholder={placeholder}
        onChange={(e) => onPrices({ ...prices, [key]: e.target.value })}
        className={`${INPUT} text-right font-semibold tabular-nums`}
      />
    </Field>
  );
  const net = toNum(prices.price) - toNum(prices.discount);
  const options = (Object.keys(BILLING) as BillingOption[]).filter((o) => o !== "included_in_finance" || kind !== "cash");
  const left = (catalog ?? []).filter((a) => !addons.some((c) => c.id === a.id));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        {money("price", "ราคารถ (รวม VAT)", bike ? String(bike.sellingPrice) : "0")}
        {money("discount", "ส่วนลด", "0", toNum(prices.discount) > 0 && net <= 0 ? "ส่วนลดต้องน้อยกว่าราคา" : null)}
        {kind !== "cash" &&
          money("down", "เงินดาวน์", "ไม่มีใส่ 0", toNum(prices.down) > net && net > 0 ? "ดาวน์เกินราคาหลังหักส่วนลด" : null)}
      </div>

      {kind === "finance_company" && (
        <div className="grid grid-cols-2 gap-3">
          <Field label="บริษัทไฟแนนซ์">
            <input
              type="text"
              list="finance-companies"
              maxLength={255}
              value={finance.company}
              onChange={(e) => onFinance({ ...finance, company: e.target.value })}
              placeholder="เลือกหรือพิมพ์ชื่อ"
              className={INPUT}
            />
            <datalist id="finance-companies">
              {companies.map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </Field>
          <Field label="เลขอ้างอิงไฟแนนซ์">
            <input
              type="text"
              maxLength={100}
              value={finance.reference}
              onChange={(e) => onFinance({ ...finance, reference: e.target.value })}
              placeholder="ไม่บังคับ"
              className={INPUT}
            />
          </Field>
          <div className="col-span-2">
            <CommissionField
              state={finance.commission}
              amount={prices.commission}
              onState={(commission) => onFinance({ ...finance, commission })}
              onAmount={(commission) => onPrices({ ...prices, commission })}
            />
          </div>
        </div>
      )}

      <div>
        <p className="mb-1 text-xs font-medium text-gray-600">สินค้าและบริการเสริม</p>
        {addons.length > 0 && (
          <ul className="mb-2 divide-y divide-gray-100 rounded-lg border border-gray-200">
            {addons.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1 text-gray-900">{a.name}</span>
                <span className="font-medium tabular-nums text-gray-900">{formatPrice(a.option === "free_gift" ? 0 : a.price)}</span>
                <Select
                  aria-label={`วิธีคิดเงิน ${a.name}`}
                  value={a.option}
                  onChange={(e) =>
                    onAddons(addons.map((x) => (x.id === a.id ? { ...x, option: e.target.value as BillingOption } : x)))
                  }
                  className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs"
                >
                  {options.map((o) => (
                    <option key={o} value={o}>
                      {BILLING[o]}
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  aria-label={`เอา ${a.name} ออก`}
                  onClick={() => onAddons(addons.filter((x) => x.id !== a.id))}
                  className="px-1 text-lg leading-none text-gray-400 hover:text-red-600"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
        <Select
          aria-label="เพิ่มสินค้าหรือบริการเสริม"
          value=""
          disabled={!catalog}
          onChange={(e) => {
            const picked = left.find((a) => a.id === e.target.value);
            if (picked) onAddons([...addons, { id: picked.id, name: picked.name, price: toNum(picked.price), option: "pay_separately" }]);
          }}
          className={`${INPUT} text-gray-600`}
        >
          <option value="">{catalog ? "+ เพิ่มรายการ" : "กำลังโหลด…"}</option>
          {left.map((a) => (
            <option key={a.id} value={a.id} disabled={isOut(a)}>
              {a.name} · {formatPrice(a.price)}
              {isOut(a) ? " (หมดสต็อก)" : ""}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {money("transferFee", "รับฝากค่าโอนเล่มทะเบียน", "ไม่มีเว้นว่าง")}
        <Field label="หมายเหตุ">
          <input type="text" maxLength={1000} value={notes} onChange={(e) => onNotes(e.target.value)} placeholder="ไม่บังคับ" className={INPUT} />
        </Field>
      </div>
    </div>
  );
}

/** What is paid today and by whom, kept beside the form while it is filled in. */
export function SingleTotals({
  kind,
  figures: f,
  how,
  onHow,
}: {
  kind: Exclude<SaleKind, "wholesale">;
  figures: ReturnType<typeof saleFigures>;
  how: MoneyHow;
  onHow: (how: MoneyHow) => void;
}) {
  return (
    <div className="space-y-3">
      <Box>
        {f.discount > 0 && kind === "cash" && (
          <>
            <Line label="ราคารถ" amount={f.price} />
            <Line label="ส่วนลด" amount={f.discount} minus />
          </>
        )}
        <Line label={kind === "cash" ? (f.discount > 0 ? "ราคาหลังหักส่วนลด" : "ค่ารถ") : "เงินดาวน์"} amount={f.down} />
        {f.separately.map((a) => (
          <Line key={a.id} label={a.name} amount={a.price} />
        ))}
        {f.transferFee > 0 && <Line label="ฝากค่าโอนเล่ม" amount={f.transferFee} />}
        {f.uses.map(
          ({ deposit, amount }) =>
            amount > 0 && <Line key={deposit.id} label={`หักมัดจำ ${deposit.deposit_number}`} amount={amount} minus />
        )}
        <Sum label="เก็บจากลูกค้าวันนี้" amount={f.today} />
      </Box>
      {f.today > 0 && <MoneyChannel label="รับเงินวันนี้เป็น" value={how} onChange={onHow} />}
      {kind !== "cash" && (
        <Box tone="blue">
          <Line label={kind === "installment" ? "ยอดผ่อนกับร้าน (ก่อนดอกเบี้ย)" : "ไฟแนนซ์โอนค่ารถ"} amount={f.financeAmount} />
          {kind === "finance_company" && (
            <>
              {(f.commission > 0 || f.commissionAwaited) && (
                <Line label="ไฟแนนซ์โอนค่าคอม" amount={f.commissionAwaited ? "รอทราบยอด" : f.commission} />
              )}
              <Sum label={f.commissionAwaited ? "รายได้จากคันนี้ ยังไม่รวมค่าคอม" : "รายได้จากคันนี้"} amount={f.income} strong={false} />
            </>
          )}
        </Box>
      )}
    </div>
  );
}
