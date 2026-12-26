"use client";

import { useEffect, useRef, useState, useCallback, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import LateFeeFields, {
  lateFeeSummary,
  fromLateFeeForm,
  lateFeeError,
  toLateFeeForm,
  type LateFeeForm,
} from "@/components/LateFeeFields";
import Select from "@/components/Select";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { toastSuccess, alertError, confirm } from "@/lib/swal";
import { usePreview } from "@/lib/usePreview";
import { useSummaryShown } from "@/lib/useSummaryShown";
import { formatPrice, formatDate, TH, round2, sumMoney, interestRateLabel, todayLocalISO, toNum } from "@/lib/format";
import type {
  Customer,
  Motorcycle,
  Sale,
  ContractListItem,
  InterestMethod,
  PaginatedResponse,
  SavedLateFeeTerms,
  Schedule,
} from "@csyfinproj/shared";
import { loadError } from "../payments/helpers";

// ─── Customer type badge ──────────────────────────────────────────────────────

const CUSTOMER_TYPE_BADGE: Record<string, { label: string; className: string }> = {
  personal: { label: TH.customerType.personal, className: "bg-blue-50 text-blue-700" },
  individual: { label: TH.customerType.individual, className: "bg-green-50 text-green-700" },
  finance: { label: TH.customerType.finance, className: "bg-amber-50 text-amber-700" },
};

function CustomerTypeBadge({ type }: { type: string }) {
  const style = CUSTOMER_TYPE_BADGE[type] ?? { label: type, className: "bg-gray-100 text-gray-600" };
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${style.className}`}>
      {style.label}
    </span>
  );
}

// ─── Status config ────────────────────────────────────────────────────────────

const CONTRACT_STATUS_STYLES: Record<string, string> = {
  active: "bg-blue-50 text-blue-700",
  completed: "bg-green-50 text-green-700",
  defaulted: "bg-red-50 text-red-700",
  cancelled: "bg-gray-100 text-gray-500",
};

const STATUS_OPTIONS = [
  { value: "", label: "ทุกสถานะ" },
  { value: "active", label: TH.contractStatus.active },
  { value: "completed", label: TH.contractStatus.completed },
  { value: "defaulted", label: TH.contractStatus.defaulted },
  { value: "cancelled", label: TH.contractStatus.cancelled },
];

const PAGE_SIZE = 20;

// ─── Schedule terms ───────────────────────────────────────────────────────────

const METHODS: Array<{
  value: InterestMethod;
  label: string;
  hint: string;
  rateUnit: string;
  ratePlaceholder: string;
  maxRate: number;
  rounding: string;
}> = [
  {
    value: "flat_monthly",
    label: "ดอกเบี้ยคงที่ (ตามกระดาษของร้าน)",
    hint: "คิดดอกเบี้ยจากยอดจัดเต็มทุกเดือน ค่างวดเท่ากันทุกงวด",
    rateUnit: "% ต่อเดือน",
    ratePlaceholder: "เช่น 1.25",
    maxRate: 5,
    rounding: "10",
  },
  {
    value: "declining_balance",
    label: "ลดต้นลดดอก",
    hint: "คิดดอกเบี้ยจากเงินต้นที่เหลือในแต่ละเดือน",
    rateUnit: "% ต่อปี",
    ratePlaceholder: "เช่น 15",
    maxRate: 100,
    rounding: "0",
  },
];

const methodOf = (value: InterestMethod) => METHODS.find((m) => m.value === value)!;

const ROUNDING_OPTIONS = [
  { value: "0", label: "ไม่ปัด (มีสตางค์)" },
  { value: "1", label: "ปัดขึ้นเป็นบาทเต็ม" },
  { value: "5", label: "ปัดขึ้นทีละ 5 บาท" },
  { value: "10", label: "ปัดขึ้นทีละ 10 บาท" },
];

const isInstallmentCount = (s: string) => /^\d+$/.test(s.trim()) && Number(s) >= 1 && Number(s) <= 120;

const MIN_START_DATE = "2000-01-01";
const MAX_DAYS_AHEAD = 366;

/** A year typed in the Buddhist era (2569) as the Gregorian one. */
const gregorianDate = (iso: string) =>
  iso.replace(/^\d+/, (year) => (Number(year) >= 2400 ? String(Number(year) - 543) : year));

/** The preview the summary and the confirm button rely on. */
interface SchedulePreview {
  data: Schedule | null;
  error: string | null;
  loading: boolean;
}

/** Preview path for the current terms, or null while they are incomplete. */
function previewPath(form: TermsForm): string | null {
  const principal = parseFloat(form.total_principal);
  const rate = parseFloat(form.interest_rate);
  const n = Number(form.num_installments);
  if (!(principal > 0) || !(rate >= 0) || !isInstallmentCount(form.num_installments)) return null;
  if (rate > methodOf(form.interest_method).maxRate) return null;
  const params = new URLSearchParams({
    total_principal: String(principal),
    interest_method: form.interest_method,
    interest_rate: String(rate),
    installment_rounding: form.installment_rounding,
    num_installments: String(n),
    // The amounts don't depend on the date, so any date will do until one is picked
    start_date: form.start_date || todayLocalISO(),
  });
  return `/contracts/schedule-preview?${params}`;
}

// ─── Step indicator ───────────────────────────────────────────────────────────

const LATE_FEE_UNSET_TEXT = "ยังไม่กำหนด (ร้านยังไม่ได้ตั้งค่าปรับเริ่มต้น)";

const STEPS = ["ลูกค้า", "เลือกรายการขาย", "เงื่อนไข", "ตรวจสอบ"];

function StepIndicator({ current }: { current: number }) {
  return (
    <ol className="flex items-center gap-0 mb-6 overflow-x-auto pb-1">
      {STEPS.map((label, idx) => {
        const step = idx + 1;
        const done = step < current;
        const active = step === current;
        return (
          <li key={label} className="flex items-center shrink-0">
            <div className="flex items-center gap-1.5">
              <div
                className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-semibold ${
                  done
                    ? "bg-primary-600 text-white"
                    : active
                    ? "bg-primary-600 text-white ring-2 ring-primary-200"
                    : "bg-gray-100 text-gray-400"
                }`}
              >
                {done ? "✓" : step}
              </div>
              <span
                className={`text-xs font-medium ${
                  active ? "text-primary-700" : done ? "text-gray-600" : "text-gray-400"
                }`}
              >
                {label}
              </span>
            </div>
            {idx < STEPS.length - 1 && (
              <div className="w-6 h-px bg-gray-200 mx-1.5" />
            )}
          </li>
        );
      })}
    </ol>
  );
}

// ─── Step 1 — Customer ────────────────────────────────────────────────────────

function StepCustomer({
  selected,
  onSelect,
}: {
  selected: Customer | null;
  onSelect: (c: Customer) => void;
}) {
  const [search, setSearch] = useState("");
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchCustomers = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ limit: "10" });
      if (q) params.set("search", q);
      const res = await apiFetch<PaginatedResponse<Customer>>(`/customers?${params}`);
      setCustomers(res.data);
      setError(null);
    } catch (err) {
      setCustomers([]);
      setError(loadError(err, "ข้อมูลลูกค้า", "ดูลูกค้า"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCustomers(search);
  }, [search, fetchCustomers]);

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 mb-3">เลือกลูกค้า</h3>
      <input
        type="text"
        placeholder="ค้นหาด้วยชื่อ เบอร์โทร หรือเลขบัตรประชาชน…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm placeholder-gray-400 mb-3 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
      />
      <div className="space-y-1.5 max-h-64 overflow-y-auto">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-12 bg-gray-100 rounded-lg animate-pulse" />
          ))
        ) : error ? (
          <p role="alert" className="text-sm text-red-600 py-4 text-center">{error}</p>
        ) : customers.length === 0 ? (
          <p className="text-sm text-gray-400 py-4 text-center">ไม่พบลูกค้า</p>
        ) : (
          customers.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelect(c)}
              className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors ${
                selected?.id === c.id
                  ? "border-primary-500 bg-primary-50"
                  : "border-gray-200 hover:border-primary-300 hover:bg-gray-50"
              }`}
            >
              <div className="flex items-center justify-between">
                <p className="text-sm font-medium text-gray-900">{c.name}</p>
                {c.type && <CustomerTypeBadge type={c.type} />}
              </div>
              <p className="text-xs text-gray-500 mt-0.5">
                {c.phone} · {c.idCardNumber}
              </p>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

// ─── Step 2 — Link Sales ──────────────────────────────────────────────────────

type SaleOption = Sale & { motorcycle?: Motorcycle };

function StepSales({
  customerId,
  selectedIds,
  onToggleSale,
}: {
  customerId: string;
  selectedIds: string[];
  onToggleSale: (sale: Sale) => void;
}) {
  const [sales, setSales] = useState<SaleOption[]>([]);
  const [contractedCount, setContractedCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    setError(null);
    Promise.all([
      apiFetch<PaginatedResponse<SaleOption>>(
        `/sales?customer_id=${customerId}&payment_method=installment&status=active&limit=50`
      ),
      apiFetch<PaginatedResponse<{ contractSales: Array<{ sale: { id: string } }> }>>(
        `/contracts?customer_id=${customerId}&status=active,completed,defaulted&limit=100`
      ),
    ])
      .then(([saleRes, contractRes]) => {
        if (stale) return;
        const contracted = new Set(contractRes.data.flatMap((c) => c.contractSales.map((cs) => cs.sale.id)));
        const free = saleRes.data.filter((s) => !contracted.has(s.id));
        setSales(free);
        setContractedCount(saleRes.data.length - free.length);
      })
      .catch((err) => {
        if (stale) return;
        setSales([]);
        setError(err instanceof Error ? err.message : "โหลดรายการขายไม่สำเร็จ");
      })
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [customerId]);

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 mb-0.5">เลือกรายการขายที่จะเชื่อมโยง</h3>
      <p className="text-xs text-gray-500 mb-3">
        ไม่บังคับ เลือกรายการขายแบบผ่อนที่ต้องการเชื่อมโยง ระบบจะแนะนำเงินต้นจากรายการที่เลือกให้อัตโนมัติ
      </p>
      {loading ? (
        Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-12 bg-gray-100 rounded-lg animate-pulse mb-2" />
        ))
      ) : error ? (
        <p className="text-sm text-red-600 py-4 text-center">{error}</p>
      ) : sales.length === 0 ? (
        <p className="text-sm text-gray-400 py-4 text-center">
          {contractedCount > 0
            ? "รายการขายแบบผ่อนของลูกค้ารายนี้มีสัญญาครบแล้ว"
            : "ไม่พบรายการขายแบบผ่อนที่กำลังผ่อนของลูกค้ารายนี้"}
        </p>
      ) : (
        <div className="space-y-1.5 max-h-52 overflow-y-auto">
          {sales.map((sale) => {
            const isSelected = selectedIds.includes(sale.id);
            return (
              <button
                key={sale.id}
                type="button"
                onClick={() => onToggleSale(sale)}
                className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors ${
                  isSelected
                    ? "border-primary-500 bg-primary-50"
                    : "border-gray-200 hover:border-gray-300"
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        isSelected ? "bg-primary-600 border-primary-600" : "border-gray-300"
                      }`}
                    >
                      {isSelected && (
                        <span className="text-white text-xs font-bold leading-none">✓</span>
                      )}
                    </div>
                    <div>
                      <p className="text-sm font-medium text-gray-900">
                        {sale.motorcycle
                          ? `${sale.motorcycle.brand} ${sale.motorcycle.model} ${sale.motorcycle.color}`
                          : formatDate(sale.saleDate)}
                      </p>
                      {sale.motorcycle && (
                        <p className="text-xs text-gray-600">ตัวถัง {sale.motorcycle.chassisNumber}</p>
                      )}
                      <p className="text-xs text-gray-500">
                        ขายเมื่อ {formatDate(sale.saleDate)} ·{" "}
                        ยอดจัด: {formatPrice(sale.financeAmount)} · ราคารวม: {formatPrice(sale.totalPrice)}
                      </p>
                    </div>
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}
      {!loading && sales.length > 0 && contractedCount > 0 && (
        <p className="mt-2 text-xs text-gray-500">ไม่แสดงรายการขายที่มีสัญญาแล้ว {contractedCount} รายการ</p>
      )}
      {selectedIds.length > 0 && (
        <p className="mt-2 text-xs text-primary-600 font-medium">
          เลือกแล้ว {selectedIds.length} รายการ
        </p>
      )}
    </div>
  );
}

// ─── Step 3 — Contract Terms ──────────────────────────────────────────────────

interface TermsForm {
  total_principal: string;
  interest_method: InterestMethod;
  installment_rounding: string;
  interest_rate: string;
  num_installments: string;
  start_date: string;
  notes: string;
}

function StepTerms({
  form,
  onChange,
  errors,
  suggestedPrincipal,
  preview,
  lateFee,
  lateFeeUnset,
  defaultLateFeeText,
  onLateFeeChange,
}: {
  preview: SchedulePreview;
  /** null when this user can't change the late fee, or the default isn't loaded */
  lateFee: LateFeeForm | null;
  /** The shop has no default and nobody chose for this contract yet */
  lateFeeUnset: boolean;
  defaultLateFeeText: string;
  onLateFeeChange: (f: LateFeeForm) => void;
  form: TermsForm;
  onChange: (f: TermsForm) => void;
  errors: Partial<Record<keyof TermsForm, string>>;
  suggestedPrincipal: number;
}) {
  const set = (field: keyof TermsForm, value: string) =>
    onChange({ ...form, [field]: value });

  const method = methodOf(form.interest_method);
  const { data: schedule, error: previewError, loading } = preview;
  const last = schedule?.rows[schedule.rows.length - 1];

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold text-gray-900">เงื่อนไขสัญญา</h3>

      {suggestedPrincipal > 0 && (
        <div className="flex items-center justify-between rounded-lg bg-blue-50 border border-blue-200 px-3 py-2.5">
          <p className="text-sm text-blue-700">
            เงินต้นแนะนำจากรายการขายที่เลือก:{" "}
            <strong>{formatPrice(suggestedPrincipal)}</strong>
          </p>
          <button
            type="button"
            onClick={() => set("total_principal", String(suggestedPrincipal))}
            className="text-xs text-blue-600 font-medium hover:text-blue-800 ml-3 shrink-0"
          >
            ใช้ค่านี้
          </button>
        </div>
      )}

      <fieldset>
        <legend className="block text-sm font-medium text-gray-700 mb-1">วิธีคิดค่างวด</legend>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {METHODS.map((m) => (
            <label
              key={m.value}
              className={`flex gap-2.5 rounded-lg border px-3 py-2.5 cursor-pointer transition-colors ${
                form.interest_method === m.value
                  ? "border-primary-500 bg-primary-50"
                  : "border-gray-200 hover:border-gray-300"
              }`}
            >
              <input
                type="radio"
                name="interest_method"
                value={m.value}
                checked={form.interest_method === m.value}
                // The rate's unit changes with the method, so an already typed rate is cleared
                onChange={() =>
                  onChange({
                    ...form,
                    interest_method: m.value,
                    interest_rate: "",
                    installment_rounding: m.rounding,
                  })
                }
                className="mt-0.5"
              />
              <span>
                <span className="block text-sm font-medium text-gray-900">{m.label}</span>
                <span className="block text-xs text-gray-500">{m.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            ยอดจัด หลังหักเงินดาวน์ (บาท) <span className="text-red-500">*</span>
          </label>
          <input
            type="number"
            min={1}
            value={form.total_principal}
            onChange={(e) => set("total_principal", e.target.value)}
            placeholder={suggestedPrincipal > 0 ? String(suggestedPrincipal) : "เช่น 50000"}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {errors.total_principal && (
            <p className="mt-1 text-xs text-red-600">{errors.total_principal}</p>
          )}
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            อัตราดอกเบี้ย ({method.rateUnit}) <span className="text-red-500">*</span>
          </label>
          <input
            type="number"
            min={0}
            step={0.01}
            value={form.interest_rate}
            onChange={(e) => set("interest_rate", e.target.value)}
            placeholder={method.ratePlaceholder}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {errors.interest_rate && (
            <p className="mt-1 text-xs text-red-600">{errors.interest_rate}</p>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            จำนวนงวด <span className="text-red-500">*</span>
          </label>
          <input
            type="number"
            min={1}
            max={120}
            step={1}
            value={form.num_installments}
            onChange={(e) => set("num_installments", e.target.value)}
            placeholder="12"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {errors.num_installments && (
            <p className="mt-1 text-xs text-red-600">{errors.num_installments}</p>
          )}
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            วันที่เริ่มสัญญา <span className="text-red-500">*</span>
          </label>
          <input
            type="date"
            value={form.start_date}
            onChange={(e) => set("start_date", e.target.value)}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {errors.start_date ? (
            <p className="mt-1 text-xs text-red-600">{errors.start_date}</p>
          ) : (
            <p className="mt-1 text-xs text-gray-500">ใช้วันวางดาวน์ งวดแรกครบกำหนดวันเดียวกันของเดือนถัดไป</p>
          )}
        </div>
      </div>

      <div>
        <label htmlFor="installment-rounding" className="block text-sm font-medium text-gray-700 mb-1">
          การปัดค่างวด
        </label>
        <Select
          id="installment-rounding"
          value={form.installment_rounding}
          onChange={(e) => set("installment_rounding", e.target.value)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
        >
          {ROUNDING_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </Select>
      </div>

      {previewError && Object.keys(errors).length === 0 && <p className="text-sm text-red-600">{previewError}</p>}
      {schedule && last && (
        <div
          className={`rounded-lg bg-gray-50 border border-gray-200 px-4 py-3 text-sm space-y-1 transition-opacity ${
            loading ? "opacity-50" : ""
          }`}
        >
          <div className="flex justify-between font-semibold text-gray-900">
            <span>ค่างวดต่อเดือน</span>
            <span>{formatPrice(schedule.monthlyAmount)}</span>
          </div>
          {last.amountDue !== schedule.monthlyAmount && (
            <div className="flex justify-between text-gray-600">
              <span>งวดสุดท้าย</span>
              <span>{formatPrice(last.amountDue)}</span>
            </div>
          )}
          <div className="flex justify-between text-gray-600">
            <span>ดอกเบี้ยรวม</span>
            <span>{formatPrice(schedule.totalInterest)}</span>
          </div>
          <div className="flex justify-between text-gray-600">
            <span>ยอดผ่อนรวม</span>
            <span>{formatPrice(schedule.totalAmount)}</span>
          </div>
        </div>
      )}

      {lateFee ? (
        <LateFeeFields
          form={lateFee}
          unset={lateFeeUnset}
          onChange={onLateFeeChange}
          exampleAmount={schedule?.monthlyAmount}
        />
      ) : (
        <p className="text-sm text-gray-600">ค่าปรับชำระล่าช้า: {defaultLateFeeText}</p>
      )}

      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">หมายเหตุ</label>
        <textarea
          rows={2}
          value={form.notes}
          onChange={(e) => set("notes", e.target.value)}
          className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 resize-none"
          placeholder="หมายเหตุเพิ่มเติม (ไม่บังคับ)…"
        />
      </div>
    </div>
  );
}

// ─── Step 4 — Preview ─────────────────────────────────────────────────────────

function StepPreview({
  customer,
  form,
  saleCount,
  downPayment,
  salesPrincipal,
  preview,
  lateFeeText,
}: {
  preview: SchedulePreview;
  lateFeeText: string;
  customer: Customer;
  form: TermsForm;
  saleCount: number;
  /** Down payment over the linked sales */
  downPayment: number;
  /** Amount financed over the linked sales */
  salesPrincipal: number;
}) {
  const principal = toNum(form.total_principal);
  const n = toNum(form.num_installments);
  const { data: schedule, error: previewError, loading } = preview;
  const isFlat = form.interest_method === "flat_monthly";

  const previewRows = schedule?.rows.slice(0, 6) ?? [];
  const hasMore = (schedule?.rows.length ?? 0) > 6;

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 mb-3">ยืนยันและตรวจสอบ</h3>
      <div className="bg-gray-50 rounded-lg border border-gray-200 divide-y divide-gray-200 mb-4">
        <div className="px-4 py-3">
          <p className="text-xs text-gray-500 mb-0.5">ลูกค้า</p>
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-gray-900">{customer.name}</p>
            {customer.type && <CustomerTypeBadge type={customer.type} />}
          </div>
          <p className="text-xs text-gray-500">{customer.phone}</p>
        </div>
        <div className="px-4 py-3 space-y-1 text-sm">
          <div className="flex justify-between">
            <span className="text-gray-500">ยอดจัด</span>
            <span className="font-medium">{formatPrice(principal)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">อัตราดอกเบี้ย</span>
            <span className="font-medium">{interestRateLabel(form.interest_method, form.interest_rate)}</span>
          </div>
          {schedule && (
            <>
              <div className="flex justify-between">
                <span className="text-gray-500">ดอกเบี้ยรวม</span>
                <span className="font-medium">{formatPrice(schedule.totalInterest)}</span>
              </div>
              <div className="flex justify-between font-semibold text-gray-900">
                <span>ค่างวดต่อเดือน</span>
                <span>{formatPrice(schedule.monthlyAmount)}</span>
              </div>
              <div className="flex justify-between font-semibold text-gray-900">
                <span>ยอดผ่อนรวม</span>
                <span>{formatPrice(schedule.totalAmount)}</span>
              </div>
              {downPayment > 0 && (
                <div className="flex justify-between">
                  <span className="text-gray-500">ราคาเช่าซื้อ (รวมดาวน์ {formatPrice(downPayment)})</span>
                  <span className="font-medium">{formatPrice(schedule.totalAmount + downPayment)}</span>
                </div>
              )}
            </>
          )}
          <div className="flex justify-between">
            <span className="text-gray-500">จำนวนงวด</span>
            <span className="font-medium">{n} งวด</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">วันที่เริ่มสัญญา</span>
            <span className="font-medium">
              {form.start_date ? formatDate(form.start_date) : "—"}
            </span>
          </div>
          <div className="flex justify-between gap-4">
            <span className="text-gray-500 shrink-0">ค่าปรับชำระล่าช้า</span>
            <span className="font-medium text-right">{lateFeeText}</span>
          </div>
          {saleCount > 0 && (
            <div className="flex justify-between">
              <span className="text-gray-500">รายการขายที่เชื่อมโยง</span>
              <span className="font-medium">{saleCount}</span>
            </div>
          )}
          {form.notes.trim() && (
            <div className="flex justify-between gap-4">
              <span className="text-gray-500 shrink-0">หมายเหตุ</span>
              <span className="font-medium text-right whitespace-pre-line break-words min-w-0">{form.notes.trim()}</span>
            </div>
          )}
        </div>
      </div>

      {saleCount > 0 && Math.abs(principal - salesPrincipal) > 1 && (
        <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 mb-3">
          ยอดจัดไม่ตรงกับยอดจัดของรายการขาย (สัญญา {formatPrice(principal)} รายการขาย {formatPrice(salesPrincipal)})
          ตรวจให้แน่ใจก่อนยืนยัน
        </p>
      )}
      {previewError && <p className="text-sm text-red-600 mb-3">{previewError}</p>}
      {!previewError && (loading || !schedule) && (
        <p className="text-sm text-gray-500 mb-3">กำลังคำนวณตารางค่างวด…</p>
      )}
      {previewRows.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">
            ตารางผ่อนชำระ {n > 6 ? `(แสดง 6 จาก ${n} งวด)` : ""}
          </p>
          <div className="rounded-lg border border-gray-200 overflow-hidden text-xs">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    <th className="px-3 py-2 text-left font-medium text-gray-500">#</th>
                    <th className="px-3 py-2 text-left font-medium text-gray-500">กำหนดชำระ</th>
                    <th className="px-3 py-2 text-right font-medium text-gray-500">เงินต้น</th>
                    <th className="px-3 py-2 text-right font-medium text-gray-500">ดอกเบี้ย</th>
                    <th className="px-3 py-2 text-right font-medium text-gray-500">รวม</th>
                    <th className="px-3 py-2 text-right font-medium text-gray-500">
                      {isFlat ? "คงเหลือ" : "เงินต้นคงเหลือ"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {previewRows.map((row) => (
                    <tr key={row.installmentNumber} className="border-b border-gray-50">
                      <td className="px-3 py-1.5 text-gray-600">{row.installmentNumber}</td>
                      <td className="px-3 py-1.5 text-gray-600">
                        {formatDate(row.dueDate)}
                      </td>
                      <td className="px-3 py-1.5 text-right text-gray-700">
                        {formatPrice(row.principalPortion)}
                      </td>
                      <td className="px-3 py-1.5 text-right text-gray-500">
                        {row.interestPortion > 0 ? formatPrice(row.interestPortion) : "—"}
                      </td>
                      <td className="px-3 py-1.5 text-right font-medium text-gray-900">
                        {formatPrice(row.amountDue)}
                      </td>
                      <td className="px-3 py-1.5 text-right text-gray-500">
                        {formatPrice(row.remainingBalance)}
                      </td>
                    </tr>
                  ))}
                  {hasMore && (
                    <tr>
                      <td colSpan={6} className="px-3 py-2 text-center text-gray-400">
                        + อีก {n - 6} งวด
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── New Contract Form ────────────────────────────────────────────────────────

const INITIAL_TERMS: TermsForm = {
  total_principal: "",
  interest_method: "flat_monthly",
  installment_rounding: "10",
  interest_rate: "",
  num_installments: "12",
  start_date: "",
  notes: "",
};

interface NewContractFormProps {
  onSuccess: (contractId: string) => void;
  onCancel: () => void;
  prefilledCustomerId?: string | null;
  prefilledSaleId?: string | null;
}

function NewContractForm({
  onSuccess,
  onCancel,
  prefilledCustomerId,
  prefilledSaleId,
}: NewContractFormProps) {
  const [step, setStep] = useState(1);
  const [customer, setCustomer] = useState<Customer | null>(null);
  // Track full Sale objects to compute suggested principal
  const [selectedSales, setSelectedSales] = useState<Sale[]>([]);
  const [terms, setTerms] = useState<TermsForm>(INITIAL_TERMS);
  const [termsErrors, setTermsErrors] = useState<Partial<Record<keyof TermsForm, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const summaryShown = useSummaryShown(step === 4);
  const { hasAction } = useAuth();
  const canSetLateFee = hasAction("contracts", "late_fee");
  // The shop's default; until it loads nothing is sent and the API applies the default itself
  const [lateFee, setLateFee] = useState<LateFeeForm | null>(null);
  const [defaultLateFeeText, setDefaultLateFeeText] = useState("ตามค่าเริ่มต้นของร้าน");
  // Without a shop default, "no late fee" must be chosen: a contract nobody
  // decided on can still get the default once the shop sets one
  const [lateFeeUnset, setLateFeeUnset] = useState(false);

  useEffect(() => {
    apiFetch<{ data: { terms: SavedLateFeeTerms | null } }>("/late-fees/default")
      .then((res) => {
        setLateFee(toLateFeeForm(res.data.terms));
        setLateFeeUnset(res.data.terms === null);
        setDefaultLateFeeText(res.data.terms?.text ?? LATE_FEE_UNSET_TEXT);
      })
      .catch(() => {});
  }, []);

  const editedLateFee = canSetLateFee ? lateFee : null;
  const lateFeeProblem = editedLateFee && lateFeeError(editedLateFee);
  const preview = usePreview(step >= 3 ? previewPath(terms) : null);

  // Load prefilled customer and sale if provided in query params
  useEffect(() => {
    if (!prefilledCustomerId) return;

    async function loadPrefilled() {
      try {
        const customerRes = await apiFetch<{ data: Customer }>(`/customers/${prefilledCustomerId}`);
        setCustomer(customerRes.data);

        if (prefilledSaleId) {
          const saleRes = await apiFetch<{ data: Sale }>(`/sales/${prefilledSaleId}`);
          const sale = saleRes.data;

          setSelectedSales([sale]);
          setTerms({
            ...INITIAL_TERMS,
            total_principal: sale.financeAmount != null ? String(sale.financeAmount) : "",
            num_installments: String(sale.numInstallments || 12),
            start_date: sale.saleDate ? new Date(sale.saleDate).toISOString().split("T")[0] : "",
          });
          setStep(3);
        } else {
          setStep(2);
        }
      } catch (err) {
        console.error("Failed to load prefilled customer/sale", err);
      }
    }
    loadPrefilled();
  }, [prefilledCustomerId, prefilledSaleId]);

  const saleIds = selectedSales.map((s) => s.id);

  // Sum of finance amounts from selected sales
  const suggestedPrincipal = sumMoney(selectedSales, (s) => s.financeAmount);

  // Sales and terms belong to one customer
  function selectCustomer(next: Customer) {
    if (next.id !== customer?.id) {
      setSelectedSales([]);
      setTerms(INITIAL_TERMS);
      setTermsErrors({});
    }
    setCustomer(next);
  }

  function toggleSale(sale: Sale) {
    setSelectedSales((prev) => {
      const exists = prev.find((s) => s.id === sale.id);
      return exists ? prev.filter((s) => s.id !== sale.id) : [...prev, sale];
    });
  }

  function validateTerms(): boolean {
    const errors: Partial<Record<keyof TermsForm, string>> = {};
    if (!(Number(terms.total_principal) > 0)) {
      errors.total_principal = "กรุณากรอกเงินต้นที่ถูกต้อง";
    } else if (round2(Number(terms.total_principal)) !== Number(terms.total_principal)) {
      errors.total_principal = "ใส่ทศนิยมได้ไม่เกิน 2 ตำแหน่ง";
    }
    const { maxRate, rateUnit } = methodOf(terms.interest_method);
    const rate = Number(terms.interest_rate);
    if (terms.interest_rate.trim() === "" || !(rate >= 0)) {
      errors.interest_rate = "กรุณากรอกอัตราดอกเบี้ย (ใส่ 0 ถ้าไม่คิดดอกเบี้ย)";
    } else if (rate > maxRate) {
      errors.interest_rate = `อัตราต้องไม่เกิน ${maxRate}${rateUnit}`;
    } else if (!/^\d*\.?\d{0,2}$/.test(terms.interest_rate.trim())) {
      errors.interest_rate = "ใส่ทศนิยมได้ไม่เกิน 2 ตำแหน่ง";
    }
    if (!isInstallmentCount(terms.num_installments)) {
      errors.num_installments = "จำนวนงวดต้องเป็นจำนวนเต็ม 1 ถึง 120";
    }
    const startDate = gregorianDate(terms.start_date);
    const latest = new Date();
    latest.setDate(latest.getDate() + MAX_DAYS_AHEAD);
    if (!startDate) {
      errors.start_date = "กรุณาเลือกวันที่เริ่มสัญญา";
    } else if (startDate < MIN_START_DATE) {
      errors.start_date = "วันที่ย้อนหลังเกินกำหนด กรุณาตรวจปี";
    } else if (startDate > todayLocalISO(latest)) {
      errors.start_date = `วันที่ล่วงหน้าได้ไม่เกิน ${MAX_DAYS_AHEAD} วัน กรุณาตรวจปี`;
    } else if (startDate !== terms.start_date) {
      setTerms({ ...terms, start_date: startDate });
    }
    setTermsErrors(errors);
    return Object.keys(errors).length === 0 && !lateFeeProblem;
  }

  function handleNext() {
    if (step === 3 && !validateTerms()) return;
    setStep((s) => s + 1);
  }

  // What the summary shows is what gets saved, so it must have loaded
  const canConfirm = step === 4 && summaryShown && !submitting && !!preview.data && !preview.loading && !preview.error;

  async function handleSubmit() {
    // Only the confirm button under the summary may create the contract
    if (!canConfirm || !customer) return;
    const ok = await confirm({
      title: "สร้างสัญญา?",
      text: "ระบบจะสร้างตารางผ่อนชำระ ดำเนินการต่อหรือไม่?",
      confirmText: "สร้างสัญญา",
    });
    if (!ok) return;

    setSubmitting(true);
    setSubmitError(null);
    try {
      const body: Record<string, unknown> = {
        customer_id: customer.id,
        total_principal: parseFloat(terms.total_principal),
        interest_method: terms.interest_method,
        interest_rate: parseFloat(terms.interest_rate),
        installment_rounding: Number(terms.installment_rounding),
        num_installments: Number(terms.num_installments),
        start_date: terms.start_date,
        generate_installments: true,
      };
      if (saleIds.length > 0) body.sale_ids = saleIds;
      if (terms.notes.trim()) body.notes = terms.notes.trim();
      if (editedLateFee && !lateFeeUnset) body.late_fee = fromLateFeeForm(editedLateFee);

      const res = await apiFetch<{ data: { id: string } }>("/contracts", {
        method: "POST",
        body: JSON.stringify(body),
      });
      toastSuccess("สร้างสัญญาสำเร็จ");
      onSuccess(res.data.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ไม่สามารถสร้างสัญญาได้";
      setSubmitError(msg);
      alertError(msg);
      setSubmitting(false);
    }
  }

  const canAdvance =
    (step === 1 && customer !== null) ||
    step === 2 ||
    step === 3;

  return (
    // Buttons do the work: Enter in a field must not skip ahead or submit
    <form onSubmit={(e) => e.preventDefault()}>
      <StepIndicator current={step} />

      {step === 1 && <StepCustomer selected={customer} onSelect={selectCustomer} />}
      {step === 2 && customer && (
        <StepSales
          customerId={customer.id}
          selectedIds={saleIds}
          onToggleSale={toggleSale}
        />
      )}
      {step === 3 && (
        <StepTerms
          form={terms}
          onChange={(next) => {
            setTerms(next);
            setTermsErrors({});
          }}
          errors={termsErrors}
          suggestedPrincipal={suggestedPrincipal}
          preview={preview}
          lateFee={editedLateFee}
          lateFeeUnset={lateFeeUnset}
          defaultLateFeeText={defaultLateFeeText}
          onLateFeeChange={(next) => {
            setLateFee(next);
            setLateFeeUnset(false);
          }}
        />
      )}
      {step === 4 && customer && (
        <StepPreview
          customer={customer}
          form={terms}
          saleCount={saleIds.length}
          downPayment={sumMoney(selectedSales, (s) => s.downPayment)}
          salesPrincipal={suggestedPrincipal}
          preview={preview}
          lateFeeText={editedLateFee && !lateFeeUnset ? lateFeeSummary(editedLateFee) : defaultLateFeeText}
        />
      )}

      {submitError && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {submitError}
        </div>
      )}

      <div className="flex gap-3 mt-5 pt-4 border-t border-gray-100">
        {step > 1 ? (
          <button
            type="button"
            onClick={() => setStep((s) => s - 1)}
            className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
          >
            ย้อนกลับ
          </button>
        ) : (
          <button
            type="button"
            onClick={onCancel}
            className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
          >
            ยกเลิก
          </button>
        )}

        {step < 4 ? (
          <button
            key="continue"
            type="button"
            onClick={handleNext}
            disabled={!canAdvance}
            className="flex-1 px-5 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
          >
            ถัดไป
          </button>
        ) : (
          <button
            key="confirm"
            type="button"
            onClick={handleSubmit}
            disabled={!canConfirm}
            className="flex-1 px-5 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
          >
            {submitting ? "กำลังสร้าง…" : "ยืนยันสร้างสัญญา"}
          </button>
        )}
      </div>
    </form>
  );
}

// ─── Contracts Page ───────────────────────────────────────────────────────────

function ContractsPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const openParam = searchParams.get("open");
  const customerIdParam = searchParams.get("customer_id");
  const saleIdParam = searchParams.get("sale_id");

  const [contracts, setContracts] = useState<ContractListItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);
  const { hasPermission, hasAction } = useAuth();
  const canEdit = hasPermission("contracts", "canEdit");

  // Auto-open modal when arriving via ?open=new
  useEffect(() => {
    if (openParam === "new" && canEdit) {
      setShowNewModal(true);
    }
  }, [openParam, canEdit]);

  const latestFetch = useRef(0);
  const fetchContracts = useCallback(
    async (currentPage: number, status: string, q: string) => {
      const fetchId = ++latestFetch.current;
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ page: String(currentPage), limit: String(PAGE_SIZE) });
        if (status) params.set("status", status);
        if (q.trim()) params.set("q", q.trim());
        const res = await apiFetch<{ data: ContractListItem[]; total: number; page: number }>(
          `/contracts?${params}`
        );
        // An answer to an earlier search must not replace a newer one
        if (fetchId !== latestFetch.current) return;
        setContracts(res.data);
        setTotal(res.total);
      } catch (err) {
        if (fetchId === latestFetch.current) {
          setError(err instanceof Error ? err.message : "ไม่สามารถโหลดข้อมูลสัญญาได้");
        }
      } finally {
        if (fetchId === latestFetch.current) setLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    fetchContracts(page, statusFilter, search);
  }, [page, statusFilter, search, fetchContracts]);

  function handleStatusFilter(value: string) {
    setStatusFilter(value);
    setPage(1);
  }

  function handleSearch(value: string) {
    setSearch(value);
    setPage(1);
  }

  function handleContractSuccess(contractId: string) {
    setShowNewModal(false);
    router.push(`/contracts/${contractId}`);
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <DashboardLayout>
      <div className="px-8 py-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">สัญญาเช่าซื้อ</h1>
            <p className="text-sm text-gray-500 mt-1">
              ทั้งหมด {total} สัญญา
            </p>
          </div>
          <div className="flex items-center gap-2">
            {(canEdit || hasAction("contracts", "import")) && (
              <Link
                href="/contracts/import"
                className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
              >
                {hasAction("contracts", "import") ? "นำเข้าสัญญาเดิม" : "เติมข้อมูลสัญญาเดิม"}
              </Link>
            )}
            {canEdit && (
              <button
                onClick={() => setShowNewModal(true)}
                className="inline-flex items-center gap-2 px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors shadow-sm"
              >
                <span>+</span> สร้างสัญญา
              </button>
            )}
          </div>
        </div>

        {/* Navigation Tabs (สไตล์เดียวกับหน้า /inventory) */}
        <div className="flex border-b border-gray-200 mb-6">
          {STATUS_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => handleStatusFilter(opt.value)}
              className={`px-4 py-2 border-b-2 font-medium text-sm transition-colors ${
                statusFilter === opt.value
                  ? "border-primary-600 text-primary-600"
                  : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
              }`}
            >
              {opt.value === "" ? "ทั้งหมด" : opt.label}
            </button>
          ))}
        </div>

        {/* Search */}
        <div className="mb-6">
          <input
            type="text"
            placeholder="ค้นหาเลขที่สัญญา ชื่อ หรือเบอร์โทร…"
            value={search}
            onChange={(e) => handleSearch(e.target.value)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm shadow-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 w-72"
          />
        </div>

        {error && (
          <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}

        {/* Table */}
        <div className="bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-gray-100 bg-gray-50">
                  <th className="text-left px-5 py-3 font-medium text-gray-500">เลขที่สัญญา</th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">ลูกค้า</th>
                  <th className="text-right px-5 py-3 font-medium text-gray-500">ยอดรวม</th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">สถานะ</th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">วันที่เริ่ม</th>
                  <th className="text-center px-5 py-3 font-medium text-gray-500">จำนวนงวด</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i} className="border-b border-gray-50">
                      {Array.from({ length: 7 }).map((__, j) => (
                        <td key={j} className="px-5 py-3">
                          <div className="h-4 bg-gray-100 rounded animate-pulse" />
                        </td>
                      ))}
                    </tr>
                  ))
                ) : contracts.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-12 text-center text-sm text-gray-400">
                      ไม่พบสัญญา{" "}
                      {canEdit && (
                        <button
                          onClick={() => setShowNewModal(true)}
                          className="text-primary-600 hover:underline"
                        >
                          สร้างสัญญาใหม่?
                        </button>
                      )}
                    </td>
                  </tr>
                ) : (
                  contracts.map((contract) => (
                    <tr
                      key={contract.id}
                      className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                    >
                      <td className="px-5 py-3 font-mono text-xs text-gray-700">
                        {contract.contractNumber}
                      </td>
                      <td className="px-5 py-3">
                        <p className="font-medium text-gray-900">{contract.customer.name}</p>
                        <p className="text-xs text-gray-500">{contract.customer.phone}</p>
                      </td>
                      <td className="px-5 py-3 text-right font-medium text-gray-900">
                        {formatPrice(contract.totalAmount)}
                      </td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            CONTRACT_STATUS_STYLES[contract.status] ?? "bg-gray-100 text-gray-500"
                          }`}
                        >
                          {TH.contractStatus[contract.status] ?? contract.status}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-gray-600">
                        {formatDate(contract.startDate)}
                      </td>
                      <td className="px-5 py-3 text-center text-gray-600">
                        {contract._count.installments}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Link
                          href={`/contracts/${contract.id}`}
                          className="text-primary-600 hover:text-primary-700 text-xs font-medium"
                        >
                          ดูรายละเอียด
                        </Link>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          {!loading && totalPages > 1 && (
            <div className="flex items-center justify-between px-5 py-3 border-t border-gray-100 bg-gray-50">
              <span className="text-xs text-gray-500">
                หน้า {page} จาก {totalPages}
              </span>
              <div className="flex gap-2">
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                  className="px-3 py-1.5 text-xs rounded-md border border-gray-300 bg-white text-gray-600 disabled:opacity-40 hover:bg-gray-50 transition-colors"
                >
                  ก่อนหน้า
                </button>
                <button
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => p + 1)}
                  className="px-3 py-1.5 text-xs rounded-md border border-gray-300 bg-white text-gray-600 disabled:opacity-40 hover:bg-gray-50 transition-colors"
                >
                  ถัดไป
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* New Contract Modal */}
      <FormModal
        open={showNewModal}
        onClose={() => setShowNewModal(false)}
        title="สร้างสัญญา"
        maxWidth="max-w-2xl"
      >
        <NewContractForm
          onSuccess={handleContractSuccess}
          onCancel={() => setShowNewModal(false)}
          prefilledCustomerId={customerIdParam}
          prefilledSaleId={saleIdParam}
        />
      </FormModal>
    </DashboardLayout>
  );
}

export default function ContractsPage() {
  return (
    <Suspense
      fallback={
        <DashboardLayout>
          <div className="px-8 py-6">
            <div className="h-8 w-48 bg-gray-100 rounded animate-pulse mb-6" />
            <div className="h-64 bg-gray-100 rounded-xl animate-pulse" />
          </div>
        </DashboardLayout>
      }
    >
      <ContractsPageContent />
    </Suspense>
  );
}
