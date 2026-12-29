import { useState } from "react";
import Link from "next/link";
import { BikeText } from "@/components/Bike";
import { ReceiptAction } from "@/components/ReceiptAction";
import StatusBadge from "@/components/StatusBadge";
import { API_BASE_URL } from "@/lib/api";
import { TH, formatDate, formatPrice, toNum } from "@/lib/format";
import { PAYMENT_STATE_LABELS, paymentState } from "@/lib/paymentStatus";
import {
  cancelledText,
  customerOf,
  detailsOf,
  receiptablesOf,
  sectionsOf,
  soldAt,
  totalOf,
  type BillSection,
  type PaymentDetails,
} from "./bills";
import { isExpected, isWithoutAmount, itemLabel } from "./helpers";
import type { BillPayment, PaymentBill } from "./types";
import { Badge, Button, Card, type Tone } from "@/components/ui";

// Slip images are served by the API host, not the web host
const API_ORIGIN = API_BASE_URL.replace(/\/api\/v1\/?$/, "");
const slipUrl = (path: string) => (path.startsWith("http") ? path : `${API_ORIGIN}${path}`);

const KINDS: Record<PaymentBill["kind"], { label: string; tone: Tone }> = {
  sale: { label: "บิลขายรถ", tone: "blue" },
  contract: { label: "ค่างวด", tone: "amber" },
  wholesale: { label: "ขายส่ง", tone: "green" },
  deposit: { label: "เงินฝาก", tone: "sky" },
  promotion: { label: "ค่าส่งเสริมการขาย", tone: "purple" },
  other: { label: "ไม่มีบิล", tone: "gray" },
};

/** A contract can have a year of slips; the newest are enough to start with */
const MAX_SECTIONS = 5;

/** A decision that is being saved, payment by payment */
export interface Saving {
  ids: string[];
  done: number;
}

interface CardProps {
  /** The list mixes approved, waiting and rejected payments: say which is which */
  showState: boolean;
  /** This user may not approve what they recorded themselves */
  ownEntriesOf?: string;
  saving: Saving | null;
  onShowSlip: (url: string) => void;
  canIssue: boolean;
  /** A receipt was written */
  onReceipt: () => void;
  /** Left out when the user may not approve */
  onApprove?: (bill: PaymentBill, payments: BillPayment[]) => void;
  onReject?: (bill: PaymentBill, payments: BillPayment[]) => void;
}

/** Everything that came in on one sale, contract, wholesale bill, deposit or promotion fee, in one box. */
export function BillCard({ bill, ...props }: CardProps & { bill: PaymentBill }) {
  const [showAll, setShowAll] = useState(false);
  const { sale, contract, wholesale, deposit, promotion, payments, others } = bill;
  const kind = deposit?.kind === "booking" ? { ...KINDS.deposit, label: "มัดจำจองรถ" } : KINDS[bill.kind];
  const cancelled = cancelledText(bill);
  const sections = sectionsOf(bill);
  const visible = showAll ? sections : sections.slice(0, MAX_SECTIONS);
  const sales = contract ? contract.contractSales.flatMap((cs) => cs.sale ?? []) : sale ? [sale] : [];
  const rest = others
    ? (["approved", "pending", "rejected"] as const).flatMap((state) =>
        others[state].count > 0
          ? `${PAYMENT_STATE_LABELS[state]} ${others[state].count} รายการ ${formatPrice(others[state].amount)}`
          : []
      )
    : [];

  return (
    <Card as="article" className="overflow-hidden">
      <header className="flex items-start justify-between gap-3 border-b border-gray-100 bg-gray-50 px-4 py-3">
        <div className="min-w-0 text-xs text-gray-600">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone={kind.tone}>{kind.label}</Badge>
            {contract && (
              <Link href={`/contracts/${contract.id}`} className="font-mono font-semibold text-primary-600 hover:underline">
                {contract.contractNumber}
              </Link>
            )}
            {sale && <span>{soldAt(sale)}</span>}
            {wholesale && (
              <>
                <Link href={`/sales?tab=wholesale&bill=${wholesale.id}`} className="font-semibold text-primary-600 hover:underline">
                  {wholesale.billNumber}
                </Link>
                <span>ครบกำหนด {formatDate(wholesale.dueDate)}</span>
              </>
            )}
            {deposit && (
              <Link href="/sales?tab=deposits" className="font-semibold text-primary-600 hover:underline">
                {deposit.depositNumber}
              </Link>
            )}
            {promotion && (
              <Link href={`/sales?tab=promotion&fee=${promotion.id}`} className="font-semibold text-primary-600 hover:underline">
                {promotion.feeNumber}
              </Link>
            )}
            {cancelled && <span className="font-semibold text-red-700">{cancelled}</span>}
          </p>
          <h2 className="mt-1 text-base font-bold text-gray-900">{customerOf(bill)}</h2>
          {sales.map(({ id, motorcycle }) =>
            motorcycle ? <BikeText key={id} bike={motorcycle} className="mt-0.5" /> : null
          )}
          {sale && <p className="mt-0.5">{TH.paymentMethod[sale.paymentMethod] ?? sale.paymentMethod}</p>}
          {wholesale && (
            <p className="mt-0.5">
              {wholesale.sales.length} คัน รวม {formatPrice(wholesale.total)}
              {wholesale.status === "open" && ` · ค้างชำระ ${formatPrice(wholesale.outstanding)}`}
            </p>
          )}
          {promotion && (
            <>
              <p className="mt-0.5">{promotion.description}</p>
              <p className="mt-0.5">
                รวม {formatPrice(promotion.total)}
                {!promotion.cancelledAt && promotion.outstanding > 0 && ` · ค้างรับ ${formatPrice(promotion.outstanding)}`}
                {promotion.invoiceNumber && ` · ใบกำกับภาษี ${promotion.invoiceNumber}`}
              </p>
            </>
          )}
          {deposit?.motorcycle && <BikeText bike={deposit.motorcycle} className="mt-0.5" />}
          {deposit && !deposit.motorcycle && deposit.wanted && <p className="mt-0.5">รอรถเข้า: {deposit.wanted}</p>}
        </div>
        <div className="shrink-0 text-right text-xs text-gray-500">
          <p className="text-lg font-bold leading-7 tabular-nums text-gray-900">{formatPrice(totalOf(payments))}</p>
          <p>{payments.length} รายการ</p>
          {sales.length === 1 && (
            <Link href={`/sales/${sales[0]!.id}`} className="mt-1 inline-block font-semibold text-primary-600 hover:underline">
              ดูบิลขาย
            </Link>
          )}
        </div>
      </header>

      <div className="divide-y divide-gray-200">
        {visible.map((section) => (
          <Section
            // Once some of it is decided the rest starts over, ticked again
            key={[section.key, ...section.payments.filter((p) => paymentState(p) === "pending").map((p) => p.id)].join()}
            bill={bill}
            section={section}
            showTitle={sections.length > 1 || section.isFinance}
            cancelled={cancelled !== null}
            {...props}
          />
        ))}
      </div>

      {visible.length < sections.length && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="w-full border-t border-gray-100 px-4 py-2.5 text-xs font-semibold text-primary-600 hover:bg-gray-50"
        >
          ดูอีก {sections.length - visible.length} ครั้งที่รับเงิน
        </button>
      )}
      {rest.length > 0 && (
        <p className="border-t border-gray-100 bg-gray-50 px-4 py-2 text-xs text-gray-600">
          รายการอื่นในบิลนี้: {rest.join(" · ")}
        </p>
      )}
    </Card>
  );
}

// ─── One payer, or one slip ───────────────────────────────────────────────────

function Section({
  bill,
  section,
  showTitle,
  cancelled,
  showState,
  ownEntriesOf,
  saving,
  onShowSlip,
  canIssue,
  onReceipt,
  onApprove,
  onReject,
}: CardProps & { bill: PaymentBill; section: BillSection; showTitle: boolean; cancelled: boolean }) {
  const { payments } = section;
  const receiptables = receiptablesOf(bill.payments);
  /** Everything is ticked until someone takes it out */
  const [leftOut, setLeftOut] = useState<string[]>([]);

  // Said once for the whole section when it is the same for every row
  const details = payments.map((p) => detailsOf(p, bill));
  const sharesDetails = details.every((d) => JSON.stringify(d) === JSON.stringify(details[0]));
  const slip = payments[0]!.slipImageUrl;
  const sharesSlip = payments.every((p) => p.slipImageUrl === slip);

  const open = onReject ? payments.filter((p) => paymentState(p) === "pending") : [];
  const isOwn = (p: BillPayment) => !!ownEntriesOf && p.recordedBy?.id === ownEntriesOf;
  const own = open.filter(isOwn);
  // Paid with a deposit whose own money must be approved first; the rest of the bill can go ahead
  const onHold = open.filter((p) => p.paymentChannel === "deposit" && p.deposit?.waiting);
  const mayApprove = open.filter((p) => !isOwn(p) && !onHold.includes(p));
  const ticked = open.filter((p) => !leftOut.includes(p.id));
  const toApprove = ticked.filter((p) => mayApprove.includes(p));
  const canApprove = !!onApprove && !cancelled && mayApprove.length > 0;
  // The finance company still owes it: there is nothing to refuse until it comes in
  const canReject = cancelled || !ticked.some((p) => isExpected(p) && p.purpose === "finance_payout");
  const isSaving = !!saving && open.some((p) => saving.ids.includes(p.id));

  // A finance company can pay the commissions of several motorcycles at once
  const isOneTransfer = section.key.startsWith("slip:") || section.isFinance;
  const partOfSlip = isOneTransfer
    ? payments.find((p) => p.batchTotal !== null && p.batchCount > payments.filter((o) => o.batchId === p.batchId).length)
    : undefined;

  // One button for each receipt that can be written, not one for each row on it
  const receipts = payments.flatMap((p) => receiptables.find((r) => r.id === p.id) ?? []);
  const seen = new Set<string>();
  const receiptRows = receipts.filter((r) => {
    if (!r.receipt && !canIssue) return false;
    const key = r.receipt?.id ?? `${r.date}:${r.payer}`;
    if (seen.has(key) || (!r.receipt && r.channel === "deposit")) return false;
    seen.add(key);
    return true;
  });

  function approveLabel(): string {
    if (isSaving) return saving.ids.length > 1 ? `กำลังบันทึก ${saving.done + 1}/${saving.ids.length}…` : "กำลังบันทึก…";
    if (toApprove.length === 0) return "อนุมัติ";
    if (toApprove.some(isWithoutAmount)) return "กรอกยอดและอนุมัติ";
    const total = formatPrice(totalOf(toApprove));
    if (toApprove.every(isExpected)) return `เงินเข้าแล้ว อนุมัติ ${total}`;
    if (open.length === 1) return `อนุมัติ ${total}`;
    return `อนุมัติ${toApprove.length === open.length ? "ทั้ง" : ""} ${toApprove.length} รายการ ${total}`;
  }

  return (
    <section className="px-4 pb-3 pt-2">
      {showTitle && (
        <h3 className="flex justify-between gap-3 pt-1 text-xs font-semibold text-gray-700">
          <span>{section.title}</span>
          <span className="tabular-nums">{formatPrice(totalOf(payments))}</span>
        </h3>
      )}
      <ul className="divide-y divide-gray-100">
        {payments.map((p, i) => {
          const isTickable = open.length > 1 && open.includes(p);
          const item = (
            <>
              <span className="min-w-0 flex-1 text-gray-900">{itemLabel(p)}</span>
              {showState && <StatusBadge status={paymentState(p)} />}
              <span className="font-semibold tabular-nums text-gray-900">
                {isWithoutAmount(p) ? "ยังไม่กรอกยอด" : formatPrice(p.amount)}
              </span>
            </>
          );
          return (
            <li key={p.id} className="py-2.5 text-sm">
              {isTickable ? (
                <label className="flex cursor-pointer items-center gap-3">
                  <input
                    type="checkbox"
                    checked={!leftOut.includes(p.id)}
                    disabled={!!saving}
                    onChange={(e) =>
                      setLeftOut((ids) => (e.target.checked ? ids.filter((id) => id !== p.id) : [...ids, p.id]))
                    }
                    className="h-5 w-5 shrink-0 rounded border-gray-300 accent-primary-600"
                  />
                  {item}
                </label>
              ) : (
                <div className="flex items-center gap-3">{item}</div>
              )}
              {/* Under the name of the item, not under its checkbox */}
              <div className={isTickable ? "pl-8" : undefined}>
                {toNum(p.withheldTax) > 0 && (
                  <p className="text-xs text-gray-500">
                    หัก ณ ที่จ่าย {formatPrice(toNum(p.withheldTax))} จากยอดเต็ม {formatPrice(toNum(p.amount) + toNum(p.withheldTax))}
                  </p>
                )}
                {!sharesSlip && p.slipImageUrl && <SlipButton path={p.slipImageUrl} onShow={onShowSlip} />}
                {!sharesDetails && <Details details={details[i]!} />}
                {p.taxInvoices.map((inv) => (
                  <Button
                    key={inv.id}
                    onClick={() => window.open(`${API_BASE_URL}/payments/invoices/${inv.id}/print`, "_blank")}
                    variant="link"
                    size="sm"
                    className="mt-1 mr-3"
                  >
                    พิมพ์ใบกำกับ {inv.invoiceNumber}
                  </Button>
                ))}
              </div>
            </li>
          );
        })}
      </ul>

      {((sharesSlip && slip) || sharesDetails || partOfSlip) && (
        <div className="flex items-center gap-3 border-t border-gray-100 pt-2">
          {sharesSlip && slip && <SlipButton path={slip} onShow={onShowSlip} />}
          <div>
            {partOfSlip && (
              <p className="text-xs font-semibold text-amber-700">
                รับเงินครั้งเดียวกัน {partOfSlip.batchCount} รายการ รวม {formatPrice(partOfSlip.batchTotal)}
              </p>
            )}
            {sharesDetails && <Details details={details[0]!} />}
          </div>
        </div>
      )}

      {receiptRows.length > 0 && !cancelled && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {receiptRows.map((r) => (
            <ReceiptAction key={r.id} payment={r} all={receiptables} onIssued={onReceipt} />
          ))}
        </div>
      )}

      {own.length > 0 && !cancelled && (
        <p className="mt-2 text-xs font-medium text-amber-700">
          {own.length === open.length
            ? "คุณเป็นผู้บันทึกรายการนี้ ต้องให้ผู้อื่นเป็นผู้อนุมัติ"
            : `${own.map(itemLabel).join(", ")} คุณเป็นผู้บันทึก ต้องให้ผู้อื่นเป็นผู้อนุมัติ`}
        </p>
      )}
      {onHold.length > 0 && !cancelled && (
        <p className="mt-2 text-xs font-medium text-amber-700">
          ส่วนที่หักจากมัดจำ ต้องอนุมัติเงินมัดจำ {[...new Set(onHold.map((p) => p.deposit!.depositNumber))].join(", ")} ที่รับไว้ก่อน
        </p>
      )}
      {open.length > 0 && (
        <div className="mt-3 flex gap-2.5">
          {canReject && (
            <Button
              onClick={() => onReject!(bill, ticked)}
              disabled={!!saving || ticked.length === 0}
              variant="dangerPlain"
              className="shrink-0"
            >
              ปฏิเสธ
            </Button>
          )}
          {canApprove && (
            <Button
              onClick={() => onApprove!(bill, toApprove)}
              disabled={!!saving || toApprove.length === 0}
              variant="success"
              className="flex-1"
            >
              {approveLabel()}
            </Button>
          )}
        </div>
      )}
    </section>
  );
}

function Details({ details }: { details: PaymentDetails }) {
  return (
    <div className="space-y-0.5 text-xs text-gray-500">
      <p>{details.line}</p>
      {details.rejection && <p className="text-red-700">{details.rejection}</p>}
      {details.note && <p className="whitespace-pre-line">หมายเหตุ: {details.note}</p>}
    </div>
  );
}

function SlipButton({ path, onShow }: { path: string; onShow: (url: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onShow(slipUrl(path))}
      className="shrink-0 cursor-zoom-in transition-opacity hover:opacity-80"
      title="ดูสลิปขนาดใหญ่"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={slipUrl(path)} alt="สลิปโอนเงิน" className="h-16 rounded border border-gray-200 object-contain" />
    </button>
  );
}
