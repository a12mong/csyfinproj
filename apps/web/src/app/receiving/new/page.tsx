"use client";

import Link from "next/link";
import DashboardLayout from "@/components/DashboardLayout";
import DeliveryNoteForm from "@/components/receiving/DeliveryNoteForm";
import { useAuth } from "@/contexts/AuthContext";

export default function NewReceivingPage() {
  const canEdit = useAuth().hasPermission("receiving", "canEdit");
  return (
    <DashboardLayout>
      <div className="px-4 sm:px-8 py-6 max-w-7xl">
        <div className="flex items-center gap-2 text-sm text-gray-500 mb-4">
          <Link href="/receiving" className="hover:text-gray-700 transition-colors">
            รับสินค้าเข้า
          </Link>
          <span>/</span>
          <span className="text-gray-900 font-medium">รับอะไหล่</span>
        </div>
        <h1 className="text-2xl font-bold text-gray-900 mb-5">รับอะไหล่และอุปกรณ์</h1>
        {canEdit ? (
          <DeliveryNoteForm />
        ) : (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            ไม่มีสิทธิ์รับสินค้าเข้า
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
