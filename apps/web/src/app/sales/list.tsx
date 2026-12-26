import { useCallback, useEffect, useState, type ReactNode } from "react";
import { apiFetch } from "@/lib/api";
import { useLatest } from "../payments/helpers";

export const PAGE_SIZE = 20;

/**
 * One page of a list, read again when its filters, its page or `version` change.
 * `query` holds the filters without the page: another query starts at page 1.
 */
export function usePagedList<R extends { data: unknown[]; total: number }>(path: string, query: string, version = 0) {
  const [at, setAt] = useState({ query, page: 1 });
  const [result, setResult] = useState<R | null>(null);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatest();
  const page = at.query === query ? at.page : 1;
  const setPage = useCallback((next: number) => setAt({ query, page: next }), [query]);

  const reload = useCallback(async () => {
    const isCurrent = begin();
    try {
      const res = await apiFetch<R>(`${path}?${query}&page=${page}&limit=${PAGE_SIZE}`);
      if (!isCurrent()) return;
      const lastPage = Math.max(1, Math.ceil(res.total / PAGE_SIZE));
      // The last row of the last page is gone
      if (page > lastPage) return setPage(lastPage);
      setError(null);
      setResult(res);
    } catch (err) {
      if (!isCurrent()) return;
      setResult(null);
      setError(err instanceof Error ? err.message : "โหลดรายการไม่สำเร็จ");
    }
  }, [begin, path, query, page, setPage]);

  useEffect(() => {
    reload();
  }, [reload, version]);

  return { result, error, page, setPage, reload };
}

/** The text of a search box, and the same once the typing pauses. */
export function useSearchText(initial = "") {
  const [typed, setTyped] = useState(initial);
  const [q, setQ] = useState(initial.trim());
  useEffect(() => {
    const timer = setTimeout(() => setQ(typed.trim()), 300);
    return () => clearTimeout(timer);
  }, [typed]);
  return { typed, setTyped, q };
}

export function SearchInput({ label, placeholder, value, onChange }: { label: string; placeholder: string; value: string; onChange: (value: string) => void }) {
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 sm:max-w-sm"
    />
  );
}

export function ListError({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
      {children}
    </div>
  );
}

export function Pager({ page, total, onChange }: { page: number; total: number; onChange: (page: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (pages <= 1) return null;
  const button =
    "rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs text-gray-600 transition-colors disabled:opacity-40 enabled:hover:bg-gray-50";
  return (
    <div className="mt-4 flex items-center justify-between text-xs text-gray-500">
      <span>
        หน้า {page} จาก {pages} · {total} รายการ
      </span>
      <div className="flex gap-2">
        <button type="button" disabled={page <= 1} onClick={() => onChange(page - 1)} className={button}>
          ก่อนหน้า
        </button>
        <button type="button" disabled={page >= pages} onClick={() => onChange(page + 1)} className={button}>
          ถัดไป
        </button>
      </div>
    </div>
  );
}

export interface Column {
  label: string;
  right?: boolean;
  /** Left out on a phone, where the row says it another way */
  wide?: boolean;
  /** Shown from 1280 px on only */
  full?: boolean;
}

export const cell = ({ right, wide, full }: Omit<Column, "label"> = {}) =>
  `px-4 py-3 ${right ? "text-right" : "text-left"} ${full ? "hidden xl:table-cell" : wide ? "hidden md:table-cell" : ""}`;

/** `rows` null = still loading */
export function Table({ columns, rows, empty }: { columns: Column[]; rows: ReactNode[] | null; empty: ReactNode }) {
  return (
    <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-gray-100 bg-gray-50">
              {columns.map((c) => (
                <th key={c.label} className={`${cell(c)} whitespace-nowrap font-medium text-gray-500`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!rows ? (
              Array.from({ length: 6 }).map((_, i) => (
                <tr key={i} className="border-b border-gray-50">
                  {columns.map((c) => (
                    <td key={c.label} className={cell(c)}>
                      <div className="h-4 animate-pulse rounded bg-gray-100" />
                    </td>
                  ))}
                </tr>
              ))
            ) : rows.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="px-4 py-12 text-center text-sm text-gray-400">
                  {empty}
                </td>
              </tr>
            ) : (
              rows
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export const ROW = "border-b border-gray-50 transition-colors last:border-0 hover:bg-gray-50";

export function Badge({ tone, children }: { tone: "blue" | "green" | "red" | "amber" | "gray"; children: ReactNode }) {
  const tones = {
    blue: "bg-blue-50 text-blue-700",
    green: "bg-green-50 text-green-700",
    red: "bg-red-50 text-red-700",
    amber: "bg-amber-50 text-amber-700",
    gray: "bg-gray-100 text-gray-500",
  };
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>
  );
}
