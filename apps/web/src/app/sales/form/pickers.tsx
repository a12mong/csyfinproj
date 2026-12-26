import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Customer, Motorcycle, PaginatedResponse } from "@csyfinproj/shared";
import { BikeText } from "@/components/Bike";
import { apiFetch } from "@/lib/api";
import { notForSale } from "@/lib/bikeCards";
import { formatPrice } from "@/lib/format";
import { loadError, useLatest } from "../../payments/helpers";

export const INPUT =
  "w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

export function Field({ label, error, children }: { label: string; error?: string | null; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
      {children}
      {error && <span className="mt-1 block text-xs text-red-600">{error}</span>}
    </label>
  );
}

/** Searches while typing, once it pauses. Late answers are dropped. */
function useSearch<T>(path: (q: string) => string, what: string, right: string) {
  const [search, setSearch] = useState("");
  const [result, setResult] = useState<{ rows: T[]; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();
  const pathRef = useRef(path);
  pathRef.current = path;

  const load = useCallback(
    async (q: string): Promise<T[]> => {
      const isCurrent = begin();
      try {
        const res = await apiFetch<PaginatedResponse<T>>(pathRef.current(encodeURIComponent(q.trim())));
        if (isCurrent()) {
          setResult({ rows: res.data, total: res.total });
          setError(null);
        }
        return res.data;
      } catch (err) {
        if (isCurrent()) {
          setResult({ rows: [], total: 0 });
          setError(loadError(err, what, right));
        }
        return [];
      }
    },
    [begin, what, right]
  );

  const first = useRef(true);
  useEffect(() => {
    // The first list at once, the rest when the typing pauses
    const timer = setTimeout(() => load(search), first.current ? 0 : 300);
    first.current = false;
    return () => clearTimeout(timer);
  }, [search, load]);

  return { search, setSearch, result, error, load };
}

const Waiting = () => (
  <div className="space-y-1.5">
    {[0, 1, 2].map((i) => (
      <div key={i} className="h-11 animate-pulse rounded-lg bg-gray-100" />
    ))}
  </div>
);

const TitleAndLine = ({ title, line }: { title: string; line: string }) => (
  <span className="block min-w-0">
    <span className="block truncate text-sm font-medium text-gray-900">{title}</span>
    <span className="block truncate text-xs text-gray-500">{line}</span>
  </span>
);

function Chosen({ children, onClear }: { children: ReactNode; onClear: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border border-gray-200 bg-white px-3 py-2.5">
      {children}
      <button type="button" onClick={onClear} className="shrink-0 text-sm font-medium text-primary-600 hover:text-primary-700">
        เปลี่ยน
      </button>
    </div>
  );
}

export function Choice({ children, right, disabled, chosen, onClick }: { children: ReactNode; right?: string; disabled?: boolean; chosen?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={chosen}
      onClick={onClick}
      className={`flex w-full items-center justify-between gap-3 px-3 py-2 text-left enabled:hover:bg-primary-50 disabled:bg-gray-50 ${
        chosen ? "bg-primary-50" : ""
      }`}
    >
      {children}
      {right && <span className="shrink-0 text-sm font-semibold tabular-nums text-gray-900">{right}</span>}
    </button>
  );
}

export const LIST = "max-h-64 divide-y divide-gray-100 overflow-y-auto rounded-lg border border-gray-200";

// ─── Customer ─────────────────────────────────────────────────────────────────

export function CustomerSelect({
  label,
  value,
  onChange,
}: {
  label: string;
  value: Pick<Customer, "id" | "name" | "phone"> | null;
  onChange: (customer: Pick<Customer, "id" | "name" | "phone"> | null) => void;
}) {
  if (value) {
    return (
      <div>
        <p className="mb-1 text-xs font-medium text-gray-600">{label}</p>
        <Chosen onClear={() => onChange(null)}>
          <TitleAndLine title={value.name} line={value.phone} />
        </Chosen>
      </div>
    );
  }
  return <CustomerSearch label={label} onChange={onChange} />;
}

function CustomerSearch({ label, onChange }: { label: string; onChange: (customer: Customer) => void }) {
  const { search, setSearch, result, error } = useSearch<Customer>(
    (q) => `/customers?limit=8&type=personal,individual${q && `&search=${q}`}`,
    "ข้อมูลลูกค้า",
    "ดูลูกค้า"
  );
  return (
    <div className="space-y-1.5">
      <Field label={label}>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="ค้นหาชื่อ เบอร์โทร หรือเลขบัตร"
          className={INPUT}
        />
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-red-600">{error}</p>
      ) : !result ? (
        <Waiting />
      ) : result.rows.length === 0 ? (
        <p className="text-sm text-gray-500">
          ไม่พบลูกค้า{" "}
          <a href="/customers" target="_blank" className="font-medium text-primary-600 hover:underline">
            เพิ่มลูกค้าใหม่
          </a>
        </p>
      ) : (
        <div className={LIST}>
          {result.rows.map((c) => (
            <Choice key={c.id} onClick={() => onChange(c)}>
              <TitleAndLine title={c.name} line={c.phone} />
            </Choice>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── One motorcycle ───────────────────────────────────────────────────────────

/** One that can't be sold yet still shows, with the reason */
const Bike = ({ bike }: { bike: Motorcycle }) => (
  <span className="block min-w-0">
    <BikeText bike={bike} />
    {notForSale(bike) && <span className="block text-xs text-amber-700">{notForSale(bike)}</span>}
  </span>
);

export function BikeSelect({ value, onChange }: { value: Motorcycle | null; onChange: (bike: Motorcycle | null) => void }) {
  if (value) {
    return (
      <div>
        <p className="mb-1 text-xs font-medium text-gray-600">รถ</p>
        <Chosen onClear={() => onChange(null)}>
          <BikeText bike={value} />
        </Chosen>
      </div>
    );
  }
  return <BikeSearch onChange={onChange} />;
}

function BikeSearch({ onChange }: { onChange: (bike: Motorcycle) => void }) {
  const { search, setSearch, result, error, load } = useSearch<Motorcycle>(
    (q) => `/motorcycles?status=in_stock&limit=20${q && `&search=${q}`}`,
    "ข้อมูลรถ",
    "ดูคลังสินค้า"
  );

  /** A scanner types the number and presses Enter */
  async function takeOnly() {
    if (!search.trim()) return;
    const rows = await load(search);
    if (rows.length === 1 && !notForSale(rows[0]!)) onChange(rows[0]!);
  }

  return (
    <div className="space-y-1.5">
      <Field label="รถ">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            takeOnly();
          }}
          placeholder="ค้นหารุ่น สี เลขตัวถัง เลขเครื่อง หรือสแกน"
          className={INPUT}
        />
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-red-600">{error}</p>
      ) : !result ? (
        <Waiting />
      ) : result.rows.length === 0 ? (
        <p className="text-sm text-gray-500">ไม่มีรถพร้อมขายที่ตรงกับคำค้น</p>
      ) : (
        <div className={LIST}>
          {result.rows.map((m) => (
            <Choice key={m.id} right={formatPrice(m.sellingPrice)} disabled={!!notForSale(m)} onClick={() => onChange(m)}>
              <Bike bike={m} />
            </Choice>
          ))}
        </div>
      )}
      {result && result.total > result.rows.length && (
        <p className="text-xs text-gray-500">แสดง {result.rows.length} จาก {result.total} คัน พิมพ์เพื่อหาคันอื่น</p>
      )}
    </div>
  );
}

// ─── Several motorcycles ──────────────────────────────────────────────────────

export const groupOf = (bike: Motorcycle) => [bike.model, bike.modelVersion].filter(Boolean).join(" · ");

/** Motorcycles by model, in the order the models first appear. */
export function byModel<T>(rows: T[], bikeOf: (row: T) => Motorcycle): Array<{ key: string; rows: T[] }> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = groupOf(bikeOf(row));
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups].map(([key, rows]) => ({ key, rows }));
}

/** Everything in stock, to tick. What is ticked goes on the bill at once. */
export function BikeChecklist({
  chosen,
  onToggle,
}: {
  chosen: Set<string>;
  onToggle: (bikes: Motorcycle[], on: boolean) => void;
}) {
  const { search, setSearch, result, error, load } = useSearch<Motorcycle>(
    (q) => `/motorcycles?status=in_stock&limit=100&sort_by=model&sort_order=asc${q && `&search=${q}`}`,
    "ข้อมูลรถ",
    "ดูคลังสินค้า"
  );

  async function tickOnly() {
    if (!search.trim()) return;
    const rows = await load(search);
    if (rows.length !== 1 || notForSale(rows[0]!)) return;
    onToggle(rows, true);
    setSearch("");
  }

  return (
    <div className="space-y-2">
      <Field label={result && !search ? `รถพร้อมขาย ${result.total} คัน` : "รถพร้อมขาย"}>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            e.preventDefault();
            tickOnly();
          }}
          placeholder="ค้นหารุ่น สี เลขตัวถัง เลขเครื่อง หรือสแกน"
          className={INPUT}
        />
      </Field>
      {error ? (
        <p role="alert" className="text-sm text-red-600">{error}</p>
      ) : !result ? (
        <Waiting />
      ) : result.rows.length === 0 ? (
        <p className="text-sm text-gray-500">ไม่มีรถพร้อมขายที่ตรงกับคำค้น</p>
      ) : (
        <div className="space-y-3 lg:max-h-[32rem] lg:overflow-y-auto">
          {byModel(result.rows, (m) => m).map(({ key, rows }) => {
            const ticked = rows.filter((m) => chosen.has(m.id)).length;
            return (
              <section key={key} className="overflow-hidden rounded-lg border border-gray-200">
                <h4 className="flex justify-between gap-3 border-b border-gray-100 bg-gray-50 px-3 py-2 text-sm font-semibold text-gray-900">
                  <span className="min-w-0 truncate">{key}</span>
                  <span className="shrink-0 text-xs font-normal text-gray-500">
                    {ticked > 0 ? `เลือก ${ticked}/${rows.length}` : `${rows.length} คัน`}
                  </span>
                </h4>
                {rows.map((m) => (
                  <label
                    key={m.id}
                    className={`flex items-center gap-3 border-b border-gray-50 px-3 py-2 last:border-0 ${
                      notForSale(m) ? "bg-gray-50" : "cursor-pointer"
                    } ${chosen.has(m.id) ? "bg-primary-50" : ""}`}
                  >
                    <input
                      type="checkbox"
                      checked={chosen.has(m.id)}
                      disabled={!!notForSale(m)}
                      onChange={(e) => onToggle([m], e.target.checked)}
                      className="h-5 w-5 shrink-0 rounded border-gray-300 accent-primary-600"
                    />
                    <span className="min-w-0">
                      <Bike bike={m} />
                      {!notForSale(m) && <span className="block text-xs font-medium tabular-nums text-gray-900">{formatPrice(m.sellingPrice)}</span>}
                    </span>
                  </label>
                ))}
              </section>
            );
          })}
          {result.total > result.rows.length && (
            <p className="text-xs text-gray-500">แสดง {result.rows.length} จาก {result.total} คัน พิมพ์เพื่อหาคันอื่น</p>
          )}
        </div>
      )}
    </div>
  );
}
