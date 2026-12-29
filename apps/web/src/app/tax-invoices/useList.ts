import { useEffect, useRef, useState } from "react";
import { apiFetch } from "@/lib/api";
import { messageOf } from "@/lib/bikeReceiving";

/** A list of the API. While another answer is on its way the last one stays; only the newest question's answer counts. */
export function useList<T>(path: string, version: number) {
  const [list, setList] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);

  useEffect(() => {
    const request = ++latest.current;
    const isLatest = () => request === latest.current;
    setLoading(true);
    setError(null);
    apiFetch<T>(path)
      .then((answer) => isLatest() && setList(answer))
      .catch((err) => isLatest() && setError(messageOf(err, "โหลดรายการไม่สำเร็จ")))
      .finally(() => isLatest() && setLoading(false));
  }, [path, version]);

  return { list, error, loading };
}
