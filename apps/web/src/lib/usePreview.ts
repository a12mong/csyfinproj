import { useEffect, useState } from "react";
import type { Schedule } from "@csyfinproj/shared";
import { apiFetch } from "@/lib/api";

/**
 * GET a schedule preview whenever `path` changes (debounced). The API does the
 * maths, so what staff see here is exactly what will be saved.
 * Pass null while the form is incomplete.
 */
export function usePreview<T = Schedule>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null }>({
    path: null,
    data: null,
    error: null,
  });

  useEffect(() => {
    if (!path) return;
    let stale = false;
    const timer = setTimeout(() => {
      apiFetch<{ data: T }>(path)
        .then((res) => !stale && setState({ path, data: res.data, error: null }))
        .catch(
          (err) =>
            !stale &&
            setState({ path, data: null, error: err instanceof Error ? err.message : "คำนวณไม่สำเร็จ" })
        );
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [path]);

  if (!path) return { data: null, error: null, loading: false };
  // Keep showing the last figures while new ones load; `loading` says they are old
  return { data: state.data, error: state.path === path ? state.error : null, loading: state.path !== path };
}
