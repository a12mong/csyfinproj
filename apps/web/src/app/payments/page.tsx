"use client";

import { Suspense, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import FormModal from "@/components/FormModal";
import { ReceiptLink } from "@/components/ReceiptAction";
import { useAuth } from "@/contexts/AuthContext";
import type { ReceiptRef } from "@/lib/sales";
import { BillList } from "./BillList";
import { ReceiveForm, type Mode, type Preset } from "./ReceiveForm";
import { Button, Notice, PageHeader } from "@/components/ui";

/** Links from other pages choose what is paid: ?installmentId=, ?contractId=, ?saleId=&purpose=&addonId= */
function presetFrom(params: URLSearchParams): Preset | null {
  const get = (key: string) => params.get(key) || undefined;
  if (get("installmentId")) return { mode: "installment", id: get("installmentId") };
  if (get("contractId")) return { mode: "contract", id: get("contractId") };
  if (get("saleId")) {
    return { mode: "sale", id: get("saleId"), purpose: get("purpose"), addonId: get("addonId") };
  }
  return null;
}

function PaymentsContent() {
  const { user, hasAction } = useAuth();
  const router = useRouter();
  const params = useSearchParams().toString();
  // Raised by every change made on this page: the list is read again
  const [version, setVersion] = useState(0);
  /** Payment being typed in; null = the window is closed */
  const [form, setForm] = useState<Preset | null>(null);
  /** The way of searching used last, to go on with for the next customer */
  const [mode, setMode] = useState<Mode>("customer");
  const [saved, setSaved] = useState<{ message: string; receipt?: ReceiptRef } | null>(null);
  const canRecord = hasAction("payments", "edit");

  useEffect(() => {
    const linked = presetFrom(new URLSearchParams(params));
    if (linked) setForm(linked);
  }, [params]);

  function closeForm() {
    setForm(null);
    // Otherwise the same link would open nothing the second time
    if (params) router.replace("/payments");
  }

  return (
    <div className="px-8 py-6">
      <PageHeader title="รับชำระ" note="ตรวจและอนุมัติเงินที่รับ จัดตามบิล" className="mb-4">
        {canRecord && (
          <Button onClick={() => setForm({ mode })} variant="primary" className="whitespace-nowrap">
            <span>+</span> รับชำระ
          </Button>
        )}
      </PageHeader>
      {saved && (
        <div className="mb-4" role="status">
          <Notice tone="success">
            {saved.message} {saved.receipt && <ReceiptLink receipt={saved.receipt} className="font-semibold underline" />}
          </Notice>
        </div>
      )}
      {hasAction("payments", "view") ? (
        <BillList
          canApprove={hasAction("payments", "approve_payment")}
          canIssue={canRecord || hasAction("sales", "edit")}
          // Without the right, what this user recorded waits for someone else
          ownEntriesOf={hasAction("payments", "approve_own") ? undefined : user?.id}
          version={version}
          onChanged={() => {
            // Once something is decided, "saved, waiting for approval" may no longer be true
            setSaved(null);
            setVersion((v) => v + 1);
          }}
        />
      ) : (
        <Notice tone="error">ไม่มีสิทธิ์ดูรายการรับชำระ</Notice>
      )}
      {canRecord && form && (
        <FormModal open onClose={closeForm} title="บันทึกการรับชำระ" maxWidth="max-w-xl" fullOnPhone>
          <ReceiveForm
            preset={form}
            onSaved={(message, usedMode, receipt) => {
              setSaved({ message, receipt });
              setMode(usedMode);
              closeForm();
              setVersion((v) => v + 1);
            }}
          />
        </FormModal>
      )}
    </div>
  );
}

export default function PaymentsPage() {
  return (
    <DashboardLayout>
      <Suspense
        fallback={
          <div className="px-8 py-6">
            <div className="h-8 w-48 bg-gray-100 rounded animate-pulse mb-4" />
            <div className="h-64 bg-gray-100 rounded-xl animate-pulse" />
          </div>
        }
      >
        <PaymentsContent />
      </Suspense>
    </DashboardLayout>
  );
}
