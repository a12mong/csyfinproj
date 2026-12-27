"use client";

import { useEffect, useState } from "react";
import type { Customer, Motorcycle, PaginatedResponse, Sale } from "@csyfinproj/shared";
import { BikeText } from "@/components/Bike";
import FormModal from "@/components/FormModal";
import { MoneyForm } from "@/components/MoneyForm";
import { ReceiptLink } from "@/components/ReceiptAction";
import { Segments } from "@/components/Tabs";
import { apiFetch, postWithSlip } from "@/lib/api";
import { formatDate, formatPrice } from "@/lib/format";
import { DEPOSIT_KINDS, type Deposit, type DepositKind, type ReceiptRef } from "@/lib/sales";
import { alertInfo, toastSuccess } from "@/lib/swal";
import { BikeSelect, Choice, CustomerSelect, Field, INPUT, LIST } from "./form/pickers";

type Party = Pick<Customer, "id" | "name" | "phone">;
type SaleRow = Sale & { motorcycle: Motorcycle };

/** Money a customer leaves with the shop: to hold a motorcycle, or for the registration book. */
export function DepositForm({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState<DepositKind>("booking");
  const [customer, setCustomer] = useState<Party | null>(null);
  const [bike, setBike] = useState<Motorcycle | null>(null);
  // Hardly any deposit is for a motorcycle that stands in the shop
  const [inStock, setInStock] = useState<"yes" | "no">("no");
  const [wanted, setWanted] = useState("");
  const [saleId, setSaleId] = useState("");
  const [saved, setSaved] = useState<{ deposit: Deposit; receipt: ReceiptRef } | null>(null);

  async function save(money: { amount: number; date: string; channel?: string; notes: string; slip: File | null }, withReceipt: boolean) {
    if (!customer) throw new Error("กรุณาเลือกลูกค้า");
    if (kind === "booking" && inStock === "yes" && !bike) throw new Error("กรุณาเลือกรถที่จอง");
    if (kind === "booking" && inStock === "no" && wanted.trim().length < 2) throw new Error("กรุณาใส่รุ่นที่ลูกค้าต้องการ");
    const { data: deposit } = await postWithSlip<{ data: Deposit }>(
      "/deposits",
      {
        kind,
        customer_id: customer.id,
        amount: money.amount,
        payment_channel: money.channel,
        payment_date: money.date,
        ...(kind === "booking" && (inStock === "yes" ? { motorcycle_id: bike!.id } : { wanted: wanted.trim() })),
        ...(kind === "transfer_fee" && saleId && { sale_id: saleId }),
        ...(money.notes && { notes: money.notes }),
      },
      money.slip
    );
    onSaved();
    if (!withReceipt) {
      toastSuccess("บันทึกรับเงินแล้ว รออนุมัติ");
      return onClose();
    }
    try {
      const { data: receipt } = await apiFetch<{ data: ReceiptRef }>("/receipts", {
        method: "POST",
        body: JSON.stringify({ payment_ids: deposit.movements.filter((m) => m.type === "received").map((m) => m.id) }),
      });
      onSaved();
      setSaved({ deposit, receipt });
    } catch (err) {
      // The money is saved: this form must not save it a second time
      onClose();
      alertInfo("บันทึกรับเงินแล้ว แต่ออกใบเสร็จไม่สำเร็จ", err instanceof Error ? err.message : undefined);
    }
  }

  if (saved) {
    return (
      <FormModal open onClose={onClose} title="รับเงินฝากแล้ว">
        <div className="space-y-4 text-center">
          <p className="text-sm text-gray-700">
            {saved.deposit.customer.name} · {DEPOSIT_KINDS[saved.deposit.kind]} {formatPrice(saved.deposit.received)}
          </p>
          <ReceiptLink
            receipt={saved.receipt}
            className="block w-full rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-primary-700"
          />
          <button type="button" onClick={onClose} className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50">
            ปิด
          </button>
        </div>
      </FormModal>
    );
  }

  return (
    <FormModal open onClose={onClose} title="รับมัดจำหรือเงินฝาก" fullOnPhone>
      <MoneyForm
        amountLabel="จำนวนเงินที่รับ"
        suggested={null}
        channelLabel="รับเป็น"
        buttons={[
          { label: "บันทึกและออกใบเสร็จ", onSave: (money) => save(money, true) },
          { label: "บันทึกอย่างเดียว", onSave: (money) => save(money, false) },
        ]}
      >
        <Segments
          label="ชนิดของเงินฝาก"
          options={(Object.keys(DEPOSIT_KINDS) as DepositKind[]).map((value) => ({ value, label: DEPOSIT_KINDS[value] }))}
          value={kind}
          onChange={setKind}
        />
        <CustomerSelect
          label="ลูกค้า"
          value={customer}
          onChange={(next) => {
            setCustomer(next);
            setSaleId("");
          }}
        />
        {kind === "booking" ? (
          <>
            <Segments
              label="รถที่จอง"
              options={[
                { value: "no", label: "รอรถเข้า" },
                { value: "yes", label: "มีรถในร้าน" },
              ]}
              value={inStock}
              onChange={setInStock}
            />
            {inStock === "yes" ? (
              <BikeSelect value={bike} onChange={setBike} />
            ) : (
              <Field label="รุ่นและสีที่ลูกค้าต้องการ">
                <input type="text" maxLength={255} value={wanted} onChange={(e) => setWanted(e.target.value)} placeholder="เช่น FAZZIO สีชมพู" className={INPUT} />
              </Field>
            )}
          </>
        ) : (
          customer && <SaleSelect customerId={customer.id} value={saleId} onChange={setSaleId} />
        )}
      </MoneyForm>
    </FormModal>
  );
}

/** The sale whose registration book the money is for. Older customers may have none in the system. */
function SaleSelect({ customerId, value, onChange }: { customerId: string; value: string; onChange: (id: string) => void }) {
  const [sales, setSales] = useState<SaleRow[] | null>(null);
  useEffect(() => {
    let current = true;
    setSales(null);
    apiFetch<PaginatedResponse<SaleRow>>(`/sales?customer_id=${customerId}&limit=20`)
      .then((res) => {
        if (!current) return;
        const open = res.data.filter((s) => s.status !== "cancelled");
        setSales(open);
        if (open.length === 1) onChange(open[0]!.id);
      })
      .catch(() => current && setSales([]));
    return () => {
      current = false;
    };
    // Only another customer has other sales
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customerId]);

  return (
    <div role="group" aria-label="รถที่จะโอนเล่ม">
      <p className="mb-1 text-xs font-medium text-gray-600">รถที่จะโอนเล่ม</p>
      <div className={LIST}>
        {(sales ?? []).map((s) => (
          <Choice key={s.id} chosen={s.id === value} right={formatDate(s.saleDate)} onClick={() => onChange(s.id)}>
            <BikeText bike={s.motorcycle} />
          </Choice>
        ))}
        <Choice chosen={!value} disabled={!sales} onClick={() => onChange("")}>
          <span className="text-sm text-gray-700">{sales ? "ไม่ผูกกับการขายในระบบ" : "กำลังโหลด…"}</span>
        </Choice>
      </div>
    </div>
  );
}

/** Another motorcycle for a booking, or none while the customer waits for one. */
export function DepositBike({ deposit, onSaved }: { deposit: Deposit; onSaved: () => void }) {
  const [bike, setBike] = useState<Motorcycle | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(motorcycleId: string | null) {
    if (saving) return;
    setSaving(true);
    try {
      await apiFetch(`/deposits/${deposit.id}`, { method: "PATCH", body: JSON.stringify({ motorcycle_id: motorcycleId }) });
      toastSuccess(motorcycleId ? "จองรถคันนี้แล้ว" : "ปล่อยรถคืนเข้าสต็อกแล้ว");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-700">
        {deposit.customer.name}
        {deposit.motorcycle ? " · คันที่จองอยู่" : deposit.wanted && ` · ต้องการ ${deposit.wanted}`}
      </p>
      {deposit.motorcycle && <BikeText bike={deposit.motorcycle} className="rounded-lg border border-gray-200 px-3 py-2.5" />}
      <BikeSelect value={bike} onChange={setBike} />
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button
        type="button"
        disabled={!bike || saving}
        onClick={() => save(bike!.id)}
        className="w-full rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-primary-700 disabled:opacity-50"
      >
        {saving ? "กำลังบันทึก…" : "จองคันนี้"}
      </button>
      {deposit.motorcycle && (
        <button
          type="button"
          disabled={saving}
          onClick={() => save(null)}
          className="w-full rounded-lg border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
        >
          ปล่อยรถคันเดิม ยังไม่เลือกคันใหม่
        </button>
      )}
    </div>
  );
}
