"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import DeliveryNoteForm from "@/components/receiving/DeliveryNoteForm";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import type { DeliveryNoteDetailApi } from "@/lib/receiving";
import { Notice, PageHeader } from "@/components/ui";

export default function EditReceivingPage() {
  const params = useParams<{ id: string }>();
  const canEdit = useAuth().hasPermission("receiving", "canEdit");
  const [note, setNote] = useState<DeliveryNoteDetailApi | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiFetch<{ data: DeliveryNoteDetailApi }>(`/delivery-notes/${params.id}`)
      .then((res) => {
        if (res.data.status !== "pending" || res.data.stock_posted || res.data.bike_scan) {
          setError("แก้ไขได้เฉพาะใบรับที่ยังไม่ได้รับของเข้าสต็อก");
        } else {
          setNote(res.data);
        }
      })
      .catch((err) => setError(err instanceof Error ? err.message : "โหลดใบรับสินค้าไม่สำเร็จ"));
  }, [params.id]);

  return (
    <DashboardLayout>
      <div className="px-4 sm:px-8 py-6 max-w-7xl">
        <PageHeader
          title={note ? `แก้ไขใบรับ ${note.note_number}` : "แก้ไขใบรับ"}
          trail={[
            { href: "/receiving", label: "รับสินค้าเข้า" },
            { href: `/receiving/${params.id}`, label: note?.note_number ?? "ใบรับ" },
          ]}
          here="แก้ไข"
          className="mb-5"
        />
        {error || !canEdit ? (
          <Notice tone="error">{error ?? "ไม่มีสิทธิ์แก้ไขใบรับสินค้า"}</Notice>
        ) : note ? (
          <DeliveryNoteForm note={note} />
        ) : (
          <div className="h-64 bg-gray-100 rounded-xl animate-pulse" />
        )}
      </div>
    </DashboardLayout>
  );
}
