"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Customer, PaginatedResponse } from "@csyfinproj/shared";
import { apiFetch } from "@/lib/api";
import { TH, formatDate, formatPrice, installmentLabel } from "@/lib/format";
import { bikesOf, fetchOpenInstallments, isLive, lookupError, owedOn, useLatest } from "./helpers";
import type { ContractRow, OpenInstallment, Target } from "./types";
import { Label, Notice, ResultButton, SearchBox, inputClass } from "./ui";

export interface PickerProps {
  /** Preselected through the address (?installmentId= / ?contractId= / ?saleId=) */
  initialId?: string;
  /** Raised when balances may have changed */
  version: number;
  target: Target | null;
  /** `amount` = what to fill in for this choice */
  onSelect: (target: Target | null, amount?: number) => void;
}

const contractTitle = (c: ContractRow) => (
  <>
    <span className="font-mono">{c.contractNumber}</span>
    {c.status !== "active" && ` · ${TH.contractStatus[c.status] ?? c.status}`}
  </>
);

/** Load a contract's open installments and make it the target. */
function useContractChoice(onSelect: PickerProps["onSelect"]) {
  const [state, setState] = useState<{ loading: boolean; error: string | null }>({ loading: false, error: null });
  const begin = useLatest();

  const clear = useCallback(() => {
    begin();
    setState({ loading: false, error: null });
    onSelect(null);
  }, [begin, onSelect]);

  const choose = useCallback(
    async (contract: ContractRow, installmentId?: string) => {
      const isCurrent = begin();
      onSelect(null);
      if (!isLive(contract.status)) {
        const label = contract.status === "cancelled" ? "ถูกยกเลิก" : "ปิด";
        setState({ loading: false, error: `สัญญา ${contract.contractNumber} ${label}แล้ว รับชำระไม่ได้` });
        return;
      }
      setState({ loading: true, error: null });
      try {
        const installments = await fetchOpenInstallments(contract.id);
        if (!isCurrent()) return;
        const chosen = installments.find((i) => i.id === installmentId) ?? installments[0];
        setState({ loading: false, error: null });
        onSelect({ kind: "contract", contract, installments }, chosen && owedOn(chosen));
      } catch (err) {
        if (isCurrent()) setState({ loading: false, error: lookupError(err, "งวดของสัญญา") });
      }
    },
    [begin, onSelect]
  );

  return { ...state, choose, clear };
}

const selectedContractId = (target: Target | null) => (target?.kind === "contract" ? target.contract.id : null);

// ─── By customer (walk-in) ────────────────────────────────────────────────────

export function CustomerPicker({ target, onSelect }: PickerProps) {
  const [search, setSearch] = useState("");
  const [results, setResults] = useState<Customer[] | null>(null);
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [contracts, setContracts] = useState<ContractRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();
  const choice = useContractChoice(onSelect);

  const query = search.trim();
  useEffect(() => {
    if (customer || query.length < 2) return;
    const isCurrent = begin();
    const timer = setTimeout(() => {
      apiFetch<PaginatedResponse<Customer>>(`/customers?search=${encodeURIComponent(query)}&limit=8`)
        .then((res) => isCurrent() && setResults(res.data))
        .catch((err) => isCurrent() && setError(lookupError(err, "ลูกค้า")));
    }, 300);
    return () => clearTimeout(timer);
  }, [query, customer, begin]);

  function changeSearch(value: string) {
    begin();
    setSearch(value);
    setResults(null);
    setError(null);
  }

  async function selectCustomer(c: Customer) {
    const isCurrent = begin();
    setCustomer(c);
    setContracts(null);
    setError(null);
    choice.clear();
    try {
      const res = await apiFetch<PaginatedResponse<ContractRow>>(
        `/contracts?customer_id=${c.id}&status=active,defaulted&limit=100`
      );
      if (!isCurrent()) return;
      setContracts(res.data);
      if (res.data.length === 1) choice.choose(res.data[0]!);
    } catch (err) {
      if (isCurrent()) setError(lookupError(err, "สัญญา"));
    }
  }

  function changeCustomer() {
    changeSearch("");
    setCustomer(null);
    setContracts(null);
    choice.clear();
  }

  if (!customer) {
    return (
      <div className="space-y-2">
        <Label required htmlFor="customer-search">
          ค้นหาลูกค้า
        </Label>
        <input
          id="customer-search"
          type="text"
          placeholder="พิมพ์ชื่อ เบอร์โทร หรือเลขบัตรประชาชน…"
          value={search}
          onChange={(e) => changeSearch(e.target.value)}
          // Enter here must not submit the payment
          onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
          className={inputClass}
        />
        {error && <Notice tone="error">{error}</Notice>}
        {query.length >= 2 && !results && !error && <p className="text-xs text-gray-400">กำลังค้นหา…</p>}
        {results?.length === 0 && (
          <p className="text-xs text-gray-500">ไม่พบลูกค้า ลองค้นด้วยเบอร์โทรหรือเลขบัตรประชาชน</p>
        )}
        {results?.map((c) => (
          <ResultButton key={c.id} title={c.name} lines={[`โทร ${c.phone}`]} onClick={() => selectCustomer(c)} />
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between rounded-lg border border-primary-200 bg-primary-50 px-3 py-2">
        <div>
          <p className="text-sm font-semibold text-primary-900">{customer.name}</p>
          <p className="text-xs text-primary-700">โทร {customer.phone}</p>
        </div>
        <button
          type="button"
          onClick={changeCustomer}
          className="text-xs font-medium text-primary-600 hover:text-primary-800 underline"
        >
          เปลี่ยนลูกค้า
        </button>
      </div>
      {(error ?? choice.error) && <Notice tone="error">{error ?? choice.error}</Notice>}
      {!contracts && !error && <p className="text-xs text-gray-400">กำลังโหลดสัญญา…</p>}
      {contracts?.length === 0 && (
        <Notice tone="warning">
          ลูกค้ารายนี้ไม่มีสัญญาที่กำลังผ่อนอยู่ ถ้ามาชำระเงินดาวน์หรือของแต่ง ให้ค้นหาด้วย “รายการขาย”
        </Notice>
      )}
      {contracts && contracts.length > 0 && (
        <div className="space-y-2">
          <Label required>สัญญา / รถ ที่มาชำระ</Label>
          {contracts.map((c) => (
            <ResultButton
              key={c.id}
              selected={selectedContractId(target) === c.id}
              title={contractTitle(c)}
              lines={bikesOf(c)}
              onClick={() => choice.choose(c)}
            />
          ))}
        </div>
      )}
      {choice.loading && <p className="text-xs text-gray-400">กำลังโหลดงวด…</p>}
    </div>
  );
}

// ─── By contract number ───────────────────────────────────────────────────────

const MAX_RESULTS = 20;

export function ContractPicker({ initialId, target, onSelect }: PickerProps) {
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [results, setResults] = useState<{ rows: ContractRow[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();
  const { choose, clear, ...choice } = useContractChoice(onSelect);

  // ?contractId=
  useEffect(() => {
    if (!initialId) return;
    const isCurrent = begin();
    apiFetch<{ data: ContractRow }>(`/contracts/${encodeURIComponent(initialId)}`)
      .then((res) => {
        if (!isCurrent()) return;
        setSearch(res.data.contractNumber);
        choose(res.data);
      })
      .catch((err) => isCurrent() && setError(lookupError(err, "สัญญา")));
  }, [initialId, begin, choose]);

  // A changed number no longer means the contract found before
  function changeSearch(value: string) {
    begin();
    setSearch(value);
    setResults(null);
    setError(null);
    setLoading(false);
    clear();
  }

  async function find() {
    const q = search.trim();
    if (!q) return;
    const isCurrent = begin();
    setResults(null);
    setError(null);
    clear();
    setLoading(true);
    try {
      const res = await apiFetch<PaginatedResponse<ContractRow>>(
        `/contracts?q=${encodeURIComponent(q)}&limit=${MAX_RESULTS}`
      );
      if (!isCurrent()) return;
      const exact = res.data.find((c) => c.contractNumber.toLowerCase() === q.toLowerCase());
      if (exact) choose(exact);
      else if (res.data.length === 0) setError("ไม่พบสัญญา");
      else setResults({ rows: res.data, total: res.total });
    } catch (err) {
      if (isCurrent()) setError(lookupError(err, "สัญญา"));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }

  return (
    <div className="space-y-2">
      <Label required htmlFor="contract-search">
        เลขที่สัญญา
      </Label>
      <SearchBox
        id="contract-search"
        placeholder="เช่น CTR-202601-001"
        value={search}
        loading={loading}
        onChange={changeSearch}
        onSearch={find}
      />
      {(error ?? choice.error) && <Notice tone="error">{error ?? choice.error}</Notice>}
      {results && (
        <>
          <p className="text-xs text-gray-600">
            พบ {results.total} สัญญา กรุณาเลือก
            {results.total > results.rows.length && ` (แสดง ${results.rows.length} รายการแรก พิมพ์ให้ละเอียดขึ้นเพื่อจำกัดผล)`}
          </p>
          {results.rows.map((c) => (
            <ResultButton
              key={c.id}
              selected={selectedContractId(target) === c.id}
              title={contractTitle(c)}
              lines={[c.customer?.name, ...bikesOf(c)]}
              onClick={() => choose(c)}
            />
          ))}
        </>
      )}
      {choice.loading && <p className="text-xs text-gray-400">กำลังโหลดงวด…</p>}
    </div>
  );
}

// ─── From the list of open installments ───────────────────────────────────────

const payerOf = (inst: OpenInstallment) => inst.contract?.customer?.name ?? inst.sale?.customer?.name;

export function InstallmentPicker({ initialId, version, onSelect }: PickerProps) {
  const [list, setList] = useState<{ rows: OpenInstallment[]; total: number } | null>(null);
  const [chosenId, setChosenId] = useState("");
  const chosen = useRef("");
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();
  const { choose, clear, ...choice } = useContractChoice(onSelect);

  const pick = useCallback(
    (inst: OpenInstallment | undefined) => {
      chosen.current = inst?.id ?? "";
      setChosenId(chosen.current);
      clear();
      if (!inst) return;
      if (inst.contract) choose(inst.contract, inst.id);
      else onSelect({ kind: "installment", installment: inst }, owedOn(inst));
    },
    [choose, clear, onSelect]
  );

  // ?installmentId= counts only while that installment is open
  const [linkedId, setLinkedId] = useState(initialId);
  useEffect(() => {
    const isCurrent = begin();
    (async () => {
      const res = await apiFetch<PaginatedResponse<OpenInstallment>>("/installments?open=true&limit=100");
      let rows = res.data;
      let linked = rows.find((i) => i.id === linkedId);
      if (linkedId && !linked) {
        // Not among the first 100: ask for it by itself and show it in the list
        const one = await apiFetch<{ data: OpenInstallment }>(`/installments/${encodeURIComponent(linkedId)}`);
        const payable = one.data.status !== "paid" && (!one.data.contract || isLive(one.data.contract.status));
        if (payable) {
          linked = one.data;
          rows = [one.data, ...rows];
        }
      }
      if (!isCurrent()) return;
      setList({ rows, total: res.total });
      setError(linkedId && !linked ? "งวดที่เลือกมาชำระครบแล้วหรือสัญญาปิดแล้ว กรุณาเลือกงวดใหม่" : null);
      if (linkedId) {
        setLinkedId(undefined);
        pick(linked);
      } else if (chosen.current && !rows.some((i) => i.id === chosen.current)) {
        // Paid or closed meanwhile: what is no longer in the list cannot stay chosen
        pick(undefined);
      }
    })().catch((err) => {
      if (!isCurrent()) return;
      setList((old) => old ?? { rows: [], total: 0 });
      setError(lookupError(err, "งวดชำระ"));
    });
    // linkedId is used once, on the first load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, begin, pick]);

  return (
    <div className="space-y-2">
      <Label required htmlFor="installment">
        งวดชำระ
      </Label>
      <select
        id="installment"
        value={list?.rows.some((i) => i.id === chosenId) ? chosenId : ""}
        onChange={(e) => pick(list?.rows.find((i) => i.id === e.target.value))}
        className={inputClass}
      >
        <option value="">{list ? "เลือกงวด…" : "กำลังโหลด…"}</option>
        {list?.rows.map((inst) => (
          <option key={inst.id} value={inst.id}>
            {[
              payerOf(inst),
              inst.contract?.contractNumber,
              `งวดที่ ${inst.installmentNumber}`,
              `ครบกำหนด ${formatDate(inst.dueDate)}`,
              `ค้าง ${formatPrice(owedOn(inst))}`,
              installmentLabel(inst),
            ]
              .filter(Boolean)
              .join(" — ")}
          </option>
        ))}
      </select>
      {list && list.total > list.rows.length && (
        <p className="text-xs text-gray-500">
          แสดง {list.rows.length} งวดที่ครบกำหนดก่อน จากทั้งหมด {list.total} งวด ถ้าไม่พบให้ค้นหาด้วยลูกค้าหรือเลขสัญญา
        </p>
      )}
      {(error ?? choice.error) && <Notice tone="error">{error ?? choice.error}</Notice>}
      {choice.loading && <p className="text-xs text-gray-400">กำลังโหลดงวด…</p>}
    </div>
  );
}
