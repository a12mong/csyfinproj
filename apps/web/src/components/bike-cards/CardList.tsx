"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import type { BikeCardApi, CardListApi } from "@/lib/bikeCards";
import CardForm from "./CardForm";
import { Button, Card, Input, Notice } from "@/components/ui";

/** All item cards, and the SKUs in stock that have none yet */
export default function CardList({ adding, onAddingDone }: { adding: boolean; onAddingDone: () => void }) {
  const canEdit = useAuth().hasAction("inventory", "edit_card");
  const [list, setList] = useState<CardListApi | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<(Partial<BikeCardApi> & { in_stock?: number }) | null>(null);

  const load = useCallback(() => {
    apiFetch<{ data: CardListApi }>("/bike-cards")
      .then(({ data }) => {
        setList(data);
        setError(null);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "โหลดรหัสรุ่นรถไม่สำเร็จ"));
  }, []);
  useEffect(load, [load]);

  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const cards = (list?.cards ?? []).filter((c) => {
    const text = `${c.model_version} ${c.brand} ${c.model}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const close = () => {
    setEditing(null);
    onAddingDone();
  };

  return (
    <div className="space-y-4">
      {error && <Notice tone="error">{error}</Notice>}
      {list && list.missing.length > 0 && (
        <section className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
          <h2 className="text-sm font-semibold text-amber-900">รถในสต็อก {list.missing.length} แบบยังไม่อยู่ในรายการรหัสรุ่นรถ</h2>
          <ul className="mt-1 divide-y divide-amber-200">
            {list.missing.map((m) => (
              <li key={m.motorcycle_id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 text-gray-800">
                  <span className="font-mono">{m.model_version || "ไม่มีแบบ (SKU)"}</span>{" "}
                  <span className="text-gray-600">
                    {[m.model, `${m.count} คัน`].filter(Boolean).join(" · ")}
                  </span>
                </span>
                {m.model_version ? (
                  canEdit && (
                    <Button
                      onClick={() =>
                        setEditing({ model_version: m.model_version!, brand: m.brand, model: m.model ?? "" })
                      }
                      variant="link"
                      className="shrink-0"
                    >
                      เพิ่มรหัสรุ่นรถ
                    </Button>
                  )
                ) : (
                  <Link href={`/inventory/${m.motorcycle_id}`} className="shrink-0 font-medium text-primary-600 hover:text-primary-700">
                    ใส่รหัส
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <Input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="ค้นหาแบบ (SKU) หรือรุ่น"
        className="max-w-md"
      />
      <Card>
        <ul className="divide-y divide-gray-100">
          {!list && !error && <li className="m-4 h-10 animate-pulse rounded-lg bg-gray-100" />}
          {list && cards.length === 0 && (
            <li className="px-4 py-10 text-center text-sm text-gray-500">
              {list.cards.length === 0 ? "ยังไม่มีรหัสรุ่นรถ" : "ไม่พบรหัสรุ่นรถที่ตรงกับคำค้น"}
            </li>
          )}
          {cards.map((c) => {
            const row = (
              <span className="flex w-full items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-gray-900">{c.model}</span>
                  <span className="text-xs text-gray-500">
                    <span className="font-mono">{c.model_version}</span> {c.brand}
                  </span>
                </span>
                <span className="shrink-0 text-right text-xs text-gray-500">
                  ในสต็อก
                  <span className="block text-sm font-semibold text-gray-900">{c.in_stock} คัน</span>
                </span>
              </span>
            );
            return (
              <li key={c.id}>
                {canEdit ? (
                  <button type="button" onClick={() => setEditing(c)} className="w-full px-4 py-3 text-left hover:bg-gray-50">
                    {row}
                  </button>
                ) : (
                  <span className="block px-4 py-3">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      </Card>
      {(editing || adding) && (
        <CardForm
          card={editing ?? {}}
          onClose={close}
          onSaved={() => {
            close();
            load();
          }}
        />
      )}
    </div>
  );
}
