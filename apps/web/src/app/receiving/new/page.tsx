"use client";

import DashboardLayout from "@/components/DashboardLayout";
import DeliveryNoteForm from "@/components/receiving/DeliveryNoteForm";
import { useAuth } from "@/contexts/AuthContext";
import { Notice, PageHeader } from "@/components/ui";

export default function NewReceivingPage() {
  const canEdit = useAuth().hasPermission("receiving", "canEdit");
  return (
    <DashboardLayout>
      <div className="px-4 sm:px-8 py-6 max-w-7xl">
        <PageHeader title="รับอะไหล่และอุปกรณ์" trail={[{ href: "/receiving", label: "รับสินค้าเข้า" }]} here="รับอะไหล่" className="mb-5" />
        {canEdit ? (
          <DeliveryNoteForm />
        ) : (
          <Notice tone="error">ไม่มีสิทธิ์รับสินค้าเข้า</Notice>
        )}
      </div>
    </DashboardLayout>
  );
}
