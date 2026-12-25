"use client";

import { useEffect, useRef, useState, useCallback, FormEvent, Suspense } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import { useSummaryShown } from "@/lib/useSummaryShown";
import { confirm, toastSuccess, alertError } from "@/lib/swal";
import { formatPrice, formatDate, TH, sumMoney, toNum, round2 } from "@/lib/format";
import type {
  Customer,
  Motorcycle,
  Addon,
  Sale,
  SaleWithInstallments,
  PaginatedResponse,
  FinancialInstitution,
} from "@csyfinproj/shared";
import { loadError } from "../payments/helpers";

const STATUS_OPTIONS = [
  { value: "", label: "ทุกสถานะ" },
  { value: "active", label: TH.saleStatus.active },
  { value: "completed", label: TH.saleStatus.completed },
  { value: "defaulted", label: TH.saleStatus.defaulted },
  { value: "cancelled", label: TH.saleStatus.cancelled },
];

// แท็บแยกวิธีชำระ (สไตล์เดียวกับหน้า /inventory)
const METHOD_TABS = [
  { value: "", label: "ทั้งหมด" },
  { value: "cash", label: TH.paymentMethod.cash },
  { value: "installment", label: TH.paymentMethod.installment },
  { value: "finance_company", label: TH.paymentMethod.finance_company },
];

const SALE_STATUS_STYLES: Record<string, string> = {
  active: "bg-blue-50 text-blue-700",
  completed: "bg-green-50 text-green-700",
  defaulted: "bg-red-50 text-red-700",
  cancelled: "bg-gray-100 text-gray-500",
};

const PAGE_SIZE = 20;

// ─── Customer type badge ──────────────────────────────────────────────────────

const CUSTOMER_TYPE_BADGE: Record<string, { label: string; className: string }> = {
  personal: { label: TH.customerType.personal, className: "bg-blue-50 text-blue-700" },
  individual: { label: TH.customerType.individual, className: "bg-green-50 text-green-700" },
  finance: { label: TH.customerType.finance, className: "bg-amber-50 text-amber-700" },
};

function CustomerTypeBadge({ type }: { type: string }) {
  const style = CUSTOMER_TYPE_BADGE[type] ?? { label: type, className: "bg-gray-100 text-gray-600" };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${style.className}`}>
      {style.label}
    </span>
  );
}

// ─── Step indicator ───────────────────────────────────────────────────────────

const STEPS = ["ผู้รับใบกำกับ", "รถจักรยานยนต์", "ราคา", "บริการเสริม", "ยืนยัน"];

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

const customersError = (err: unknown) => loadError(err, "ข้อมูลลูกค้า", "ดูลูกค้า");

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
      setError(customersError(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCustomers(search);
  }, [search, fetchCustomers]);

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 mb-0.5">เลือกผู้รับใบกำกับ</h3>
      <p className="text-xs text-gray-500 mb-3">ลูกค้าที่จะเป็นผู้รับใบกำกับ/ใบแจ้งหนี้</p>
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
                <div>
                  <p className="text-sm font-medium text-gray-900">{c.name}</p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {c.phone} · {c.idCardNumber}
                  </p>
                </div>
                {c.type && <CustomerTypeBadge type={c.type} />}
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}

// ─── Step 2 — Motorcycle ──────────────────────────────────────────────────────

function StepMotorcycle({
  selected,
  onSelect,
}: {
  selected: Motorcycle | null;
  onSelect: (m: Motorcycle) => void;
}) {
  const [search, setSearch] = useState("");
  const [motorcycles, setMotorcycles] = useState<Motorcycle[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchMotos = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ status: "in_stock", limit: "20" });
      if (q) params.set("search", q);
      const res = await apiFetch<PaginatedResponse<Motorcycle>>(`/motorcycles?${params}`);
      setMotorcycles(res.data);
      setTotal(res.total);
      setError(null);
    } catch (err) {
      setMotorcycles([]);
      setError(loadError(err, "ข้อมูลรถ", "ดูคลังสินค้า"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchMotos(search);
  }, [search, fetchMotos]);

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 mb-1">เลือกรถจักรยานยนต์</h3>
      <p className="text-xs text-gray-400 mb-3">เฉพาะรถที่พร้อมขาย</p>
      <input
        type="text"
        placeholder="ค้นหารุ่น เลขตัวถัง สี…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm placeholder-gray-400 mb-3 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
      />
      <div className="space-y-1.5 max-h-64 overflow-y-auto">
        {loading ? (
          Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-14 bg-gray-100 rounded-lg animate-pulse" />
          ))
        ) : error ? (
          <p role="alert" className="text-sm text-red-600 py-4 text-center">{error}</p>
        ) : motorcycles.length === 0 ? (
          <p className="text-sm text-gray-400 py-4 text-center">ไม่มีรถจักรยานยนต์ในสต็อก</p>
        ) : (
          motorcycles.map((m) => (
            <button
              key={m.id}
              type="button"
              // The contract and the registration need it
              disabled={!m.engineNumber}
              onClick={() => onSelect(m)}
              className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors ${
                selected?.id === m.id
                  ? "border-primary-500 bg-primary-50"
                  : m.engineNumber
                    ? "border-gray-200 hover:border-primary-300 hover:bg-gray-50"
                    : "border-gray-200 bg-gray-50"
              }`}
            >
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-sm font-medium text-gray-900">
                    {m.brand} {m.model} {m.year}
                  </p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    {m.color} · {m.chassisNumber}
                  </p>
                  {!m.engineNumber && (
                    <p className="mt-0.5 text-xs text-amber-700">
                      ยังไม่มีเลขเครื่องยนต์ ใส่ในหน้ารถที่คลังสินค้าก่อนขาย
                    </p>
                  )}
                </div>
                <p className="text-sm font-semibold text-gray-900 shrink-0 ml-2">
                  {formatPrice(m.sellingPrice)}
                </p>
              </div>
            </button>
          ))
        )}
      </div>
      {!loading && !error && total > motorcycles.length && (
        <p className="text-xs text-gray-500 mt-2">
          แสดง {motorcycles.length} จาก {total} คัน พิมพ์ค้นหาเพื่อหาคันอื่น
        </p>
      )}
    </div>
  );
}

// ─── Step 3 — Pricing ─────────────────────────────────────────────────────────

type PaymentMethod = "cash" | "installment" | "finance_company";
type BillingOption = "pay_separately" | "included_in_finance" | "free_gift";

const BILLING_LABELS: Record<BillingOption, string> = {
  pay_separately: "จ่ายแยก",
  included_in_finance: "รวมในยอดจัด",
  free_gift: "แถมฟรี",
};

interface PricingForm {
  payment_method: PaymentMethod;
  total_price: string;
  discount_amount: string;
  down_payment: string;
  notes: string;
  finance_company_name?: string;
  commission_amount?: string;
  financial_institution_id?: string;
  finance_reference_number?: string;
}

/** The figures behind the price step, the summary and the final question. */
function pricingFigures(form: PricingForm) {
  const total = parseFloat(form.total_price) || 0;
  const discount = parseFloat(form.discount_amount) || 0;
  const net = Math.max(0, round2(total - discount));
  // Cash is paid in full: there is no down payment to choose
  const down = form.payment_method === "cash" ? net : parseFloat(form.down_payment) || 0;
  return {
    total,
    discount,
    net,
    down,
    financed: Math.max(0, round2(net - down)),
    // Nothing to compare with while the price is still being typed
    downTooHigh: net > 0 && down > net,
  };
}

/** Money owed to the shop itself on an installment sale, paid out by a company on a finance sale */
const financedLabel = (method: PaymentMethod) => (method === "installment" ? "ยอดผ่อนกับร้าน" : "ยอดจัดไฟแนนซ์");

const defaultDownPayment = (price: unknown) => String(Math.round(toNum(price) * 0.25));

function StepPricing({
  motorcycle,
  form,
  onChange,
  errors,
  invoiceCustomer,
  buyerCustomer,
  onBuyerCustomerChange,
  buyerCustomerError,
}: {
  motorcycle: Motorcycle;
  form: PricingForm;
  onChange: (f: PricingForm) => void;
  errors: Partial<PricingForm>;
  invoiceCustomer: Customer | null;
  buyerCustomer: Customer | null;
  onBuyerCustomerChange: (c: Customer | null) => void;
  buyerCustomerError?: string | null;
}) {
  const [buyerSearch, setBuyerSearch] = useState("");
  const [buyerCandidates, setBuyerCandidates] = useState<Customer[]>([]);
  const [buyerLoading, setBuyerLoading] = useState(false);
  const [buyerLoadError, setBuyerLoadError] = useState<string | null>(null);
  const [institutions, setInstitutions] = useState<FinancialInstitution[]>([]);

  useEffect(() => {
    apiFetch<{ data: FinancialInstitution[] }>("/financial-institutions?active=true")
      .then((res) => setInstitutions(res.data))
      .catch(() => setInstitutions([]));
  }, []);

  const set = (field: keyof PricingForm, value: string) =>
    onChange({ ...form, [field]: value });

  const isCash = form.payment_method === "cash";
  const requiresBuyer = invoiceCustomer?.type === "finance";
  const {
    total: totalPrice,
    discount: discountAmount,
    net: netPrice,
    down: downPayment,
    financed: financeAmount,
    downTooHigh,
  } = pricingFigures(form);
  const downError = downTooHigh ? "เงินดาวน์ต้องไม่เกินราคาหลังหักส่วนลด" : errors.down_payment;

  // Pre-fill finance company name if invoice customer is type finance
  useEffect(() => {
    if (
      form.payment_method === "finance_company" &&
      invoiceCustomer &&
      invoiceCustomer.type === "finance" &&
      !form.finance_company_name
    ) {
      onChange({
        ...form,
        finance_company_name: invoiceCustomer.name,
      });
    }
  }, [form.payment_method, invoiceCustomer]);

  const fetchBuyerCandidates = useCallback(async (q: string) => {
    setBuyerLoading(true);
    try {
      const params = new URLSearchParams({ limit: "20", type: "personal,individual" });
      if (q) params.set("search", q);
      const res = await apiFetch<PaginatedResponse<Customer>>(`/customers?${params}`);
      setBuyerCandidates(res.data);
      setBuyerLoadError(null);
    } catch (err) {
      setBuyerCandidates([]);
      setBuyerLoadError(customersError(err));
    } finally {
      setBuyerLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!requiresBuyer) return;
    fetchBuyerCandidates(buyerSearch);
  }, [buyerSearch, requiresBuyer, fetchBuyerCandidates]);

  // Synchronize buyer customer when requiresBuyer is false
  useEffect(() => {
    if (!requiresBuyer) {
      if (buyerCustomer?.id !== invoiceCustomer?.id) {
        onBuyerCustomerChange(invoiceCustomer);
      }
    } else {
      if (buyerCustomer?.id === invoiceCustomer?.id) {
        onBuyerCustomerChange(null);
      }
    }
  }, [requiresBuyer, invoiceCustomer, onBuyerCustomerChange, buyerCustomer]);

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-semibold text-gray-900">กำหนดราคา</h3>

      {/* Payment Method */}
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1.5">
          วิธีชำระเงิน
        </label>
        <div className="flex gap-2">
          {(["cash", "installment", "finance_company"] as PaymentMethod[]).map((method) => (
            <button
              key={method}
              type="button"
              onClick={() =>
                onChange({
                  ...form,
                  payment_method: method,
                  down_payment:
                    isCash && method !== "cash"
                      ? defaultDownPayment(totalPrice || motorcycle.sellingPrice)
                      : form.down_payment,
                })
              }
              className={`flex-1 py-2.5 rounded-lg border text-sm font-medium transition-colors ${
                form.payment_method === method
                  ? "border-primary-500 bg-primary-50 text-primary-700"
                  : "border-gray-200 text-gray-600 hover:border-gray-300"
              }`}
            >
              {TH.paymentMethod[method]}
            </button>
          ))}
        </div>
      </div>

      {/* Cash notice */}
      {isCash && (
        <div className="flex items-center gap-2 rounded-lg bg-green-50 border border-green-200 px-3 py-2.5">
          <span className="text-green-600 text-sm">✓</span>
          <p className="text-sm text-green-700">
            รายการขายเงินสดจะมีสถานะ <strong>เสร็จสิ้น</strong> ทันทีเมื่อสร้าง
          </p>
        </div>
      )}

      {/* Installment notice */}
      {form.payment_method === "installment" && (
        <div className="flex items-center gap-2 rounded-lg bg-blue-50 border border-blue-200 px-3 py-2.5">
          <span className="text-blue-500 text-base leading-none">ℹ</span>
          <p className="text-sm text-blue-700">
            ขายแบบผ่อนกับร้าน: บันทึกการขายแล้ว ต้องกด &quot;สร้างสัญญา&quot; ที่หน้ารายละเอียดการขายอีกครั้ง
          </p>
        </div>
      )}

      {/* Finance Company notice */}
      {form.payment_method === "finance_company" && (
        <div className="flex items-center gap-2 rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-2.5">
          <span className="text-indigo-500 text-base leading-none">ℹ</span>
          <p className="text-sm text-indigo-700">
            การขายผ่านไฟแนนซ์จะออกใบกำกับให้บริษัทไฟแนนซ์แทนลูกค้า
          </p>
        </div>
      )}

      {/* Buyer Customer — shown only when invoice customer is a finance company */}
      {requiresBuyer && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
          <div>
            <p className="text-sm font-medium text-amber-800">
              ผู้เช่าซื้อ (ผู้ซื้อจริง) <span className="text-red-500">*</span>
            </p>
            <p className="text-xs text-amber-700 mt-0.5">
              ผู้รับใบกำกับเป็นบริษัทไฟแนนซ์ กรุณาเลือกผู้ซื้อจริง (บุคคลทั่วไป)
            </p>
          </div>
          <input
            type="text"
            placeholder="ค้นหาผู้ซื้อด้วยชื่อ เบอร์โทร หรือเลขบัตรประชาชน…"
            value={buyerSearch}
            onChange={(e) => setBuyerSearch(e.target.value)}
            className="w-full rounded-lg border border-amber-300 bg-white px-3 py-2 text-sm placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          <div className="space-y-1.5 max-h-44 overflow-y-auto">
            {buyerLoading ? (
              Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-12 bg-amber-100 rounded-lg animate-pulse" />
              ))
            ) : buyerLoadError ? (
              <p role="alert" className="text-sm text-red-600 py-3 text-center">{buyerLoadError}</p>
            ) : buyerCandidates.length === 0 ? (
              <p className="text-sm text-amber-700 py-3 text-center">
                ไม่พบลูกค้าบุคคลทั่วไป
              </p>
            ) : (
              buyerCandidates.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onBuyerCustomerChange(c)}
                  className={`w-full text-left px-3 py-2.5 rounded-lg border transition-colors bg-white ${
                    buyerCustomer?.id === c.id
                      ? "border-primary-500 bg-primary-50"
                      : "border-amber-200 hover:border-primary-300 hover:bg-gray-50"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-sm font-medium text-gray-900">{c.name}</p>
                      <p className="text-xs text-gray-500 mt-0.5">{c.phone}</p>
                    </div>
                    {c.type && <CustomerTypeBadge type={c.type} />}
                  </div>
                </button>
              ))
            )}
          </div>
          {buyerCustomerError && (
            <p className="text-xs text-red-600">{buyerCustomerError}</p>
          )}
        </div>
      )}

      {/* Finance Company Specific Fields */}
      {form.payment_method === "finance_company" && (
        <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 p-3.5 space-y-3">
          <h4 className="text-xs font-semibold text-indigo-900 border-b border-indigo-100 pb-1.5 uppercase tracking-wider">
            ข้อมูลบริษัทไฟแนนซ์
          </h4>
          
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                ชื่อบริษัทไฟแนนซ์ <span className="text-red-500">*</span>
              </label>
              <input
                type="text"
                value={form.finance_company_name || ""}
                onChange={(e) => set("finance_company_name", e.target.value)}
                placeholder="เช่น Aeon, Krungsri Auto"
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
              {errors.finance_company_name && (
                <p className="mt-1 text-xs text-red-600">{errors.finance_company_name}</p>
              )}
            </div>
            
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                รหัสสถาบันการเงิน (ไม่บังคับ)
              </label>
              <select
                value={form.financial_institution_id || ""}
                onChange={(e) => {
                  const val = e.target.value;
                  const inst = institutions.find((i) => i.id === val);
                  onChange({
                    ...form,
                    financial_institution_id: val,
                    finance_company_name: inst ? inst.name : form.finance_company_name,
                  });
                }}
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              >
                <option value="">-- เลือกรหัส --</option>
                {institutions.map((inst) => (
                  <option key={inst.id} value={inst.id}>
                    {inst.name} ({inst.code})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                เลขอ้างอิงไฟแนนซ์ (ไม่บังคับ)
              </label>
              <input
                type="text"
                value={form.finance_reference_number || ""}
                onChange={(e) => set("finance_reference_number", e.target.value)}
                placeholder="เลขอ้างอิง"
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
            </div>
            
            <div>
              <label className="block text-xs font-medium text-gray-600 mb-1">
                ค่าคอมมิชชั่น (บาท) (ไม่บังคับ)
              </label>
              <input
                type="number"
                min={0}
                value={form.commission_amount || ""}
                onChange={(e) => set("commission_amount", e.target.value)}
                placeholder="0"
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
              />
              {errors.commission_amount && (
                <p className="mt-1 text-xs text-red-600">{errors.commission_amount}</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Price fields */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            ราคารวม (บาท) <span className="text-red-500">*</span>
          </label>
          <input
            type="number"
            min={1}
            value={form.total_price}
            onChange={(e) => set("total_price", e.target.value)}
            placeholder={String(motorcycle.sellingPrice)}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {errors.total_price && (
            <p className="mt-1 text-xs text-red-600">{errors.total_price}</p>
          )}
        </div>
        {!isCash && (
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">
              เงินดาวน์ (บาท)
            </label>
            <input
              type="number"
              min={0}
              value={form.down_payment}
              onChange={(e) => set("down_payment", e.target.value)}
              placeholder="0"
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
            />
            {downError && <p className="mt-1 text-xs text-red-600">{downError}</p>}
          </div>
        )}
      </div>

      {/* Discount */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">
            ส่วนลด (บาท)
          </label>
          <input
            type="number"
            min={0}
            value={form.discount_amount}
            onChange={(e) => set("discount_amount", e.target.value)}
            placeholder="0"
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
          />
          {errors.discount_amount && (
            <p className="mt-1 text-xs text-red-600">{errors.discount_amount}</p>
          )}
        </div>
        <div className="flex items-end">
          {(isCash || discountAmount > 0) && (
            <div className="w-full rounded-md bg-green-50 border border-green-200 px-3 py-2 text-sm flex justify-between">
              <span className="text-green-700">{isCash ? "ยอดที่ลูกค้าต้องจ่าย" : "ราคาหลังหักส่วนลด"}</span>
              <span className="font-semibold text-green-800">{formatPrice(netPrice)}</span>
            </div>
          )}
        </div>
      </div>

      {/* Interactive Range Slider for Down Payment */}
      {!isCash && (
        <div className="bg-gray-50 border border-gray-200 rounded-lg p-3 space-y-2">
          <div className="flex justify-between items-center text-xs text-gray-500">
            <span>ดาวน์ 0% (0 THB)</span>
            <span className="font-medium text-primary-700 bg-primary-50 px-2 py-0.5 rounded-full">
              สัดส่วนดาวน์: {netPrice > 0 ? ((downPayment / netPrice) * 100).toFixed(0) : 0}%
            </span>
            <span>ดาวน์ 100% ({formatPrice(netPrice)})</span>
          </div>
          <input
            type="range"
            min={0}
            max={netPrice}
            step={100}
            value={Math.min(downPayment, netPrice)}
            onChange={(e) => set("down_payment", e.target.value)}
            className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-primary-600"
          />
        </div>
      )}

      {/* Finance amount for installment */}
      {!isCash && financeAmount > 0 && (
        <div className="rounded-lg bg-gray-50 border border-gray-200 px-4 py-3 text-sm">
          <div className="flex justify-between text-gray-700">
            <span>{financedLabel(form.payment_method)}</span>
            <span className="font-semibold">{formatPrice(financeAmount)}</span>
          </div>
          <p className="text-xs text-gray-500 mt-1">
            {form.payment_method === "installment"
              ? "ตารางผ่อนชำระจะถูกกำหนดเมื่อสร้างสัญญาสำหรับรายการขายนี้"
              : "ยอดที่บริษัทไฟแนนซ์ชำระให้ร้านเต็มจำนวน — ไม่ต้องสร้างสัญญาและตารางผ่อนในระบบ"}
          </p>
        </div>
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

// ─── Step 4 — Add-ons ─────────────────────────────────────────────────────────

function StepAddons({
  addons,
  loading,
  error,
  selected,
  onToggle,
  billingOptions,
  onChangeBillingOption,
  paymentMethod,
}: {
  addons: Addon[];
  loading: boolean;
  error: string | null;
  selected: string[];
  onToggle: (id: string) => void;
  billingOptions: Record<string, BillingOption>;
  onChangeBillingOption: (id: string, option: BillingOption) => void;
  paymentMethod: string;
}) {
  const totalAddonsPrice = round2(addons
    .filter((a) => selected.includes(a.id))
    .reduce((sum, a) => {
      const option = billingOptions[a.id] || "pay_separately";
      return option === "free_gift" ? sum : sum + toNum(a.price);
    }, 0));

  const paySeparatelyTotal = sumMoney(
    addons.filter((a) => selected.includes(a.id) && (billingOptions[a.id] || "pay_separately") === "pay_separately"),
    (a) => a.price
  );

  const includedInFinanceTotal = sumMoney(
    addons.filter((a) => selected.includes(a.id) && (billingOptions[a.id] || "pay_separately") === "included_in_finance"),
    (a) => a.price
  );

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 mb-0.5">บริการเสริม</h3>
      <p className="text-xs text-gray-500 mb-3">ไม่บังคับ เลือกบริการเสริมที่ต้องการและระบุรูปแบบการจ่ายเงิน</p>
      {loading ? (
        Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-12 bg-gray-100 rounded-lg animate-pulse mb-2" />
        ))
      ) : error ? (
        <p role="alert" className="text-sm text-red-600 py-4 text-center">{error}</p>
      ) : addons.length === 0 ? (
        <p className="text-sm text-gray-400 py-4 text-center">ไม่มีบริการเสริม</p>
      ) : (
        <div className="space-y-1.5 max-h-80 overflow-y-auto">
          {addons.map((addon) => {
            const isSelected = selected.includes(addon.id);
            const billingOption = billingOptions[addon.id] || "pay_separately";
            return (
              <div
                key={addon.id}
                className={`p-3 rounded-lg border transition-colors ${
                  isSelected
                    ? "border-primary-500 bg-primary-50/50"
                    : "border-gray-200 hover:border-gray-300"
                }`}
              >
                <button
                  type="button"
                  onClick={() => onToggle(addon.id)}
                  className="w-full text-left flex items-center justify-between"
                >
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
                      <p className="text-sm font-medium text-gray-900">{addon.name}</p>
                      {addon.description && (
                        <p className="text-xs text-gray-500 mt-0.5">{addon.description}</p>
                      )}
                    </div>
                  </div>
                  <span className="text-sm font-semibold text-gray-900 shrink-0 ml-2">
                    {formatPrice(addon.price)}
                  </span>
                </button>

                {isSelected && (
                  <div className="mt-3 pt-2.5 border-t border-primary-100 flex items-center justify-between gap-4 text-xs">
                    <span className="text-gray-500 font-medium">รูปแบบการจ่ายเงิน:</span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onChangeBillingOption(addon.id, "pay_separately");
                        }}
                        className={`px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors ${
                          billingOption === "pay_separately"
                            ? "bg-primary-600 border-primary-600 text-white"
                            : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"
                        }`}
                      >
                        จ่ายแยก
                      </button>
                      {paymentMethod !== "cash" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onChangeBillingOption(addon.id, "included_in_finance");
                          }}
                          className={`px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors ${
                            billingOption === "included_in_finance"
                              ? "bg-primary-600 border-primary-600 text-white"
                              : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"
                          }`}
                        >
                          รวมในยอดจัด
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onChangeBillingOption(addon.id, "free_gift");
                        }}
                        className={`px-2.5 py-1 rounded-md border text-xs font-semibold transition-colors ${
                          billingOption === "free_gift"
                            ? "bg-primary-600 border-primary-600 text-white"
                            : "bg-white border-gray-200 text-gray-600 hover:bg-gray-50"
                        }`}
                      >
                        แถมฟรี (ส่วนลด)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {selected.length > 0 && (
        <div className="mt-4 p-3 bg-gray-50 rounded-lg border border-gray-200 text-xs space-y-1.5">
          <div className="flex justify-between font-semibold text-gray-700">
            <span>มูลค่ารวม:</span>
            <span className="text-sm font-bold text-gray-900">{formatPrice(totalAddonsPrice)}</span>
          </div>
          {paySeparatelyTotal > 0 && (
            <div className="flex justify-between text-gray-500">
              <span>จ่ายแยก:</span>
              <span>{formatPrice(paySeparatelyTotal)}</span>
            </div>
          )}
          {includedInFinanceTotal > 0 && (
            <div className="flex justify-between text-gray-500">
              <span>รวมในยอดจัด:</span>
              <span>{formatPrice(includedInFinanceTotal)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Step 5 — Confirm ─────────────────────────────────────────────────────────

function chosenAddons(addons: Addon[], ids: string[], options: Record<string, BillingOption>) {
  return addons
    .filter((a) => ids.includes(a.id))
    .map((a) => ({ ...a, option: options[a.id] ?? ("pay_separately" as BillingOption) }));
}

/** What the customer hands over on the day: the price or down payment, and add-ons paid separately */
function collectToday(
  pricing: PricingForm,
  addons: Addon[],
  ids: string[],
  options: Record<string, BillingOption>
): number {
  const separately = chosenAddons(addons, ids, options).filter((a) => a.option === "pay_separately");
  return round2(pricingFigures(pricing).down + sumMoney(separately, (a) => a.price));
}

/** Whether money this user records needs no one else to approve it. */
function useApprovesOwn(): boolean {
  const { hasAction } = useAuth();
  return hasAction("payments", "approve_payment") && hasAction("payments", "approve_own");
}

function StepConfirm({
  invoiceCustomer,
  buyerCustomer,
  motorcycle,
  pricing,
  addons,
  addonIds,
  addonBillingOptions,
}: {
  invoiceCustomer: Customer;
  buyerCustomer: Customer | null;
  motorcycle: Motorcycle;
  pricing: PricingForm;
  addons: Addon[];
  addonIds: string[];
  addonBillingOptions: Record<string, BillingOption>;
}) {
  const approvesOwn = useApprovesOwn();
  const {
    total: totalPrice,
    discount: discountAmount,
    net: netPrice,
    down: downPayment,
    financed,
  } = pricingFigures(pricing);
  const isCash = pricing.payment_method === "cash";
  const chosen = chosenAddons(addons, addonIds, addonBillingOptions);
  const totalFinanceAmount = round2(
    financed + sumMoney(chosen.filter((a) => a.option === "included_in_finance"), (a) => a.price)
  );

  return (
    <div>
      <h3 className="text-sm font-semibold text-gray-900 mb-3">ยืนยันรายการขาย</h3>

      {pricing.payment_method === "cash" && (
        <div className="mb-3 flex items-center gap-2 rounded-lg bg-green-50 border border-green-200 px-3 py-2.5">
          <span className="text-green-600 text-sm">✓</span>
          <p className="text-sm text-green-700">
            รายการขายเงินสดนี้จะมีสถานะ <strong>เสร็จสิ้น</strong> ทันที
            {!approvesOwn && " ส่วนเงินค่ารถจะรอผู้มีสิทธิ์คนอื่นอนุมัติ แล้วระบบจึงออกใบกำกับภาษี"}
          </p>
        </div>
      )}

      <div className="bg-gray-50 rounded-lg border border-gray-200 divide-y divide-gray-200">
        {/* Invoice Customer */}
        <div className="px-4 py-3">
          <p className="text-xs text-gray-500 mb-1">ผู้รับใบกำกับ</p>
          <div className="flex items-center gap-2">
            <p className="text-sm font-medium text-gray-900">{invoiceCustomer.name}</p>
            {invoiceCustomer.type && <CustomerTypeBadge type={invoiceCustomer.type} />}
          </div>
          <p className="text-xs text-gray-500 mt-0.5">{invoiceCustomer.phone}</p>
        </div>

        {/* Buyer Customer (only shown when applicable) */}
        {buyerCustomer && buyerCustomer.id !== invoiceCustomer.id && (
          <div className="px-4 py-3">
            <p className="text-xs text-gray-500 mb-1">ผู้เช่าซื้อ</p>
            <div className="flex items-center gap-2">
              <p className="text-sm font-medium text-gray-900">{buyerCustomer.name}</p>
              {buyerCustomer.type && <CustomerTypeBadge type={buyerCustomer.type} />}
            </div>
            <p className="text-xs text-gray-500 mt-0.5">{buyerCustomer.phone}</p>
          </div>
        )}

        {/* Motorcycle */}
        <div className="px-4 py-3">
          <p className="text-xs text-gray-500 mb-0.5">รถจักรยานยนต์</p>
          <p className="text-sm font-medium text-gray-900">
            {motorcycle.brand} {motorcycle.model} {motorcycle.year}
          </p>
          <p className="text-xs text-gray-500">
            {motorcycle.color} · {motorcycle.chassisNumber}
          </p>
        </div>

        {/* Pricing summary */}
        <div className="px-4 py-3 space-y-1 text-sm">
          <div className="flex justify-between">
            <span className="text-gray-500">วิธีชำระเงิน</span>
            <span className="font-medium">{TH.paymentMethod[pricing.payment_method]}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-gray-500">ราคารวม</span>
            <span className="font-medium">{formatPrice(totalPrice)}</span>
          </div>
          {discountAmount > 0 && (
            <>
              <div className="flex justify-between">
                <span className="text-gray-500">ส่วนลด</span>
                <span className="font-medium text-green-700">-{formatPrice(discountAmount)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-gray-500">ราคาหลังหักส่วนลด</span>
                <span className="font-semibold">{formatPrice(netPrice)}</span>
              </div>
            </>
          )}
          {!isCash && (
            <div className="flex justify-between">
              <span className="text-gray-500">เงินดาวน์</span>
              <span className="font-medium">{formatPrice(downPayment)}</span>
            </div>
          )}
          {!isCash && totalFinanceAmount > 0 && (
            <div className="flex justify-between">
              <span className="text-gray-500">{financedLabel(pricing.payment_method)}</span>
              <span className="font-medium">{formatPrice(totalFinanceAmount)}</span>
            </div>
          )}
          {pricing.payment_method === "finance_company" && (
            <>
              <div className="flex justify-between">
                <span className="text-gray-500">บริษัทไฟแนนซ์</span>
                <span className="font-medium">{pricing.finance_company_name}</span>
              </div>
              {pricing.commission_amount && parseFloat(pricing.commission_amount) > 0 && (
                <div className="flex justify-between">
                  <span className="text-gray-500">ค่าคอมมิชชั่น</span>
                  <span className="font-medium">{formatPrice(parseFloat(pricing.commission_amount))}</span>
                </div>
              )}
              {pricing.finance_reference_number && (
                <div className="flex justify-between">
                  <span className="text-gray-500">เลขอ้างอิงไฟแนนซ์</span>
                  <span className="font-medium">{pricing.finance_reference_number}</span>
                </div>
              )}
            </>
          )}
          {pricing.notes && (
            <div className="flex justify-between">
              <span className="text-gray-500">หมายเหตุ</span>
              <span className="font-medium text-right max-w-[60%]">{pricing.notes}</span>
            </div>
          )}
        </div>

        {/* Add-ons */}
        {chosen.length > 0 && (
          <div className="px-4 py-3 space-y-1 text-sm">
            <p className="text-xs text-gray-500">บริการเสริม {chosen.length} รายการ</p>
            {chosen.map((a) => (
              <div key={a.id} className="flex justify-between gap-3">
                <span className="text-gray-700">
                  {a.name} <span className="text-xs text-gray-500">({BILLING_LABELS[a.option]})</span>
                </span>
                <span className="font-medium shrink-0">
                  {formatPrice(a.option === "free_gift" ? 0 : a.price)}
                </span>
              </div>
            ))}
          </div>
        )}

        {/* Money to take from the customer */}
        <div className="px-4 py-3 flex justify-between items-center text-sm bg-primary-50">
          <span className="font-semibold text-gray-900">เก็บวันนี้</span>
          <span className="text-base font-bold text-primary-700">
            {formatPrice(collectToday(pricing, addons, addonIds, addonBillingOptions))}
          </span>
        </div>
      </div>
    </div>
  );
}

// ─── New Sale Modal Form ──────────────────────────────────────────────────────

const INITIAL_PRICING: PricingForm = {
  payment_method: "cash",
  total_price: "",
  discount_amount: "",
  down_payment: "",
  notes: "",
  finance_company_name: "",
  commission_amount: "",
  financial_institution_id: "",
  finance_reference_number: "",
};

interface NewSaleFormProps {
  onSuccess: (saleId: string) => void;
  onCancel: () => void;
  prefilledCustomerId?: string;
}

function NewSaleForm({ onSuccess, onCancel, prefilledCustomerId }: NewSaleFormProps) {
  const [step, setStep] = useState(1);
  const [customer, setCustomer] = useState<Customer | null>(null); // invoice customer
  const [buyerCustomer, setBuyerCustomer] = useState<Customer | null>(null);
  const [motorcycle, setMotorcycle] = useState<Motorcycle | null>(null);
  const [pricing, setPricing] = useState<PricingForm>(INITIAL_PRICING);
  const [addonIds, setAddonIds] = useState<string[]>([]);
  const [addonBillingOptions, setAddonBillingOptions] = useState<Record<string, BillingOption>>({});
  const [addons, setAddons] = useState<Addon[]>([]);
  const [addonsLoading, setAddonsLoading] = useState(false);
  const [addonsError, setAddonsError] = useState<string | null>(null);
  const [pricingErrors, setPricingErrors] = useState<Partial<PricingForm>>({});
  const [buyerCustomerError, setBuyerCustomerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const approvesOwn = useApprovesOwn();
  const [createdSale, setCreatedSale] = useState<SaleWithInstallments | null>(null);
  const summaryShown = useSummaryShown(step === 5);

  useEffect(() => {
    setAddonsLoading(true);
    apiFetch<{ data: Addon[] }>("/addons")
      .then((res) => setAddons(res.data.filter((a) => a.active)))
      .catch((err) => setAddonsError(loadError(err, "สินค้าและบริการเสริม", "ดูคลังสินค้า")))
      .finally(() => setAddonsLoading(false));
  }, []);

  // Pre-fill customer when navigated from customer detail page
  useEffect(() => {
    if (prefilledCustomerId && !customer) {
      apiFetch<{ data: Customer }>(`/customers/${prefilledCustomerId}`)
        .then((res) => {
          setCustomer(res.data);
          setStep(2);
        })
        .catch(() => {});
    }
  }, [prefilledCustomerId, customer]);

  // Another bike brings its own price; the same one again keeps what was agreed
  function selectMotorcycle(next: Motorcycle) {
    if (next.id !== motorcycle?.id) {
      setPricing((prev) => ({
        ...prev,
        total_price: String(next.sellingPrice),
        discount_amount: "",
        down_payment: defaultDownPayment(next.sellingPrice),
      }));
      setPricingErrors({});
    }
    setMotorcycle(next);
  }

  function changePricing(next: PricingForm) {
    if (next.payment_method === "cash" && pricing.payment_method !== "cash") {
      // Nothing is financed in a cash sale, so nothing can be billed with it
      setAddonBillingOptions((prev) =>
        Object.fromEntries(
          Object.entries(prev).map(([id, option]) => [
            id,
            option === "included_in_finance" ? "pay_separately" : option,
          ])
        )
      );
    }
    setPricing(next);
  }

  function toggleAddon(id: string) {
    setAddonIds((prev) => {
      const isSelected = prev.includes(id);
      if (isSelected) {
        setAddonBillingOptions((prevOptions) => {
          const next = { ...prevOptions };
          delete next[id];
          return next;
        });
        return prev.filter((x) => x !== id);
      } else {
        setAddonBillingOptions((prevOptions) => ({
          ...prevOptions,
          [id]: "pay_separately",
        }));
        return [...prev, id];
      }
    });
  }

  function validatePricing(): boolean {
    const errors: Partial<PricingForm> = {};
    const totalPrice = parseFloat(pricing.total_price);
    if (!pricing.total_price || isNaN(totalPrice) || totalPrice <= 0) {
      errors.total_price = "กรุณากรอกราคารวมที่ถูกต้อง";
    }
    const downPayment = parseFloat(pricing.down_payment);
    if (
      pricing.payment_method !== "cash" &&
      pricing.down_payment !== "" &&
      (isNaN(downPayment) || downPayment < 0)
    ) {
      errors.down_payment = "กรุณากรอกเงินดาวน์ที่ถูกต้อง";
    }
    const discountVal = parseFloat(pricing.discount_amount);
    if (pricing.discount_amount !== "" && (isNaN(discountVal) || discountVal < 0)) {
      errors.discount_amount = "กรุณากรอกส่วนลดที่ถูกต้อง";
    } else if (!isNaN(discountVal) && !isNaN(totalPrice) && discountVal >= totalPrice) {
      errors.discount_amount = "ส่วนลดต้องน้อยกว่าราคารวม";
    }

    if (pricing.payment_method === "finance_company") {
      if (!pricing.finance_company_name?.trim()) {
        errors.finance_company_name = "กรุณากรอกชื่อบริษัทไฟแนนซ์";
      }
      const commission = parseFloat(pricing.commission_amount || "0");
      if (pricing.commission_amount !== "" && (isNaN(commission) || commission < 0)) {
        errors.commission_amount = "กรุณากรอกค่าคอมมิชชั่นที่ถูกต้อง";
      }
    }

    setPricingErrors(errors);

    // Buyer customer required when invoice customer is a finance company
    const requiresBuyer = customer?.type === "finance";
    if (requiresBuyer && !buyerCustomer) {
      setBuyerCustomerError("กรุณาเลือกผู้ซื้อจริง");
      return false;
    }
    setBuyerCustomerError(null);

    return Object.keys(errors).length === 0;
  }

  function handleNext() {
    if (step === 3 && !validatePricing()) return;
    setStep((s) => s + 1);
  }

  async function handleSubmit(e?: FormEvent) {
    e?.preventDefault();
    // Only the explicit confirm button on the final step may create the sale
    if (step !== 5 || !summaryShown || submitting) return;
    if (!customer || !motorcycle) return;

    const { total, discount, net, down } = pricingFigures(pricing);
    const methodLabel = TH.paymentMethod[pricing.payment_method] ?? pricing.payment_method;
    const confirmed = await confirm({
      title: "ยืนยันการสร้างรายการขาย?",
      text: `${customer.name} · ${motorcycle.brand} ${motorcycle.model} · ${methodLabel} · ราคาสุทธิ ${formatPrice(net)} · เก็บวันนี้ ${formatPrice(collectToday(pricing, addons, addonIds, addonBillingOptions))}`,
      confirmText: "ยืนยันสร้างรายการขาย",
      cancelText: "ยกเลิก",
      icon: "question",
    });
    if (!confirmed) return;

    setSubmitting(true);
    setSubmitError(null);

    try {
      const body: Record<string, unknown> = {
        invoice_customer_id: customer.id,
        motorcycle_id: motorcycle.id,
        total_price: total,
        discount_amount: discount,
        payment_method: pricing.payment_method,
      };
      if (pricing.payment_method !== "cash") body.down_payment = down;
      if (buyerCustomer) {
        body.buyer_customer_id = buyerCustomer.id;
      }
      if (pricing.payment_method === "finance_company") {
        body.finance_company_name = pricing.finance_company_name;
        if (pricing.commission_amount) {
          body.commission_amount = parseFloat(pricing.commission_amount);
        }
        if (pricing.financial_institution_id) {
          body.financial_institution_id = pricing.financial_institution_id;
        }
        if (pricing.finance_reference_number) {
          body.finance_reference_number = pricing.finance_reference_number;
        }
      }
      if (addonIds.length > 0) {
        body.addons = addonIds.map((id) => ({
          id,
          billing_option: addonBillingOptions[id] || "pay_separately",
        }));
      }
      if (pricing.notes.trim()) body.notes = pricing.notes.trim();

      const res = await apiFetch<{ data: SaleWithInstallments }>("/sales", {
        method: "POST",
        body: JSON.stringify(body),
      });
      toastSuccess("สร้างรายการขายสำเร็จ");
      setCreatedSale(res.data);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "ไม่สามารถสร้างรายการขายได้";
      setSubmitError(msg);
      alertError(msg);
      setSubmitting(false);
    }
  }

  const requiresBuyerCustomer = customer?.type === "finance";
  const canAdvance =
    (step === 1 && customer !== null) ||
    (step === 2 && motorcycle !== null) ||
    (step === 3 &&
      (!requiresBuyerCustomer || buyerCustomer !== null) &&
      !pricingFigures(pricing).downTooHigh) ||
    step === 4;

  const handleKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if (e.key === "Enter" && (e.target as HTMLElement).tagName === "INPUT") {
      e.preventDefault();
    }
  };

  if (createdSale) {
    const totalPrice = createdSale.totalPrice || 0;
    const successDiscount = Number((createdSale as unknown as { discountAmount?: number }).discountAmount) || 0;
    const financeAmount = createdSale.financeAmount || 0;
    const isCash = pricing.payment_method === "cash";
    const { net, down } = pricingFigures(pricing);
    // The parts of collectToday(), and which of them are not recorded as received yet
    const todayParts = [
      ...(isCash
        ? [
            createdSale.cashApproved === false
              ? { key: "bike", label: "ค่ารถ", amount: net, waiting: true, state: "รออนุมัติ" }
              : { key: "bike", label: "ค่ารถ", amount: net, waiting: false, state: "บันทึกรับแล้ว ออกใบกำกับแล้ว" },
          ]
        : down > 0
          ? [{ key: "down", label: "เงินดาวน์", amount: down, waiting: true, state: "รอรับเงิน" }]
          : []),
      ...chosenAddons(addons, addonIds, addonBillingOptions)
        .filter((a) => a.option === "pay_separately")
        .map((a) => ({ key: a.id, label: a.name, amount: toNum(a.price), waiting: true, state: "จ่ายแยก รอรับเงิน" })),
    ];

    return (
      <div className="text-center py-6">
        <div className="w-16 h-16 bg-green-50 border-2 border-green-200 text-green-600 rounded-full flex items-center justify-center mx-auto mb-4 text-3xl font-bold animate-bounce">
          ✓
        </div>
        <h3 className="text-lg font-bold text-gray-900 mb-1">
          สร้างรายการขายสำเร็จ!
        </h3>
        <p className="text-sm text-gray-500 mb-6">
          รายการขายนี้ได้รับการบันทึกเรียบร้อยแล้ว
        </p>

        <div className="bg-gray-50 rounded-xl border border-gray-200 divide-y divide-gray-200 text-left max-w-md mx-auto mb-6 text-sm">
          <div className="px-4 py-3 flex justify-between">
            <span className="text-gray-500">รหัสอ้างอิง</span>
            <span className="font-mono text-xs text-gray-900 bg-gray-100 px-1 py-0.5 rounded">{createdSale.id}</span>
          </div>
          <div className="px-4 py-3 flex justify-between">
            <span className="text-gray-500">ลูกค้า</span>
            <span className="font-medium text-gray-900">{customer?.name}</span>
          </div>
          {buyerCustomer && buyerCustomer.id !== customer?.id && (
            <div className="px-4 py-3 flex justify-between">
              <span className="text-gray-500">ผู้เช่าซื้อ</span>
              <span className="font-medium text-gray-900">{buyerCustomer.name}</span>
            </div>
          )}
          <div className="px-4 py-3 flex justify-between">
            <span className="text-gray-500">รถจักรยานยนต์</span>
            <span className="font-medium text-gray-900">{motorcycle?.brand} {motorcycle?.model}</span>
          </div>
          <div className="px-4 py-3 flex justify-between">
            <span className="text-gray-500">รูปแบบการชำระ</span>
            <span className="font-medium text-gray-900">{TH.paymentMethod[pricing.payment_method] ?? pricing.payment_method}</span>
          </div>
          <div className="px-4 py-3 flex justify-between">
            <span className="text-gray-500">ราคารวม</span>
            <span className="font-semibold text-gray-900">{formatPrice(totalPrice)}</span>
          </div>
          {successDiscount > 0 && (
            <div className="px-4 py-3 flex justify-between">
              <span className="text-gray-500">ส่วนลด</span>
              <span className="font-medium text-green-700">-{formatPrice(successDiscount)}</span>
            </div>
          )}
          {!isCash && (
            <div className="px-4 py-3 flex justify-between">
              <span className="text-gray-500">{financedLabel(pricing.payment_method)}</span>
              <span className="font-semibold text-primary-700">{formatPrice(financeAmount)}</span>
            </div>
          )}
          {todayParts.map((part) => (
            <div key={part.key} className="px-4 py-3 flex justify-between gap-3">
              <span className="text-gray-500">
                {part.label}
                <span className={`block text-xs ${part.waiting ? "text-amber-700" : "text-green-700"}`}>{part.state}</span>
              </span>
              <span className="font-medium text-gray-900 shrink-0">{formatPrice(part.amount)}</span>
            </div>
          ))}
          <div className="px-4 py-3 flex justify-between items-center bg-primary-50 rounded-b-xl">
            <span className="font-semibold text-gray-900">เก็บเงินวันนี้</span>
            <span className="text-base font-bold text-primary-700">
              {formatPrice(collectToday(pricing, addons, addonIds, addonBillingOptions))}
            </span>
          </div>
        </div>
        {todayParts.some((part) => part.waiting) && (
          <p className="text-xs text-gray-600 max-w-md mx-auto -mt-3 mb-6">
            รายการที่รอถูกบันทึกเป็น &quot;รออนุมัติ&quot; แล้ว เมื่อรับเงินจริงให้
            {approvesOwn ? "กดอนุมัติ" : "ผู้มีสิทธิ์คนอื่นกดอนุมัติ"}ที่หน้ารับชำระ ระบบจึงจะออกใบกำกับภาษี
          </p>
        )}

        <div className="flex flex-col sm:flex-row gap-3 justify-center max-w-md mx-auto mt-6">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors flex-1"
          >
            ปิดหน้าต่างนี้
          </button>
          <button
            type="button"
            onClick={() => onSuccess(createdSale.id)}
            className="px-4 py-2 text-sm font-medium text-white bg-primary-600 rounded-lg hover:bg-primary-700 transition-colors flex-1 shadow-sm"
          >
            ไปหน้ารายละเอียดการขาย
          </button>
        </div>
      </div>
    );
  }

  return (
    <form onSubmit={(e) => e.preventDefault()} onKeyDown={handleKeyDown}>
      <StepIndicator current={step} />

      {step === 1 && <StepCustomer selected={customer} onSelect={setCustomer} />}
      {step === 2 && <StepMotorcycle selected={motorcycle} onSelect={selectMotorcycle} />}
      {step === 3 && motorcycle && (
        <StepPricing
          motorcycle={motorcycle}
          form={pricing}
          onChange={changePricing}
          errors={pricingErrors}
          invoiceCustomer={customer}
          buyerCustomer={buyerCustomer}
          onBuyerCustomerChange={setBuyerCustomer}
          buyerCustomerError={buyerCustomerError}
        />
      )}
      {step === 4 && (
        <StepAddons
          addons={addons}
          loading={addonsLoading}
          error={addonsError}
          selected={addonIds}
          onToggle={toggleAddon}
          billingOptions={addonBillingOptions}
          onChangeBillingOption={(id, option) =>
            setAddonBillingOptions((prev) => ({ ...prev, [id]: option }))
          }
          paymentMethod={pricing.payment_method}
        />
      )}
      {step === 5 && customer && motorcycle && (
        <StepConfirm
          invoiceCustomer={customer}
          buyerCustomer={buyerCustomer}
          motorcycle={motorcycle}
          pricing={pricing}
          addons={addons}
          addonIds={addonIds}
          addonBillingOptions={addonBillingOptions}
        />
      )}

      {submitError && (
        <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {submitError}
        </div>
      )}

      {/* Navigation */}
      <div className="flex gap-2 mt-5 pt-4 border-t border-gray-100">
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

        {step < 5 ? (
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
            onClick={() => handleSubmit()}
            disabled={submitting || !summaryShown}
            className="flex-1 px-5 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors"
          >
            {submitting ? "กำลังสร้างรายการขาย…" : "ยืนยันสร้างรายการขาย"}
          </button>
        )}
      </div>
    </form>
  );
}

// ─── Sales Page ───────────────────────────────────────────────────────────────

type SaleRow = Sale & {
  customer: Pick<Customer, "id" | "name" | "phone">;
  motorcycle: Motorcycle;
  discountAmount?: number | string;
};

function SalesPageInner() {
  const { hasAction } = useAuth();
  const canEdit = hasAction("sales", "edit");
  const router = useRouter();
  const searchParams = useSearchParams();
  const openNew = searchParams.get("open") === "new";
  const prefilledCustomerId = searchParams.get("customer_id") ?? undefined;

  const [sales, setSales] = useState<SaleRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [statusFilter, setStatusFilter] = useState("");
  const [methodFilter, setMethodFilter] = useState("");
  const [searchText, setSearchText] = useState("");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showNewModal, setShowNewModal] = useState(false);

  // Auto-open modal when arriving via ?open=new
  useEffect(() => {
    if (openNew) setShowNewModal(true);
  }, [openNew]);

  const latestRequest = useRef(0);
  const fetchSales = useCallback(async () => {
    const request = ++latestRequest.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
      if (statusFilter) params.set("status", statusFilter);
      if (methodFilter) params.set("payment_method", methodFilter);
      if (query) params.set("q", query);
      const res = await apiFetch<PaginatedResponse<SaleRow>>(`/sales?${params}`);
      // A slow answer to an earlier search must not replace a newer one
      if (request !== latestRequest.current) return;
      setSales(res.data);
      setTotal(res.total);
    } catch (err) {
      if (request !== latestRequest.current) return;
      setError(err instanceof Error ? err.message : "ไม่สามารถโหลดรายการขายได้");
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  }, [page, statusFilter, methodFilter, query]);

  useEffect(() => {
    fetchSales();
  }, [fetchSales]);

  // Search once typing pauses
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = searchText.trim();
      if (next === query) return;
      setQuery(next);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchText, query]);

  function handleStatusFilter(value: string) {
    setStatusFilter(value);
    setPage(1);
  }

  function handleMethodFilter(value: string) {
    setMethodFilter(value);
    setPage(1);
  }

  function handleSaleSuccess(saleId: string) {
    setShowNewModal(false);
    router.push(`/sales/${saleId}`);
  }

  function handleCancelModal() {
    setShowNewModal(false);
    fetchSales();
  }

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <DashboardLayout>
      <div className="px-8 py-6">
        {/* Header */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">รายการขาย</h1>
            <p className="text-sm text-gray-500 mt-1">
              ทั้งหมด {total} รายการ
            </p>
          </div>
          {canEdit && (
            <button
              onClick={() => setShowNewModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50 transition-colors shadow-sm"
            >
              <span>+</span> สร้างรายการขาย
            </button>
          )}
        </div>

        {/* Payment method tabs (สไตล์เดียวกับหน้า /inventory) */}
        <div className="flex border-b border-gray-200 mb-6">
          {METHOD_TABS.map((tab) => (
            <button
              key={tab.value}
              onClick={() => handleMethodFilter(tab.value)}
              className={`px-4 py-2 border-b-2 font-medium text-sm transition-colors ${
                methodFilter === tab.value
                  ? "border-primary-600 text-primary-600"
                  : "border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 mb-6">
          {/* Status Sub-tabs (Pills — สไตล์เดียวกับหน้า /inventory) */}
          <div className="flex bg-gray-100 p-1 rounded-lg self-start w-fit">
            {[...STATUS_OPTIONS.filter((o) => o.value !== ""), { value: "", label: "ทั้งหมด" }].map((opt) => (
              <button
                key={opt.value}
                onClick={() => handleStatusFilter(opt.value)}
                className={`px-4 py-1.5 text-xs font-semibold rounded-md transition-colors ${
                  statusFilter === opt.value
                    ? "bg-white text-gray-900 shadow-sm"
                    : "text-gray-500 hover:text-gray-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="ค้นหาชื่อลูกค้า เบอร์โทร เลขตัวถัง เลขเครื่อง…"
            aria-label="ค้นหารายการขาย"
            className="flex-1 min-w-[16rem] max-w-md rounded-lg border border-gray-300 px-3 py-2 text-sm placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500"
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
                  <th className="text-left px-5 py-3 font-medium text-gray-500">วันที่ขาย</th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">ลูกค้า</th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">รถจักรยานยนต์</th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">วิธีชำระ</th>
                  <th className="text-right px-5 py-3 font-medium text-gray-500">ราคารวม</th>
                  <th className="text-right px-5 py-3 font-medium text-gray-500">เงินดาวน์</th>
                  <th className="text-right px-5 py-3 font-medium text-gray-500">ยอดผ่อน/จัดไฟแนนซ์</th>
                  <th className="text-left px-5 py-3 font-medium text-gray-500">สถานะ</th>
                  <th className="px-5 py-3" />
                </tr>
              </thead>
              <tbody>
                {loading ? (
                  Array.from({ length: 8 }).map((_, i) => (
                    <tr key={i} className="border-b border-gray-50">
                      {Array.from({ length: 9 }).map((__, j) => (
                        <td key={j} className="px-5 py-3">
                          <div className="h-4 bg-gray-100 rounded animate-pulse" />
                        </td>
                      ))}
                    </tr>
                  ))
                ) : sales.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-5 py-12 text-center text-sm text-gray-400">
                      ไม่พบรายการขาย{" "}
                      {canEdit && (
                        <button
                          onClick={() => setShowNewModal(true)}
                          className="text-primary-600 hover:underline"
                        >
                          สร้างรายการใหม่?
                        </button>
                      )}
                    </td>
                  </tr>
                ) : (
                  sales.map((sale) => (
                    <tr
                      key={sale.id}
                      className="border-b border-gray-50 hover:bg-gray-50 transition-colors"
                    >
                      <td className="px-5 py-3 text-gray-600">{formatDate(sale.saleDate)}</td>
                      <td className="px-5 py-3">
                        <p className="font-medium text-gray-900">{sale.customer.name}</p>
                        <p className="text-xs text-gray-500">{sale.customer.phone}</p>
                      </td>
                      <td className="px-5 py-3">
                        <p className="text-gray-900">
                          {sale.motorcycle.brand} {sale.motorcycle.model}
                        </p>
                        <p className="text-xs text-gray-500 font-mono">{sale.motorcycle.chassisNumber}</p>
                      </td>
                      <td className="px-5 py-3 text-gray-600">
                        {TH.paymentMethod[sale.paymentMethod] ?? sale.paymentMethod}
                      </td>
                      <td className="px-5 py-3 text-right font-medium text-gray-900">
                        {formatPrice(sale.totalPrice)}
                        {toNum(sale.discountAmount) > 0 && (
                          <p className="text-xs font-normal text-gray-500">ส่วนลด {formatPrice(sale.discountAmount)}</p>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right text-gray-600">
                        {sale.paymentMethod === "cash" ? "—" : formatPrice(sale.downPayment)}
                      </td>
                      <td className="px-5 py-3 text-right text-gray-600">
                        {sale.paymentMethod !== "cash" && toNum(sale.financeAmount) > 0
                          ? formatPrice(sale.financeAmount)
                          : "—"}
                      </td>
                      <td className="px-5 py-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${
                            SALE_STATUS_STYLES[sale.status] ?? "bg-gray-100 text-gray-500"
                          }`}
                        >
                          {TH.saleStatus[sale.status] ?? sale.status}
                        </span>
                      </td>
                      <td className="px-5 py-3 text-right">
                        <Link
                          href={`/sales/${sale.id}`}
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

      {/* New Sale Modal */}
      <FormModal
        open={showNewModal && canEdit}
        onClose={handleCancelModal}
        title="สร้างรายการขาย"
        maxWidth="max-w-2xl"
      >
        <NewSaleForm
          onSuccess={handleSaleSuccess}
          onCancel={handleCancelModal}
          prefilledCustomerId={prefilledCustomerId}
        />
      </FormModal>
    </DashboardLayout>
  );
}

export default function SalesPage() {
  return (
    <Suspense>
      <SalesPageInner />
    </Suspense>
  );
}
