"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import DashboardLayout from "@/components/DashboardLayout";
import { useAuth } from "@/contexts/AuthContext";
import { PaymentQueue } from "./PaymentQueue";
import { ReceiveForm, type Preset } from "./ReceiveForm";
import { Notice } from "./ui";

/** Links from other pages choose what is paid: ?installmentId=, ?contractId=, ?saleId=&purpose=&addonId= */
function presetFrom(params: URLSearchParams): Preset {
  const get = (key: string) => params.get(key) || undefined;
  if (get("installmentId")) return { mode: "installment", id: get("installmentId") };
  if (get("contractId")) return { mode: "contract", id: get("contractId") };
  if (get("saleId")) {
    return { mode: "sale", id: get("saleId"), purpose: get("purpose"), addonId: get("addonId") };
  }
  return { mode: "customer" };
}

function ReceivePanel({ params, version, onChanged }: { params: string; version: number; onChanged: () => void }) {
  const [preset, setPreset] = useState(() => presetFrom(new URLSearchParams(params)));
  const [formNumber, setFormNumber] = useState(0);
  const [saved, setSaved] = useState<string | null>(null);
  const ownSave = useRef(false);

  // Once something in the list is approved or rejected, "saved, waiting for approval" may no longer be true
  useEffect(() => {
    if (ownSave.current) ownSave.current = false;
    else setSaved(null);
  }, [version]);

  return (
    <div className="bg-white rounded-xl border border-gray-200 overflow-hidden shadow-sm self-start">
      <div className="px-6 py-4 border-b border-gray-100 bg-gray-50">
        <h2 className="text-base font-semibold text-gray-900">บันทึกการรับชำระ</h2>
      </div>
      {saved && (
        <div className="px-6 pt-5" role="status">
          <Notice tone="success">{saved}</Notice>
        </div>
      )}
      {/* A new key after each save: nothing chosen for one customer survives to the next */}
      <ReceiveForm
        key={formNumber}
        preset={preset}
        version={version}
        onSaved={(message, mode) => {
          setSaved(message);
          setPreset({ mode });
          setFormNumber((n) => n + 1);
          ownSave.current = true;
          onChanged();
        }}
      />
    </div>
  );
}

function PaymentsContent() {
  const { user, hasAction } = useAuth();
  const params = useSearchParams().toString();
  // Raised by every change made on this page: list and balances are read again
  const [version, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);
  const canRecord = hasAction("payments", "edit");

  return (
    <div className="px-8 py-6 space-y-8">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">รับชำระและตรวจสอบสลิป</h1>
        <p className="text-sm text-gray-500 mt-1">
          รับค่างวด ค่าปรับ เงินดาวน์ และรายการอื่นของการขาย ตรวจสอบสลิป และออกใบกำกับภาษี
        </p>
      </div>
      {hasAction("payments", "view") ? (
        <div className={`grid grid-cols-1 gap-8 ${canRecord ? "lg:grid-cols-2" : ""}`}>
          {canRecord && <ReceivePanel key={params} params={params} version={version} onChanged={changed} />}
          <PaymentQueue
            canApprove={hasAction("payments", "approve_payment")}
            // Without the right, what this user recorded waits for someone else
            ownEntriesOf={hasAction("payments", "approve_own") ? undefined : user?.id}
            version={version}
            onChanged={changed}
          />
        </div>
      ) : (
        <Notice tone="error">ไม่มีสิทธิ์ดูรายการรับชำระ</Notice>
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
