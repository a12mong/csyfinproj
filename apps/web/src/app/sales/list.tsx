import { useCallback, useEffect, useState, type ReactNode } from "react";
import { apiFetch } from "@/lib/api";
import { useLatest } from "../payments/helpers";
import { EmptyRow, HeadRow, Input, Skeleton, TableCard } from "@/components/ui";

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
    <Input
      type="search"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="sm:max-w-sm"
    />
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
    <TableCard>
      <thead>
        <HeadRow>
          {columns.map((c) => (
            <th key={c.label} className={`${cell(c)} whitespace-nowrap font-medium text-gray-500`}>
              {c.label}
            </th>
          ))}
        </HeadRow>
      </thead>
      <tbody>
        {!rows
          ? Array.from({ length: 6 }).map((_, i) => (
              <tr key={i} className="border-b border-gray-50">
                {columns.map((c) => (
                  <td key={c.label} className={cell(c)}>
                    <Skeleton />
                  </td>
                ))}
              </tr>
            ))
          : rows.length > 0
            ? rows
            : <EmptyRow columns={columns.length}>{empty}</EmptyRow>}
      </tbody>
    </TableCard>
  );
}

export const ROW = "border-b border-gray-50 transition-colors last:border-0 hover:bg-gray-50";
