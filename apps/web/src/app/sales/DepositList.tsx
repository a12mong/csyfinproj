import { useState, type ReactNode } from "react";
import Link from "next/link";
import FormModal from "@/components/FormModal";
import { MoneyForm } from "@/components/MoneyForm";
import { ReceiptAction } from "@/components/ReceiptAction";
import StatusBadge from "@/components/StatusBadge";
import { Pills } from "@/components/Tabs";
import { useAuth } from "@/contexts/AuthContext";
import { apiFetch, postWithSlip } from "@/lib/api";
import { formatDate, formatPrice, TH } from "@/lib/format";
import { receiveMoney } from "@/lib/receive";
import { DEPOSIT_KINDS, shortFrame, type Deposit, type DepositMovement, type DepositsResponse, type PayoutKind } from "@/lib/sales";
import { alertError, confirm, promptReason, toastSuccess } from "@/lib/swal";
import { DepositBike } from "./DepositForm";
import { Badge, ListError, Pager, SearchInput, usePagedList, useSearchText } from "./list";

const VIEWS: Record<string, { label: string; query: Record<string, string> }> = {
  open: { label: "ถืออยู่", query: { state: "open" } },
  booking: { label: "มัดจำ", query: { state: "open", kind: "booking" } },
  transfer_fee: { label: "ค่าโอนเล่ม", query: { state: "open", kind: "transfer_fee" } },
  waiting: { label: "รออนุมัติจ่าย", query: { state: "waiting" } },
  closed: { label: "ปิดแล้ว", query: { state: "closed" } },
};

/** What a window over the list is about */
type Doing = { deposit: Deposit; what: PayoutKind | "receive" | "bike" };

const PAYOUTS: Record<PayoutKind, { title: string; button: string; done: string }> = {
  refund: { title: "คืนเงินให้ลูกค้า", button: "บันทึกคืนเงิน", done: "บันทึกคืนเงินแล้ว" },
  fee_paid: { title: "จ่ายค่าโอนเล่ม", button: "บันทึกจ่ายค่าโอน", done: "บันทึกจ่ายค่าโอนแล้ว" },
  kept: { title: "ริบมัดจำ", button: "ริบมัดจำ", done: "บันทึกริบมัดจำแล้ว" },
};

export function DepositList({ version, onSell, onChanged }: { version: number; onSell: (depositId: string) => void; onChanged: () => void }) {
  const [view, setView] = useState("open");
  const { typed, setTyped, q } = useSearchText();
  const [doing, setDoing] = useState<Doing | null>(null);
  const query = new URLSearchParams({ ...VIEWS[view]!.query, ...(q && { q }) }).toString();
  const { result, error, page, setPage } = usePagedList<DepositsResponse>("/deposits", query, version);
  const summary = result?.summary;
  const counts: Record<string, number | undefined> = {
    open: summary && summary.booking.count + summary.transfer_fee.count,
    booking: summary?.booking.count,
    transfer_fee: summary?.transfer_fee.count,
    waiting: summary?.waiting,
  };

  function done() {
    setDoing(null);
    onChanged();
  }

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <div className="max-w-full overflow-x-auto">
          <Pills
            tabs={Object.entries(VIEWS).map(([value, { label }]) => ({ value, label: `${label} ${counts[value] ?? ""}`.trim() }))}
            value={view}
            onChange={setView}
          />
        </div>
        <SearchInput label="ค้นหามัดจำและเงินฝาก" placeholder="ค้นหาเลขที่ ชื่อลูกค้า เบอร์โทร…" value={typed} onChange={setTyped} />
        {summary && (
          <p className="text-sm text-gray-500">
            ถือไว้ <span className="font-semibold tabular-nums text-gray-900">{formatPrice(summary.booking.amount + summary.transfer_fee.amount)}</span>
          </p>
        )}
      </div>
      {error && <ListError>{error}</ListError>}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {!result
          ? !error && [0, 1, 2].map((i) => <div key={i} className="h-52 animate-pulse rounded-xl bg-gray-100" />)
          : result.data.map((deposit) => (
              <DepositCard
                key={deposit.id}
                deposit={deposit}
                onDo={(what) => setDoing({ deposit, what })}
                onSell={() => onSell(deposit.id)}
                onChanged={onChanged}
              />
            ))}
      </div>
      {result?.data.length === 0 && (
        <p className="rounded-xl border border-gray-200 bg-white px-4 py-12 text-center text-sm text-gray-400">ไม่มีรายการตามเงื่อนไข</p>
      )}
      {result && <Pager page={page} total={result.total} onChange={setPage} />}
      {doing && <DepositWindow doing={doing} onClose={() => setDoing(null)} onDone={done} />}
    </>
  );
}

const BUTTON =
  "flex-1 whitespace-nowrap rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm font-semibold text-gray-700 transition-colors hover:bg-gray-50";
const MAIN_BUTTON = "flex-1 whitespace-nowrap rounded-lg bg-primary-600 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-primary-700";

function DepositCard({
  deposit,
  onDo,
  onSell,
  onChanged,
}: {
  deposit: Deposit;
  onDo: (what: Doing["what"]) => void;
  onSell: () => void;
  onChanged: () => void;
}) {
  const { hasAction } = useAuth();
  const canSell = hasAction("sales", "edit");
  const canTakeMoney = canSell || hasAction("payments", "edit");
  const isBooking = deposit.kind === "booking";
  const isOpen = deposit.status === "open";
  const { motorcycle: bike } = deposit;

  return (
    <article className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="flex items-center justify-between gap-3">
        <Badge tone={isBooking ? "blue" : "amber"}>{DEPOSIT_KINDS[deposit.kind]}</Badge>
        <span className="text-xs text-gray-500">{deposit.deposit_number}</span>
      </div>
      <div className="mt-2 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/customers/${deposit.customer.id}`} className="font-bold text-gray-900 hover:underline">
            {deposit.customer.name}
          </Link>
          <p className="text-sm text-gray-600">
            {bike ? (
              <>
                {isBooking && "จอง "}
                {bike.name} {bike.color} <span title={bike.chassis_number} className="whitespace-nowrap">{shortFrame(bike.chassis_number)}</span>
              </>
            ) : (
              deposit.wanted && `รอรถเข้า: ${deposit.wanted}`
            )}{" "}
            {isOpen && isBooking && canTakeMoney && (
              <button type="button" onClick={() => onDo("bike")} className="text-xs font-semibold text-primary-600 hover:underline">
                {bike ? "เปลี่ยนคัน" : "เลือกคัน"}
              </button>
            )}
          </p>
          {deposit.notes && <p className="text-xs text-gray-500">{deposit.notes}</p>}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-xl font-bold tabular-nums text-gray-900">{formatPrice(deposit.balance)}</p>
          <p className="text-xs text-gray-500">{isOpen ? "ยังถืออยู่" : "ปิดแล้ว"}</p>
        </div>
      </div>

      <ul className="mt-3 divide-y divide-gray-100 border-t border-gray-100">
        {deposit.movements.map((m) => (
          <Movement
            key={m.id}
            deposit={deposit}
            movement={m}
            receipt={
              m.type === "received" && (canTakeMoney || m.receipt) ? (
                <ReceiptAction payment={m} onIssued={onChanged} />
              ) : null
            }
            onChanged={onChanged}
          />
        ))}
      </ul>

      {isOpen && canTakeMoney && (
        <div className="mt-3 flex flex-wrap gap-2">
          {isBooking
            ? canSell && (
                <button type="button" onClick={onSell} className={MAIN_BUTTON}>
                  ใช้ขายรถ
                </button>
              )
            : deposit.balance > 0 && (
                <button type="button" onClick={() => onDo("fee_paid")} className={MAIN_BUTTON}>
                  จ่ายค่าโอนเล่ม
                </button>
              )}
          {deposit.balance > 0 && (
            <button type="button" onClick={() => onDo("refund")} className={BUTTON}>
              {isBooking ? "คืนเงิน" : `คืนส่วนที่เหลือ ${formatPrice(deposit.balance)}`}
            </button>
          )}
          {isBooking && deposit.balance > 0 && (
            <button type="button" onClick={() => onDo("kept")} className={BUTTON}>
              ริบมัดจำ
            </button>
          )}
          {hasAction("payments", "edit") && (
            <button type="button" onClick={() => onDo("receive")} className={BUTTON}>
              รับเพิ่ม
            </button>
          )}
        </div>
      )}
    </article>
  );
}

const MOVEMENTS: Record<DepositMovement["type"], string> = {
  received: "รับเงิน",
  used: "หักเป็นค่ารถ",
  refund: "คืนเงินลูกค้า",
  fee_paid: "จ่ายค่าโอนเล่ม",
  kept: "ร้านเก็บไว้ (ริบ)",
};

function Movement({
  deposit,
  movement: m,
  receipt,
  onChanged,
}: {
  deposit: Deposit;
  movement: DepositMovement;
  receipt: ReactNode;
  onChanged: () => void;
}) {
  const { user, hasAction, hasPermission } = useAuth();
  const [saving, setSaving] = useState(false);
  const isIn = m.type === "received";
  const rejected = m.state === "rejected";
  // Cash is approved in the cash drawer and received money on the payments page: only the rest waits here
  const isPayout = m.type === "refund" || m.type === "fee_paid" || m.type === "kept";
  const waits = m.state === "pending";
  const waitsHere = isPayout && waits && !m.reference;
  const waitsInDrawer = isPayout && waits && !waitsHere;
  const isOwn = m.recorded_by?.id === user?.id;
  const mayApprove = waitsHere && hasAction("payments", "approve_payment") && (!isOwn || hasAction("payments", "approve_own"));

  async function decide(approved: boolean) {
    if (saving) return;
    const what = `${MOVEMENTS[m.type]} ${formatPrice(m.amount)}?`;
    const text = `${deposit.customer.name} · ${deposit.deposit_number}`;
    const no = isOwn ? "ยกเลิก" : "ปฏิเสธ";
    // One's own entry can be taken back without saying why
    const needsReason = !approved && !isOwn;
    const reason = needsReason ? await promptReason({ title: `${no}${what}`, text, confirmText: no }) : "";
    if (reason === null) return;
    const yes = approved ? "อนุมัติ" : "ยกเลิกรายการ";
    if (!needsReason && !(await confirm({ title: `${yes}${what}`, text, confirmText: yes, cancelText: "กลับ" }))) return;
    setSaving(true);
    try {
      await apiFetch(`/deposits/${deposit.id}/payouts/${m.id}/decide`, {
        method: "POST",
        body: JSON.stringify({ approved, ...(reason && { reason }) }),
      });
      toastSuccess(approved ? "อนุมัติแล้ว" : `${no}แล้ว`);
      onChanged();
    } catch (err) {
      alertError(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ");
    } finally {
      setSaving(false);
    }
  }

  const details = [formatDate(m.date), m.channel && m.type !== "used" && (TH.paymentChannel[m.channel] ?? m.channel), m.reference]
    .filter(Boolean)
    .join(" · ");
  return (
    <li className="py-2 text-sm">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className={rejected ? "text-gray-400 line-through" : "font-medium text-gray-900"}>
            {m.type === "used" && m.sale_id ? (
              <Link href={`/sales/${m.sale_id}`} className="hover:underline">
                {MOVEMENTS.used}
              </Link>
            ) : (
              MOVEMENTS[m.type]
            )}
          </p>
          <p className="text-xs text-gray-500">{details}</p>
          {m.notes && <p className="text-xs text-gray-500">{m.notes}</p>}
          {waitsInDrawer &&
            (hasPermission("cash_drawer", "canView") ? (
              <Link href="/cash-drawer" className="text-xs font-semibold text-primary-600 hover:underline">
                อนุมัติที่รายการเบ็ดเตล็ด
              </Link>
            ) : (
              <p className="text-xs text-amber-700">รออนุมัติที่รายการเบ็ดเตล็ด</p>
            ))}
          {m.reject_reason && <p className="text-xs text-red-700">เหตุผลที่ปฏิเสธ: {m.reject_reason}</p>}
          {receipt}
        </div>
        <div className="shrink-0 text-right">
          <p className={`font-semibold tabular-nums ${rejected ? "text-gray-400 line-through" : isIn ? "text-green-700" : "text-red-700"}`}>
            {isIn ? "+" : "-"} {formatPrice(m.amount)}
          </p>
          {m.state !== "approved" && <StatusBadge status={m.state} />}
        </div>
      </div>
      {(mayApprove || (waitsHere && isOwn)) && (
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            disabled={saving}
            onClick={() => decide(false)}
            className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 disabled:opacity-50"
          >
            {isOwn ? "ยกเลิกรายการนี้" : "ปฏิเสธ"}
          </button>
          {mayApprove && (
            <button
              type="button"
              disabled={saving}
              onClick={() => decide(true)}
              className="flex-1 rounded-lg bg-green-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-green-700 disabled:opacity-50"
            >
              อนุมัติ
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function DepositWindow({ doing: { deposit, what }, onClose, onDone }: { doing: Doing; onClose: () => void; onDone: () => void }) {
  const about = (
    <p className="text-sm text-gray-700">
      {deposit.customer.name} · {deposit.deposit_number} · ถืออยู่{" "}
      <span className="font-semibold tabular-nums">{formatPrice(deposit.balance)}</span>
    </p>
  );
  if (what === "bike") {
    return (
      <FormModal open onClose={onClose} title="เลือกรถที่จอง" fullOnPhone>
        <DepositBike deposit={deposit} onSaved={onDone} />
      </FormModal>
    );
  }
  if (what === "receive") {
    return (
      <FormModal open onClose={onClose} title={`รับเงินเพิ่ม: ${DEPOSIT_KINDS[deposit.kind]}`} fullOnPhone>
        <MoneyForm
          amountLabel="จำนวนเงินที่รับ"
          suggested={null}
          channelLabel="รับเป็น"
          buttons={[
            { label: "บันทึกและออกใบเสร็จ", onSave: (money) => receiveMoney({ deposit_id: deposit.id }, money, true).then(onDone) },
            { label: "บันทึกอย่างเดียว", onSave: (money) => receiveMoney({ deposit_id: deposit.id }, money, false).then(onDone) },
          ]}
        >
          {about}
        </MoneyForm>
      </FormModal>
    );
  }
  const { title, button, done } = PAYOUTS[what];
  return (
    <FormModal open onClose={onClose} title={title} fullOnPhone>
      <MoneyForm
        amountLabel="จำนวนเงิน"
        suggested={deposit.balance}
        max={deposit.balance}
        channelLabel={what === "kept" ? undefined : "จ่ายเป็น"}
        notesRequired={what === "kept"}
        notesPlaceholder={what === "kept" ? "เช่น ลูกค้ายกเลิกการจอง" : undefined}
        buttons={[
          {
            label: button,
            onSave: async ({ amount, date, channel, notes, slip }) => {
              await postWithSlip(`/deposits/${deposit.id}/payouts`, { kind: what, amount, paid_on: date, channel, ...(notes && { notes }) }, slip);
              toastSuccess(done);
              onDone();
            },
          },
        ]}
      >
        {about}
        {what === "kept" && <p className="text-sm text-gray-600">เงินส่วนนี้จะเป็นรายได้ของร้าน และไม่คืนลูกค้า</p>}
      </MoneyForm>
    </FormModal>
  );
}
