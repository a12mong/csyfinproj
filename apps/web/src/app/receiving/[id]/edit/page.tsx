"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import DeliveryNoteForm from "@/components/receiving/DeliveryNoteForm";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch } from "@/lib/api";
import type { DeliveryNoteDetailApi } from "@/lib/receiving";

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
        <div className="flex items-center gap-2 text-sm text-gray-500 mb-4">
          <Link href="/receiving" className="hover:text-gray-700 transition-colors">
            รับสินค้าเข้า
          </Link>
          <span>/</span>
          <Link href={`/receiving/${params.id}`} className="hover:text-gray-700 transition-colors">
            {note?.note_number ?? "ใบรับ"}
          </Link>
          <span>/</span>
          <span className="text-gray-900 font-medium">แก้ไข</span>
        </div>
        {error || !canEdit ? (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error ?? "ไม่มีสิทธิ์แก้ไขใบรับสินค้า"}
          </div>
        ) : note ? (
          <>
            <h1 className="text-2xl font-bold text-gray-900 mb-5">แก้ไขใบรับ {note.note_number}</h1>
            <DeliveryNoteForm note={note} />
          </>
        ) : (
          <div className="h-64 bg-gray-100 rounded-xl animate-pulse" />
        )}
      </div>
    </DashboardLayout>
  );
}
