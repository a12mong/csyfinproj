"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { Addon, Customer, FinancialInstitution, Motorcycle, PaginatedResponse, Sale } from "@csyfinproj/shared";
import { BikeText } from "@/components/Bike";
import FormModal from "@/components/FormModal";
import { CASH, slipMissing, slipOf, type MoneyHow } from "@/components/MoneyChannel";
import { ReceiptLink } from "@/components/ReceiptAction";
import { Segments } from "@/components/Tabs";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch, postWithSlip } from "@/lib/api";
import { bikeText } from "@/lib/bike";
import { formatDate, formatPrice, round2, toNum } from "@/lib/format";
import { printUrl, type BillsResponse, type Deposit, type DepositsResponse, type ReceiptRef, type WholesaleBill } from "@/lib/sales";
import { alertInfo, confirm } from "@/lib/swal";
import { KINDS, saleFigures, wholesaleFigures, type ChosenAddon, type Prices, type SaleKind } from "./figures";
import { BikeChecklist, BikeSelect, CustomerSelect, Field, INPUT } from "./pickers";
import { SingleSale, SingleTotals, type Finance } from "./SingleSale";
import { BillLines, CreditDays, WholesaleTotals, type BikeLine } from "./Wholesale";

export interface SalePreset {
  kind?: SaleKind;
  customerId?: string;
  /** Sell to who left this deposit, with the motorcycle it holds */
  depositId?: string;
}

type Party = Pick<Customer, "id" | "name" | "phone">;

const NO_PRICES: Prices = { price: "", discount: "", down: "", commission: "", transferFee: "" };

const PRIMARY =
  "rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50";
const SECONDARY =
  "rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50";

/** What was saved, for the last page of the window */
type Saved =
  | { kind: Exclude<SaleKind, "wholesale">; sale: Sale & { cashApproved?: boolean | null }; receipt: ReceiptRef | null; today: number }
  | { kind: "wholesale"; bill: WholesaleBill; receipt: ReceiptRef | null };

/** A new sale of any kind on one page, with its totals beside it. */
export default function SaleModal({ preset, onClose, onSaved }: { preset: SalePreset; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<SaleKind>(preset.kind ?? "cash");
  const [customer, setCustomer] = useState<Party | null>(null);
  const [deposits, setDeposits] = useState<Deposit[]>([]);
  /** Deposits taken out again; all others of the customer are used */
  const [keptDeposits, setKeptDeposits] = useState<string[]>([]);
  /** Nobody can tell whether the customer has any: said, or the full price would be collected */
  const [depositsFailed, setDepositsFailed] = useState(false);
  const [how, setHow] = useState<MoneyHow>(CASH);
  const [notes, setNotes] = useState("");

  const [bike, setBike] = useState<Motorcycle | null>(null);
  const [prices, setPrices] = useState<Prices>(NO_PRICES);
  const [finance, setFinance] = useState<Finance>({ company: "", reference: "", commission: "awaited" });
  const [addons, setAddons] = useState<ChosenAddon[]>([]);

  const [lines, setLines] = useState<BikeLine[]>([]);
  const [credit, setCredit] = useState("");
  const [paidNow, setPaidNow] = useState("");
  const [pane, setPane] = useState<"bikes" | "bill">("bikes");

  const [catalog, setCatalog] = useState<Addon[] | null>(null);
  const [companies, setCompanies] = useState<string[]>([]);
  const [institutions, setInstitutions] = useState<FinancialInstitution[]>([]);
  const [standardCredit, setStandardCredit] = useState<number | null>(null);

  const [saving, setSaving] = useState(false);
  /** Someone pressed save: what is still missing stays on screen until it is filled in */
  const [tried, setTried] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved | null>(null);

  // ── Lists to choose from ────────────────────────────────────────────────────

  useEffect(() => {
    const names = (rows: Array<{ name: string }>) =>
      setCompanies((before) => [...new Set([...before, ...rows.map((r) => r.name)])].sort((a, b) => a.localeCompare(b, "th")));
    apiFetch<{ data: Addon[] }>("/addons")
      .then((res) => setCatalog(res.data.filter((a) => a.active)))
      .catch(() => setCatalog([]));
    // Only names to pick from: without the right to read them the name is typed
    apiFetch<{ data: FinancialInstitution[] }>("/financial-institutions?active=true")
      .then((res) => {
        setInstitutions(res.data);
        names(res.data);
      })
      .catch(() => {});
    apiFetch<PaginatedResponse<Customer>>("/customers?type=finance&limit=100")
      .then((res) => names(res.data))
      .catch(() => {});
    apiFetch<BillsResponse>("/wholesale-bills?limit=1")
      .then((res) => {
        setStandardCredit(res.default_credit_days);
        setCredit((c) => c || String(res.default_credit_days));
      })
      .catch(() => {
        setStandardCredit(30);
        setCredit((c) => c || "30");
      });
  }, []);

  function selectBike(next: Motorcycle | null) {
    setBike(next);
    // Another motorcycle brings its own price; the same one again keeps what was agreed
    if (next && next.id !== bike?.id) setPrices((p) => ({ ...p, price: String(toNum(next.sellingPrice)), discount: "", down: "" }));
  }

  // ── The customer and what they left with the shop ───────────────────────────

  const shownFor = useRef<string | null>(null);
  async function selectCustomer(next: Party | null, forDeposit?: Deposit) {
    setCustomer(next);
    setDeposits([]);
    setKeptDeposits([]);
    setDepositsFailed(false);
    shownFor.current = next?.id ?? null;
    if (!next) return;
    let open: Deposit[] = [];
    try {
      open = (await apiFetch<DepositsResponse>(`/deposits?state=open&kind=booking&customer_id=${next.id}&limit=100`)).data;
    } catch {
      if (shownFor.current === next.id) setDepositsFailed(true);
      return;
    }
    if (shownFor.current !== next.id) return;
    // The deposit someone came from goes first
    setDeposits(forDeposit ? [...open.filter((d) => d.id === forDeposit.id), ...open.filter((d) => d.id !== forDeposit.id)] : open);
    const held = (forDeposit ?? open.find((d) => d.motorcycle))?.motorcycle;
    if (held && !bike && kind !== "wholesale") await takeHeld(held.id, next.id);
  }

  /** A motorcycle held by a deposit is not among those in stock: it comes from the deposit. */
  async function takeHeld(id: string, customerId = customer?.id) {
    try {
      const { data } = await apiFetch<{ data: Motorcycle }>(`/motorcycles/${id}`);
      if (shownFor.current !== customerId) return;
      if (kind === "wholesale") toggleBikes([data], true);
      else selectBike(data);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "โหลดข้อมูลรถที่จองไม่สำเร็จ");
    }
  }

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    if (preset.depositId) {
      apiFetch<{ data: Deposit }>(`/deposits/${preset.depositId}`)
        .then(({ data }) => selectCustomer(data.customer, data))
        .catch(() => {});
    } else if (preset.customerId) {
      apiFetch<{ data: Customer }>(`/customers/${preset.customerId}`)
        .then(({ data }) => selectCustomer(data))
        .catch(() => {});
    }
    // Only what the window was opened with
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeKind(next: SaleKind) {
    setKind(next);
    setTried(false);
    setSaveError(null);
    // Nothing is financed in a cash sale, so nothing can be billed with it
    if (next === "cash") setAddons((all) => all.map((a) => (a.option === "included_in_finance" ? { ...a, option: "pay_separately" } : a)));
    if (next === "wholesale" && bike && lines.length === 0) setLines([{ id: bike.id, bike, price: "" }]);
  }

  function toggleBikes(bikes: Motorcycle[], on: boolean) {
    setLines((before) => {
      if (!on) return before.filter((l) => !bikes.some((b) => b.id === l.id));
      const added = bikes
        .filter((b) => !before.some((l) => l.id === b.id))
        .map((b) => {
          // One price for a model, as long as nobody typed another one
          const same = before.filter((l) => l.bike.model === b.model && l.bike.modelVersion === b.modelVersion);
          const price = same.length > 0 && same.every((l) => l.price === same[0]!.price) ? same[0]!.price : "";
          return { id: b.id, bike: b, price };
        });
      return [...before, ...added];
    });
  }

  // ── Figures ─────────────────────────────────────────────────────────────────

  const used = deposits.filter((d) => !keptDeposits.includes(d.id));
  const single = kind === "wholesale" ? null : saleFigures(kind, prices, addons, used, finance.commission);
  const bill = kind === "wholesale" ? wholesaleFigures(lines, used, paidNow) : null;
  const today = single?.today ?? bill!.today;
  const uses = (single ?? bill!).uses.filter((u) => u.amount > 0);

  function problem(): string | null {
    if (!customer) return kind === "wholesale" ? "กรุณาเลือกร้านที่ซื้อ" : "กรุณาเลือกลูกค้า";
    if (bill) {
      if (lines.length === 0) return "กรุณาเลือกรถอย่างน้อย 1 คัน";
      const unpriced = lines.filter((l) => toNum(l.price) <= 0).length;
      if (unpriced > 0) return `ยังไม่ได้ใส่ราคาส่งของรถ ${unpriced} คัน`;
      const days = Number(credit);
      if (credit.trim() === "" || !Number.isInteger(days) || days < 0 || days > 365) return "วันเครดิตต้องเป็นจำนวนเต็ม 0 ถึง 365 วัน";
      if (bill.left < 0) return "ยอดที่จ่ายวันนี้มากกว่ายอดของบิล";
    } else if (single) {
      if (!bike) return "กรุณาเลือกรถ";
      if (single.price <= 0) return "กรุณาใส่ราคารถ";
      if (single.net <= 0) return "ส่วนลดต้องน้อยกว่าราคารถ";
      if (kind !== "cash" && prices.down.trim() === "") return "กรุณาใส่เงินดาวน์ ถ้าไม่มีให้ใส่ 0";
      if (single.down > single.net) return "เงินดาวน์ต้องไม่เกินราคาหลังหักส่วนลด";
      if (kind === "finance_company" && !finance.company.trim()) return "กรุณาใส่ชื่อบริษัทไฟแนนซ์";
      if (kind === "finance_company" && finance.commission === "known" && single.commission <= 0) {
        return "กรุณาใส่ยอดค่าคอม ถ้ายังไม่ทราบให้เลือก รอทราบยอด";
      }
      if (Object.values(prices).some((v) => toNum(v) < 0)) return "จำนวนเงินต้องไม่ติดลบ";
    }
    if (today > 0 && slipMissing(how)) return "รับเงินโอนต้องแนบสลิป";
    return null;
  }

  // ── Saving ──────────────────────────────────────────────────────────────────

  async function save(issueReceipt: boolean) {
    if (saving) return;
    setTried(true);
    setSaveError(null);
    if (problem() || !customer) return;
    const ok = await confirm(
      bill
        ? {
            title: `ขายส่ง ${lines.length} คัน ${formatPrice(bill.total)}?`,
            text: `${customer.name} · เครดิต ${credit} วัน · ค้างชำระ ${formatPrice(bill.left)}`,
            confirmText: "บันทึกบิลขายส่ง",
          }
        : {
            title: `${KINDS[kind].label} ${formatPrice(single!.net)}?`,
            text: `${customer.name} · ${bikeText(bike!)} · เก็บจากลูกค้าวันนี้ ${formatPrice(today)}`,
            confirmText: "บันทึกการขาย",
          }
    );
    if (!ok) return;

    setSaving(true);
    const common = {
      deposits: uses.map((u) => ({ id: u.deposit.id, amount: u.amount })),
      payment_channel: today > 0 ? how.channel : "cash",
      issue_receipt: issueReceipt,
      ...(notes.trim() && { notes: notes.trim() }),
    };
    const slip = today > 0 ? slipOf(how) : null;
    try {
      let warnings: string[] | undefined;
      if (kind === "wholesale") {
        const res = await postWithSlip<{ data: WholesaleBill; receipt?: ReceiptRef | null; warnings?: string[] }>(
          "/wholesale-bills",
          {
            ...common,
            customer_id: customer.id,
            motorcycles: lines.map((l) => ({ id: l.id, price: round2(toNum(l.price)) })),
            credit_days: Number(credit),
            paid_now: today,
          },
          slip
        );
        warnings = res.warnings;
        setSaved({ kind, bill: res.data, receipt: res.receipt ?? null });
      } else {
        const f = single!;
        const res = await postWithSlip<{ data: Sale & { cashApproved?: boolean | null; receipt: ReceiptRef | null }; warnings?: string[] }>(
          "/sales",
          {
            ...common,
            invoice_customer_id: customer.id,
            buyer_customer_id: customer.id,
            motorcycle_id: bike!.id,
            total_price: f.price,
            discount_amount: f.discount,
            payment_method: kind,
            ...(kind !== "cash" && { down_payment: f.down }),
            ...(kind === "finance_company" && {
              finance_company_name: finance.company.trim(),
              ...(f.commission > 0 && { commission_amount: f.commission }),
              commission_awaited: f.commissionAwaited,
              ...(finance.reference.trim() && { finance_reference_number: finance.reference.trim() }),
              financial_institution_id: institutions.find((i) => i.name === finance.company.trim())?.id,
            }),
            ...(addons.length > 0 && { addons: addons.map((a) => ({ id: a.id, billing_option: a.option })) }),
            ...(f.transferFee > 0 && { transfer_fee: f.transferFee }),
          },
          slip
        );
        warnings = res.warnings;
        setSaved({ kind, sale: res.data, receipt: res.data.receipt, today });
      }
      onSaved();
      if (warnings?.length) alertInfo("บันทึกแล้ว", warnings.join("\n"));
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  const asking = useRef(false);
  async function close() {
    if (saving || asking.current) return;
    if (!saved && (bike || lines.length > 0)) {
      asking.current = true;
      const leave = await confirm({
        title: "ปิดโดยไม่บันทึก?",
        text: "สิ่งที่เลือกและกรอกไว้จะหายไป",
        confirmText: "ปิดเลย",
        cancelText: "กลับไปทำต่อ",
        icon: "warning",
      });
      asking.current = false;
      if (!leave) return;
    }
    onClose();
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  if (saved) {
    return (
      <FormModal open onClose={onClose} title="บันทึกแล้ว" maxWidth="max-w-lg" fullOnPhone>
        <SavedSale saved={saved} customer={customer!} bike={bike} onClose={onClose} />
      </FormModal>
    );
  }

  const error = saveError ?? (tried ? problem() : null);
  const priced = (single?.net ?? bill!.total) > 0;
  /** Held for this customer and not in the sale yet */
  const held = deposits.flatMap(({ motorcycle: m }) =>
    m && (kind === "wholesale" ? !lines.some((l) => l.id === m.id) : bike?.id !== m.id) ? [m] : []
  );
  const depositTicks = depositsFailed ? (
    <p role="alert" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
      ตรวจไม่ได้ว่าลูกค้ามีมัดจำไว้หรือไม่{" "}
      <button type="button" onClick={() => selectCustomer(customer)} className="font-semibold underline">
        ลองใหม่
      </button>
    </p>
  ) : deposits.length > 0 && (
    <div className="space-y-2">
      {held.map((m) => (
        <button
          key={m.id}
          type="button"
          onClick={() => takeHeld(m.id)}
          className="flex w-full items-center justify-between gap-3 rounded-lg border border-primary-500 bg-primary-50 px-3 py-2.5 text-left"
        >
          <BikeText bike={m} />
          <span className="shrink-0 text-sm font-semibold text-primary-600">ใช้คันที่จองไว้</span>
        </button>
      ))}
      {deposits.map((d) => {
        const on = !keptDeposits.includes(d.id);
        const taken = uses.find((u) => u.deposit.id === d.id)?.amount ?? 0;
        return (
          <label
            key={d.id}
            className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 ${
              on ? "border-green-200 bg-green-50" : "border-gray-200 bg-white"
            }`}
          >
            <input
              type="checkbox"
              checked={on}
              onChange={() => setKeptDeposits((ids) => (on ? [...ids, d.id] : ids.filter((id) => id !== d.id)))}
              className="h-5 w-5 shrink-0 rounded border-gray-300 accent-primary-600"
            />
            <span className="min-w-0 text-sm">
              <span className={`block font-semibold ${on ? "text-green-800" : "text-gray-700"}`}>หักมัดจำจองรถ {formatPrice(d.balance)}</span>
              <span className="block text-xs text-gray-600">
                {d.deposit_number} รับไว้ {formatDate(d.created_at)}
                {d.pending > 0 && " · รออนุมัติ"}
              </span>
              {on && priced && taken < d.balance && (
                <span className="block text-xs text-amber-700">
                  หักครั้งนี้ {formatPrice(taken)} หักได้ไม่เกิน{kind === "wholesale" || kind === "cash" ? "ค่ารถ" : "เงินดาวน์"} ที่เหลือยังฝากไว้
                </span>
              )}
            </span>
          </label>
        );
      })}
    </div>
  );
  const who = (
    <CustomerSelect
      label={kind === "wholesale" ? "ร้านที่ซื้อ" : "ลูกค้า"}
      value={customer}
      onChange={(next) => selectCustomer(next)}
    />
  );
  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {error && (
        <p role="alert" className="w-full rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </p>
      )}
      <p className="text-sm text-gray-700">
        {bill ? (
          <>
            <span className="font-semibold">{lines.length} คัน</span> · {formatPrice(bill.total)}
          </>
        ) : (
          <>
            เก็บวันนี้ <span className="font-semibold tabular-nums">{formatPrice(today)}</span>
          </>
        )}
      </p>
      <div className="flex w-full gap-2 whitespace-nowrap sm:w-auto">
        <button type="button" onClick={() => save(false)} disabled={saving} className={`${today > 0 ? SECONDARY : PRIMARY} flex-1 sm:flex-none`}>
          {saving && today <= 0 ? "กำลังบันทึก…" : kind === "wholesale" ? "บันทึกบิลขายส่ง" : "บันทึก"}
        </button>
        {today > 0 && (
          <button type="button" onClick={() => save(true)} disabled={saving} className={`${PRIMARY} flex-[2] sm:flex-none`}>
            {saving ? "กำลังบันทึก…" : "บันทึกและออกใบเสร็จ"}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <FormModal open onClose={close} title="สร้างรายการขาย" maxWidth="max-w-6xl" fullOnPhone footer={footer}>
      <div className="mb-5">
        <Segments
          label="ประเภทการขาย"
          options={(Object.keys(KINDS) as SaleKind[]).map((value) => ({ value, ...KINDS[value] }))}
          value={kind}
          onChange={changeKind}
        />
      </div>

      {kind !== "wholesale" ? (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-7">
            {who}
            <BikeSelect value={bike} onChange={selectBike} />
            {depositTicks}
            <SingleSale
              kind={kind}
              bike={bike}
              prices={prices}
              onPrices={setPrices}
              finance={finance}
              onFinance={setFinance}
              companies={companies}
              catalog={catalog}
              addons={addons}
              onAddons={setAddons}
              notes={notes}
              onNotes={setNotes}
            />
          </div>
          <div className="lg:col-span-5">
            <SingleTotals kind={kind} figures={single!} how={how} onHow={setHow} />
          </div>
        </div>
      ) : (
        <>
          <div className="mb-4 lg:hidden">
            <Segments
              label="ส่วนของบิล"
              options={[
                { value: "bikes", label: "เลือกรถ" },
                { value: "bill", label: `บิล (${lines.length} คัน)` },
              ]}
              value={pane}
              onChange={setPane}
            />
          </div>
          <div className="grid gap-6 lg:grid-cols-12">
            <div className={`${pane === "bikes" ? "" : "hidden"} lg:col-span-4 lg:block`}>
              <BikeChecklist chosen={new Set(lines.map((l) => l.id))} onToggle={toggleBikes} />
            </div>
            <div className={`${pane === "bill" ? "" : "hidden"} space-y-4 lg:col-span-8 lg:block`}>
              {who}
              {standardCredit !== null && <CreditDays value={credit} standard={standardCredit} onChange={setCredit} />}
              <BillLines lines={lines} onChange={setLines} />
              {depositTicks}
              <WholesaleTotals figures={bill!} paidNow={paidNow} onPaidNow={setPaidNow} how={how} onHow={setHow} />
              <Field label="หมายเหตุ">
                <input type="text" maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="ไม่บังคับ" className={INPUT} />
              </Field>
            </div>
          </div>
        </>
      )}
    </FormModal>
  );
}

// ─── After saving ─────────────────────────────────────────────────────────────

function SavedSale({ saved, customer, bike, onClose }: { saved: Saved; customer: Party; bike: Motorcycle | null; onClose: () => void }) {
  const { hasAction } = useAuth();
  const link = `${SECONDARY} block w-full text-center`;
  const isBill = saved.kind === "wholesale";
  const waits = isBill ? saved.bill.pending > 0 : saved.today > 0 && saved.sale.cashApproved !== true;
  return (
    <div className="space-y-4 text-center">
      <div>
        <p className="text-lg font-bold text-gray-900">
          {isBill ? `บิลขายส่ง ${saved.bill.bill_number}` : KINDS[saved.kind].label}
        </p>
        {!isBill && bike && <BikeText bike={bike} className="mx-auto mt-2 w-fit rounded-lg border border-gray-200 px-4 py-2.5" />}
        <p className="mt-1 text-sm text-gray-600">
          {customer.name}
          {isBill
            ? ` · ${saved.bill.bikes.length} คัน · ค้าง ${formatPrice(saved.bill.outstanding)} · ครบกำหนด ${formatDate(saved.bill.due_date)}`
            : ` · รับเงินวันนี้ ${formatPrice(saved.today)}`}
        </p>
        {waits && <p className="mt-2 text-xs text-gray-500">เงินที่รับรออนุมัติที่หน้ารับชำระ</p>}
      </div>
      <div className="space-y-2">
        {saved.receipt && <ReceiptLink receipt={saved.receipt} className={`${PRIMARY} block w-full text-center`} />}
        {isBill && (
          <a href={printUrl.bill(saved.bill.id)} target="_blank" rel="noopener noreferrer" className={link}>
            พิมพ์บิลขายส่ง
          </a>
        )}
        {saved.kind === "installment" && hasAction("contracts", "edit") && toNum(saved.sale.financeAmount) > 0 && (
          <Link href={`/contracts?open=new&customer_id=${saved.sale.customerId}&sale_id=${saved.sale.id}`} className={`${PRIMARY} block w-full text-center`}>
            สร้างสัญญาผ่อน
          </Link>
        )}
        <Link href={isBill ? `/sales?tab=wholesale&bill=${saved.bill.id}` : `/sales/${saved.sale.id}`} onClick={isBill ? onClose : undefined} className={link}>
          ดูรายละเอียด
        </Link>
        <button type="button" onClick={onClose} className={`${SECONDARY} w-full`}>
          ปิด
        </button>
      </div>
    </div>
  );
}
