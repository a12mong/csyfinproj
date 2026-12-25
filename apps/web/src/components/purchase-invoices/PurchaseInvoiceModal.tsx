"use client";

import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import FormModal from "@/components/FormModal";
import { apiFetch, API_BASE_URL } from "@/lib/api";
import { countColors, DOCUMENT_TYPES, groupBySku, messageOf, uploadFile } from "@/lib/bikeReceiving";
import { gregorianDate, priceDocument, sameMoney, toBaht, toSatang } from "@/lib/document-math";
import { formatDate, toNum } from "@/lib/format";
import {
  AvailableNoteApi,
  INVOICE_STATUS_LABELS,
  INVOICE_STATUS_STYLES,
  LastPriceApi,
  PurchaseInvoiceApi,
  ReadInvoiceApi,
  ReadInvoiceLineApi,
  StockBikeApi,
} from "@/lib/purchaseInvoices";
import { amountText, type SupplierDefaultsApi } from "@/lib/receiving";
import { alertError, confirm, toastSuccess } from "@/lib/swal";

// ─── Form state (inputs hold text) ────────────────────────────────────────────

const EMPTY_HEADER = {
  invoice_number: "",
  invoice_date: "",
  due_date: "",
  supplier_name: "",
  supplier_tax_id: "",
  supplier_branch: "",
  order_number: "",
  notes: "",
  vat_rate: "7",
};
type Header = typeof EMPTY_HEADER;
type HeaderKey = keyof Header;

type Supplier = Pick<SupplierDefaultsApi, "supplier_name" | "supplier_tax_id" | "supplier_branch">;

const EMPTY_PAPER = { subtotal: "", vat: "", total: "" };
type Paper = typeof EMPTY_PAPER;

/** A bike on the invoice */
interface Row {
  bike: StockBikeApi;
  /** As printed on the invoice */
  price: string;
  engine: string;
  sku: string;
  code: string;
  color: string;
  /** Fields read from a photo that nobody compared with the paper yet */
  check: string[];
  /** What the photo seemed to say, when that differs from the bike's frame number */
  readAs?: string;
}

const text = (v: string | number | null | undefined) => (v == null ? "" : String(v));
const day = (v: string | null) => (v ? v.slice(0, 10) : "");

const makeRow = (bike: StockBikeApi, patch: Partial<Row> = {}): Row => ({
  bike,
  price: "",
  engine: text(bike.engine_number),
  sku: text(bike.model_version),
  code: text(bike.model_code),
  color: text(bike.color),
  check: [],
  ...patch,
});

function headerOf(invoice: PurchaseInvoiceApi): Header {
  return {
    invoice_number: invoice.invoice_number,
    invoice_date: day(invoice.invoice_date),
    due_date: day(invoice.due_date),
    supplier_name: invoice.supplier_name,
    supplier_tax_id: text(invoice.supplier_tax_id),
    supplier_branch: text(invoice.supplier_branch),
    order_number: text(invoice.order_number),
    notes: text(invoice.notes),
    vat_rate: text(invoice.vat_rate),
  };
}

const LINE_PROBLEMS: Record<Exclude<ReadInvoiceLineApi["state"], "matched">, (l: ReadInvoiceLineApi) => string> = {
  on_invoice: (l) => `อยู่ในใบกำกับ ${l.invoice?.invoiceNumber ?? "อื่น"} แล้ว`,
  other_stock: () => "อยู่ในสต็อก แต่ไม่ได้รับผ่านหน้ารับรถ",
  not_received: (l) =>
    l.waiting_note ? `อยู่ในใบรับ ${l.waiting_note} ที่ยังไม่อนุมัติเข้าสต็อก` : "ยังไม่ได้รับเข้าในระบบ",
};

// ─── Small pieces ─────────────────────────────────────────────────────────────

const INPUT =
  "w-full rounded-lg border px-2.5 py-1.5 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 disabled:border-transparent disabled:bg-transparent disabled:px-0 disabled:text-gray-900";
const PLAIN = "border-gray-300 bg-white";
const MARKED = "border-amber-400 bg-amber-50";
const PRIMARY =
  "rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50";
const SECONDARY =
  "rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50";

function Label({ text: label, hint, children }: { text: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-xs text-gray-500">{hint}</span>}
    </label>
  );
}

/** A frame number with the digits that tell bikes apart made to stand out */
function Frame({ number }: { number: string }) {
  return (
    <span className="whitespace-nowrap font-mono text-xs text-gray-500">
      {number.slice(0, -6)}
      <span className="text-sm font-bold text-gray-900">{number.slice(-6)}</span>
    </span>
  );
}

/** Keeps what is typed to itself until the field is left, so that rows don't regroup under the cursor */
function LazyInput({ value, onCommit, ...props }: { value: string; onCommit: (value: string) => void } & Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "onBlur"
>) {
  const [typed, setTyped] = useState(value);
  useEffect(() => setTyped(value), [value]);
  return (
    <input
      type="text"
      {...props}
      value={typed}
      onChange={(e) => setTyped(e.target.value)}
      onBlur={() => typed.trim() !== value && onCommit(typed.trim())}
    />
  );
}

// ─── Modal ────────────────────────────────────────────────────────────────────

interface Props {
  /** Invoice to open; null starts a new one */
  invoiceId: string | null;
  /** A new invoice starts with the bikes of this delivery note */
  fromNoteId?: string | null;
  onClose: () => void;
  onChanged: () => void;
}

/**
 * A purchase tax invoice on one page: received bikes on the left, the invoice on
 * the right. Ticking a bike puts it on the invoice at once.
 */
export default function PurchaseInvoiceModal({ invoiceId, fromNoteId, onClose, onChanged }: Props) {
  const [invoice, setInvoice] = useState<PurchaseInvoiceApi | null>(null);
  const [notes, setNotes] = useState<AvailableNoteApi[] | null>(null);
  const [lastPrices, setLastPrices] = useState<LastPriceApi[]>([]);
  /** Known suppliers with their tax details, best source first */
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [header, setHeader] = useState<Header>(EMPTY_HEADER);
  const [headerCheck, setHeaderCheck] = useState<string[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [includesVat, setIncludesVat] = useState(false);
  const [paper, setPaper] = useState<Paper>(EMPTY_PAPER);
  const [reason, setReason] = useState("");
  /** Lines of the paper that could not be put on the invoice */
  const [leftOut, setLeftOut] = useState<ReadInvoiceLineApi[]>([]);
  const [duplicate, setDuplicate] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState<"draft" | "confirm" | null>(null);
  // The save that was tried; what it still lacks stays on screen until it is filled in
  const [tried, setTried] = useState<"draft" | "confirm" | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  /** A confirmed invoice opens for reading; its costs are in use */
  const [unlocked, setUnlocked] = useState(false);
  const [pane, setPane] = useState<"bikes" | "invoice">(fromNoteId || invoiceId ? "invoice" : "bikes");
  const [moreFields, setMoreFields] = useState(false);

  const editable = !invoice || invoice.status === "draft" || (invoice.status === "confirmed" && unlocked);

  function show(stored: PurchaseInvoiceApi) {
    setInvoice(stored);
    setHeader(headerOf(stored));
    setRows(stored.items.map((it) => makeRow(it.bike, { price: text(it.price) })));
    setIncludesVat(stored.prices_include_vat);
    setPaper({
      subtotal: text(stored.document_subtotal),
      vat: text(stored.document_vat),
      total: text(stored.document_total),
    });
    setReason(text(stored.difference_reason));
    setHeaderCheck([]);
    setLeftOut([]);
    setDirty(false);
  }

  // ── Loading ─────────────────────────────────────────────────────────────────

  useEffect(() => {
    let gone = false;
    (async () => {
      try {
        const [available, stored, noted] = await Promise.all([
          apiFetch<{ data: { notes: AvailableNoteApi[]; last_prices: LastPriceApi[]; suppliers: Supplier[] } }>(
            `/purchase-invoices/available-bikes${invoiceId ? `?invoice_id=${invoiceId}` : ""}`
          ),
          invoiceId ? apiFetch<{ data: PurchaseInvoiceApi }>(`/purchase-invoices/${invoiceId}`) : null,
          // Only a convenience: suppliers from the invoices of the old receiving form
          apiFetch<{ data: SupplierDefaultsApi[] }>("/delivery-notes/suppliers").catch(() => ({ data: [] })),
        ]);
        if (gone) return;
        setSuppliers([
          ...available.data.suppliers,
          ...noted.data.filter((s) => s.document_type === "motorcycle"),
          ...noted.data.filter((s) => s.document_type !== "motorcycle"),
        ]);
        setNotes(available.data.notes);
        setLastPrices(available.data.last_prices);
        if (stored) show(stored.data);
        const from = !invoiceId && available.data.notes.find((n) => n.id === fromNoteId);
        if (from) {
          setRows(from.bikes.map((b) => makeRow(b)));
          setHeader((h) => ({ ...h, supplier_name: h.supplier_name || from.supplier_name }));
          setDirty(true);
        }
      } catch (err) {
        if (!gone) setLoadError(messageOf(err, "โหลดข้อมูลไม่สำเร็จ"));
      }
    })();
    return () => {
      gone = true;
    };
  }, [invoiceId, fromNoteId]);

  // The tax details of a supplier the shop bought from before
  useEffect(() => {
    if (!editable) return;
    const known = suppliers.find((s) => s.supplier_name === header.supplier_name.trim() && s.supplier_tax_id);
    if (!known) return;
    setHeader((h) => ({
      ...h,
      supplier_tax_id: h.supplier_tax_id || text(known.supplier_tax_id),
      supplier_branch: h.supplier_branch || text(known.supplier_branch),
    }));
  }, [editable, suppliers, header.supplier_name]);

  // ── Choosing bikes ──────────────────────────────────────────────────────────

  const chosen = useMemo(() => new Set(rows.map((r) => r.bike.id)), [rows]);
  /** What was typed or read for bikes taken off again, for when they are put back */
  const taken = useRef(new Map<string, Row>());

  function toggle(bikes: StockBikeApi[], on: boolean, supplier?: string) {
    setDirty(true);
    if (!on) rows.filter((r) => bikes.some((b) => b.id === r.bike.id)).forEach((r) => taken.current.set(r.bike.id, r));
    setRows((before) => {
      if (!on) return before.filter((r) => !bikes.some((b) => b.id === r.bike.id));
      const added = bikes
        .filter((b) => !before.some((r) => r.bike.id === b.id))
        .map((b) => {
          const known = taken.current.get(b.id);
          if (known) return known;
          // One SKU has one price on an invoice
          const same = before.filter((r) => r.sku && r.sku === b.model_version);
          const price = same.length > 0 && same.every((r) => r.price === same[0]!.price) ? same[0]!.price : "";
          return makeRow(b, { price });
        });
      return [...before, ...added];
    });
    if (on && supplier) setHeader((h) => ({ ...h, supplier_name: h.supplier_name || supplier }));
  }

  function change(ids: string[], patch: Partial<Row>, checked: string[]) {
    setDirty(true);
    setRows((all) =>
      all.map((r) =>
        ids.includes(r.bike.id) ? { ...r, ...patch, check: r.check.filter((c) => !checked.includes(c)) } : r
      )
    );
  }

  const setField = (key: HeaderKey, value: string) => {
    setDirty(true);
    setHeader((h) => ({ ...h, [key]: value }));
    setHeaderCheck((c) => c.filter((k) => k !== key));
  };

  // ── Reading the paper ───────────────────────────────────────────────────────

  async function readFile(picked: File) {
    setReading(true);
    setTried(null);
    setSaveError(null);
    try {
      setFile(picked);
      setDirty(true);
      applyReading(await uploadFile<ReadInvoiceApi>("/purchase-invoices/read", picked));
    } catch (err) {
      // The picture is still worth keeping with an invoice that is typed by hand
      alertError(`${messageOf(err, "อ่านเอกสารไม่สำเร็จ")} รูปจะแนบไว้กับใบกำกับนี้`);
    } finally {
      setReading(false);
    }
  }

  function applyReading(doc: ReadInvoiceApi) {
    const mine = (l: ReadInvoiceLineApi) =>
      l.bike !== null && (l.state === "matched" || (l.state === "on_invoice" && l.invoice?.id === invoice?.id));
    const lines = doc.bikes.filter(mine);
    setRows((before) => {
      const kept = before.filter((r) => !lines.some((l) => l.bike!.id === r.bike.id));
      return [
        ...kept,
        ...lines.map((l) => {
          const bike = l.bike!;
          const old = before.find((r) => r.bike.id === bike.id);
          return makeRow(bike, {
            price: text(l.price) || old?.price || "",
            engine: l.engine_number || old?.engine || text(bike.engine_number),
            sku: l.model_version || text(bike.model_version),
            code: l.model_code || text(bike.model_code),
            color: text(bike.color) || text(l.color),
            // The frame number was scanned from the bike itself
            check: l.check.flatMap((c) => {
              // What the bike already has was checked when it was received
              const proven =
                (c === "engine_number" && l.engine_number && l.engine_number === bike.engine_number) ||
                (c === "model_version" && l.model_version && l.model_version === bike.model_version);
              return !proven && CHECKS[c] ? [CHECKS[c]!] : [];
            }),
            readAs: l.misread ? l.chassis_number : undefined,
          });
        }),
      ];
    });
    setLeftOut(doc.bikes.filter((l) => !mine(l)));
    setHeader((h) => {
      const next = { ...h };
      for (const key of Object.keys(EMPTY_HEADER) as HeaderKey[]) {
        const value = key === "notes" ? null : doc[key];
        if (value != null && value !== "") next[key] = text(value);
      }
      // Not readable on every paper, but whoever brought the bikes sent it
      const from = notes?.find((n) => n.bikes.some((b) => lines.some((l) => l.bike!.id === b.id)));
      if (!next.supplier_name && from) next.supplier_name = from.supplier_name;
      return next;
    });
    setHeaderCheck([
      ...doc.check,
      ...(["invoice_number", "invoice_date"] as const).filter((key) => !doc[key]),
    ]);
    // The supplier's layout prints prices before VAT
    setIncludesVat(false);
    setPaper({
      subtotal: text(doc.document_subtotal),
      vat: text(doc.document_vat),
      total: text(doc.document_total),
    });
    setDuplicate(
      doc.existing_invoice && doc.existing_invoice.id !== invoice?.id ? doc.existing_invoice.invoice_number : null
    );
    setPane("invoice");
  }

  // ── Totals ──────────────────────────────────────────────────────────────────

  const vatRate = toNum(header.vat_rate);
  const typed = (v: string) => (v.trim() ? toNum(v) : null);
  const priced = priceDocument({
    lines: rows.map((r) => ({ price: toNum(r.price), quantity: 1 })),
    vatRate,
    includesVat,
    paper: { subtotal: typed(paper.subtotal), vat: typed(paper.vat), total: typed(paper.total) },
  });
  const lineOf = new Map(rows.map((r, i) => [r.bike.id, priced.lines[i]!]));
  const hasPaper = Object.values(paper).some((v) => v.trim());
  const agrees = hasPaper && !priced.inconsistent && !priced.differs;
  const unpriced = rows.filter((r) => toNum(r.price) <= 0).length;
  // Prices that add up to the paper were read right
  const marks =
    headerCheck.length +
    rows.reduce((n, r) => n + r.check.filter((c) => c === "engine" || (c === "price" && !agrees)).length, 0) +
    // One field for all bikes of a SKU
    new Set(rows.filter((r) => r.check.includes("sku")).map((r) => r.sku)).size;

  // ── Saving ──────────────────────────────────────────────────────────────────

  function problemOf(confirming: boolean): string | null {
    if (!header.invoice_number.trim()) return "กรุณากรอกเลขที่ใบกำกับภาษี";
    if (!header.supplier_name.trim()) return "กรุณากรอกผู้จำหน่าย";
    if (!confirming) return null;
    if (rows.length === 0) return "ยังไม่ได้เลือกรถเข้าใบกำกับ";
    if (!header.invoice_date) return "กรุณากรอกวันที่ในใบกำกับภาษี";
    if (unpriced > 0) return `ยังไม่ได้ใส่ราคาของรถ ${unpriced} คัน`;
    const noEngine = rows.find((r) => !r.engine.trim());
    if (noEngine) return `ยังไม่ได้ใส่เลขเครื่องยนต์ของคัน ${noEngine.bike.chassis_number}`;
    if (!hasPaper) return "กรอกยอดจากใบกำกับอย่างน้อยหนึ่งช่อง เพื่อเช็คว่ารถและราคาครบ";
    if (priced.inconsistent) return "ยอดตามใบกำกับไม่ลงตัว: ก่อน VAT บวก VAT ต้องเท่ากับยอดรวม";
    if (marks > 0) return `ยังมีช่องสีเหลือง ${marks} ช่องที่ต้องเทียบกับใบกำกับก่อน`;
    if (priced.differs && !reason.trim()) return "ยอดไม่ตรงกับใบกำกับ แก้ให้ตรง หรือใส่เหตุผลใต้ยอดรวมก่อนยืนยัน";
    return null;
  }

  async function save(confirming: boolean) {
    setTried(confirming ? "confirm" : "draft");
    setSaveError(null);
    if (problemOf(confirming)) {
      setPane("invoice");
      return;
    }
    if (confirming) {
      const ok = await confirm({
        title: `บันทึกต้นทุนให้รถ ${rows.length} คัน?`,
        text: `ก่อน VAT ${amountText(priced.totals.subtotal)} + VAT ${amountText(priced.totals.vat)} = ${amountText(priced.totals.total)}${
          priced.differs ? " ซึ่งไม่ตรงกับยอดของรถที่เลือก" : ""
        }`,
        confirmText: "บันทึกต้นทุน",
        icon: priced.differs ? "warning" : "question",
      });
      if (!ok) return;
    }

    setSaving(confirming ? "confirm" : "draft");
    const optional = (v: string) => v.trim() || null;
    try {
      const { data: stored } = await apiFetch<{ data: PurchaseInvoiceApi }>(
        invoice ? `/purchase-invoices/${invoice.id}` : "/purchase-invoices",
        {
          method: invoice ? "PUT" : "POST",
          body: JSON.stringify({
            invoice_number: header.invoice_number.trim(),
            supplier_name: header.supplier_name.trim(),
            supplier_tax_id: optional(header.supplier_tax_id),
            supplier_branch: optional(header.supplier_branch),
            invoice_date: optional(header.invoice_date),
            due_date: optional(header.due_date),
            order_number: optional(header.order_number),
            notes: optional(header.notes),
            vat_rate: vatRate,
            prices_include_vat: includesVat,
            document_subtotal: typed(paper.subtotal),
            document_vat: typed(paper.vat),
            document_total: typed(paper.total),
            difference_reason: priced.differs ? optional(reason) : null,
            items: rows.map((r) => ({
              motorcycle_id: r.bike.id,
              price: typed(r.price),
              engine_number: optional(r.engine),
              model_version: optional(r.sku),
              model_code: optional(r.code),
              color: optional(r.color),
            })),
            confirm: confirming,
            ...(invoice && { expected_updated_at: invoice.updated_at }),
          }),
        }
      );
      onChanged();
      if (file) {
        try {
          await uploadFile(`/purchase-invoices/${stored.id}/files`, file);
        } catch (err) {
          // Saved, but without its picture: stay here so that it can be added
          show(stored);
          setUnlocked(true);
          alertError(`บันทึกใบกำกับแล้ว แต่แนบรูปไม่สำเร็จ: ${messageOf(err, "ลองใหม่อีกครั้ง")}`);
          return;
        }
      }
      toastSuccess(confirming ? `บันทึกต้นทุนให้รถ ${rows.length} คันแล้ว` : "บันทึกร่างแล้ว");
      onClose();
    } catch (err) {
      setSaveError(messageOf(err, "บันทึกไม่สำเร็จ"));
    } finally {
      setSaving(null);
    }
  }

  async function cancelInvoice() {
    if (!invoice) return;
    const draft = invoice.status === "draft";
    const ok = await confirm({
      title: draft ? "ทิ้งร่างใบกำกับนี้?" : "ยกเลิกใบกำกับนี้?",
      text: draft
        ? "รถในร่างนี้จะกลับไปรอใบกำกับ"
        : `ต้นทุนของรถ ${invoice.items.length} คันจะถูกล้าง และรถกลับไปรอใบกำกับใหม่ ย้อนกลับไม่ได้`,
      confirmText: draft ? "ทิ้งร่าง" : "ยกเลิกใบกำกับ",
      cancelText: "กลับ",
      icon: "warning",
    });
    if (!ok) return;
    try {
      await apiFetch(`/purchase-invoices/${invoice.id}/cancel`, { method: "POST" });
      onChanged();
      toastSuccess(draft ? "ทิ้งร่างแล้ว" : "ยกเลิกใบกำกับแล้ว");
      onClose();
    } catch (err) {
      alertError(messageOf(err, "ยกเลิกไม่สำเร็จ"));
    }
  }

  const asking = useRef(false);
  async function close() {
    if (saving || asking.current) return;
    if (dirty && editable) {
      asking.current = true;
      const leave = await confirm({
        title: "ปิดโดยไม่บันทึก?",
        text: "สิ่งที่เลือกและกรอกไว้จะหายไป",
        confirmText: "ปิดเลย",
        cancelText: "กลับไปทำต่อ",
        icon: "warning",
      });
      asking.current = false;
      if (!leave) return;
    }
    onClose();
  }

  // ── Render ──────────────────────────────────────────────────────────────────

  const headerInput = (key: HeaderKey, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <input
      type="text"
      value={header[key]}
      onChange={(e) => setField(key, e.target.value)}
      {...props}
      className={`${INPUT} ${headerCheck.includes(key) ? MARKED : PLAIN}`}
    />
  );
  const dateInput = (key: "invoice_date" | "due_date") =>
    headerInput(key, {
      type: "date",
      onBlur: (e) => {
        const fixed = gregorianDate(e.target.value);
        if (fixed !== e.target.value) setField(key, fixed);
      },
    });
  const thai = (iso: string) => (iso ? formatDate(iso) : undefined);

  const title = invoice ? `ใบกำกับภาษีซื้อ ${invoice.invoice_number}` : "บันทึกใบกำกับภาษีซื้อ";
  const error = saveError ?? (tried && problemOf(tried === "confirm"));
  const footer = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      {error && (
        <p role="alert" className="w-full rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {error}
        </p>
      )}
      <p className="text-sm text-gray-700">
        <span className="font-semibold">{rows.length} คัน</span> · รวม VAT{" "}
        <span className="font-semibold tabular-nums">{amountText(priced.calculated.total)}</span>{" "}
        {rows.length > 0 && hasPaper && (
          <span className={agrees ? "font-medium text-green-700" : "font-medium text-red-700"}>
            {agrees ? "✓ ตรงกับใบกำกับ" : "ไม่ตรงกับใบกำกับ"}
          </span>
        )}
      </p>
      {editable ? (
        <div className="flex w-full gap-2 whitespace-nowrap sm:w-auto">
          {invoice?.status !== "confirmed" && (
            <button type="button" onClick={() => save(false)} disabled={saving !== null || reading} className={SECONDARY}>
              {saving === "draft" ? "กำลังบันทึก…" : "บันทึกร่าง"}
            </button>
          )}
          <button
            type="button"
            onClick={() => save(true)}
            disabled={saving !== null || reading}
            className={`${PRIMARY} flex-1 sm:flex-none`}
          >
            {saving === "confirm" ? "กำลังบันทึก…" : "ยืนยันและบันทึกต้นทุน"}
          </button>
        </div>
      ) : (
        invoice?.status === "confirmed" && (
          <button type="button" onClick={() => setUnlocked(true)} className={SECONDARY}>
            แก้ไข
          </button>
        )
      )}
    </div>
  );

  const loading = !loadError && (!notes || (invoiceId !== null && !invoice));

  return (
    <FormModal
      open
      onClose={close}
      title={title}
      maxWidth={editable ? "max-w-7xl" : "max-w-4xl"}
      fullOnPhone
      footer={loading || loadError ? undefined : footer}
    >
      {loadError ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {loadError}
        </p>
      ) : loading ? (
        <div className="space-y-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />
          ))}
        </div>
      ) : (
        <>
          {editable && (
            <div className="mb-4 flex rounded-lg bg-gray-100 p-1 lg:hidden">
              {(
                [
                  ["bikes", "เลือกรถ"],
                  ["invoice", `ใบกำกับ (${rows.length} คัน)`],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => setPane(value)}
                  className={`flex-1 rounded-md px-3 py-2 text-sm font-semibold ${
                    pane === value ? "bg-white text-gray-900 shadow-sm" : "text-gray-500"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className={editable ? "grid gap-6 lg:grid-cols-12" : ""}>
            {editable && (
              <div className={`${pane === "bikes" ? "" : "hidden"} lg:col-span-4 lg:block`}>
                <Picker notes={notes ?? []} chosen={chosen} openNoteId={fromNoteId ?? null} onToggle={toggle} />
              </div>
            )}

            <div className={`${editable && pane !== "invoice" ? "hidden" : ""} space-y-5 lg:col-span-8 lg:block`}>
              {invoice && (
                <div className="flex flex-wrap items-center gap-3 text-sm text-gray-600">
                  <span
                    className={`rounded-full px-2.5 py-1 text-xs font-medium ${INVOICE_STATUS_STYLES[invoice.status]}`}
                  >
                    {INVOICE_STATUS_LABELS[invoice.status]}
                  </span>
                  <span>บันทึกโดย {invoice.confirmed_by?.name ?? invoice.created_by?.name ?? "—"}</span>
                  {invoice.status !== "cancelled" && (
                    <button type="button" onClick={cancelInvoice} className="font-medium text-red-600 hover:text-red-700">
                      {invoice.status === "draft" ? "ทิ้งร่าง" : "ยกเลิกใบกำกับ"}
                    </button>
                  )}
                </div>
              )}

              <PaperFile
                invoice={invoice}
                file={file}
                editable={editable}
                reading={reading}
                onFile={readFile}
                onRemove={() => setFile(null)}
              />

              {duplicate && (
                <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                  ใบกำกับเลขที่ {duplicate} บันทึกไว้ในระบบแล้ว
                </p>
              )}
              {marks > 0 && editable && (
                <p className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800">
                  ช่องสีเหลือง {marks} ช่องอ่านจากรูป เทียบกับใบกำกับก่อนยืนยัน
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderCheck([]);
                      setRows((all) => all.map((r) => ({ ...r, check: [] })));
                    }}
                    className="font-medium text-green-700 hover:text-green-800"
                  >
                    ✓ เทียบแล้ว ตรงทุกช่อง
                  </button>
                </p>
              )}

              <fieldset disabled={!editable} className="space-y-5">
                <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                  <Label text="เลขที่ใบกำกับภาษี">{headerInput("invoice_number")}</Label>
                  <Label text="วันที่" hint={thai(header.invoice_date)}>
                    {dateInput("invoice_date")}
                  </Label>
                  <Label text="ครบกำหนดชำระ" hint={thai(header.due_date)}>
                    {dateInput("due_date")}
                  </Label>
                  <Label text="ผู้จำหน่าย">
                    {headerInput("supplier_name", { list: "invoice-suppliers" })}
                    <datalist id="invoice-suppliers">
                      {[...new Set(suppliers.map((s) => s.supplier_name))].map((name) => (
                        <option key={name} value={name} />
                      ))}
                    </datalist>
                  </Label>
                  <Label
                    text="เลขผู้เสียภาษีของผู้จำหน่าย"
                    hint={
                      editable && header.supplier_tax_id && !/^\d{13}$/.test(header.supplier_tax_id.replace(/\D/g, "")) ? (
                        <span className="text-amber-700">ปกติมี 13 หลัก</span>
                      ) : undefined
                    }
                  >
                    {headerInput("supplier_tax_id", { inputMode: "numeric" })}
                  </Label>
                  <Label text="สำนักงานใหญ่ / สาขา">{headerInput("supplier_branch")}</Label>
                  {moreFields && (
                    <>
                      <Label text="เลขที่ใบสั่งซื้อ">{headerInput("order_number")}</Label>
                      <Label text="หมายเหตุ">{headerInput("notes")}</Label>
                    </>
                  )}
                </div>
              </fieldset>
              <button
                type="button"
                onClick={() => setMoreFields((v) => !v)}
                className="!mt-2 text-xs font-medium text-primary-600 hover:text-primary-700"
              >
                {moreFields ? "ซ่อนใบสั่งซื้อและหมายเหตุ" : "เพิ่มใบสั่งซื้อหรือหมายเหตุ"}
              </button>

              {leftOut.length > 0 && (
                <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                  <p className="font-medium">มีในใบกำกับอีก {leftOut.length} คันที่ใส่ให้ไม่ได้</p>
                  <ul className="mt-1 space-y-0.5">
                    {leftOut.map((l) => (
                      <li key={l.chassis_number}>
                        <span className="font-mono">{l.chassis_number}</span>{" "}
                        {l.state !== "matched" && LINE_PROBLEMS[l.state](l)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <fieldset disabled={!editable} className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-gray-900">รถในใบกำกับ {rows.length} คัน</h3>
                  {editable && (
                    <label className="flex items-center gap-2 whitespace-nowrap text-sm text-gray-700">
                      <input
                        type="checkbox"
                        checked={includesVat}
                        onChange={(e) => {
                          setIncludesVat(e.target.checked);
                          setDirty(true);
                        }}
                        className="h-4 w-4 rounded border-gray-300 text-primary-600"
                      />
                      ราคาที่กรอกรวม VAT แล้ว
                    </label>
                  )}
                </div>
                {rows.length === 0 ? (
                  <p className="rounded-xl border-2 border-dashed border-gray-200 px-4 py-10 text-center text-sm text-gray-500">
                    ติ๊กรถจากรายการที่รับแล้ว รถจะมาอยู่ตรงนี้ทันที หรือถ่ายรูปใบกำกับให้ระบบเลือกให้
                  </p>
                ) : (
                  groupBySku(rows, (r) => ({ sku: r.sku, chassis: r.bike.chassis_number })).map((group) => (
                    <Group
                      key={group.key}
                      sku={group.sku}
                      rows={group.rows}
                      lineOf={lineOf}
                      includesVat={includesVat}
                      pricesProven={agrees}
                      editable={editable}
                      last={lastPrices.find((p) => p.model_version === group.sku)}
                      onChange={change}
                      onRemove={(bike) => toggle([bike], false)}
                    />
                  ))
                )}

                <TotalsBox
                  priced={priced}
                  paper={paper}
                  marked={headerCheck}
                  hasPaper={hasPaper}
                  agrees={agrees}
                  vatRate={header.vat_rate}
                  reason={reason}
                  onVatRate={(v) => setField("vat_rate", v)}
                  onPaper={(key, value) => {
                    setDirty(true);
                    setPaper((p) => ({ ...p, [key]: value }));
                    setHeaderCheck((c) => c.filter((k) => k !== `document_${key}`));
                  }}
                  onReason={(v) => {
                    setDirty(true);
                    setReason(v);
                  }}
                />
              </fieldset>
            </div>
          </div>
        </>
      )}
    </FormModal>
  );
}

/** Marks of the reader → fields of a row. The frame number needs none: it was scanned. */
const CHECKS: Record<string, string> = {
  engine_number: "engine",
  model_version: "sku",
  unit_cost: "price",
};

// ─── Left: received bikes ─────────────────────────────────────────────────────

function Picker({
  notes,
  chosen,
  openNoteId,
  onToggle,
}: {
  notes: AvailableNoteApi[];
  chosen: Set<string>;
  openNoteId: string | null;
  onToggle: (bikes: StockBikeApi[], on: boolean, supplier?: string) => void;
}) {
  const [search, setSearch] = useState("");
  /** Notes the user opened or closed; the others follow the default */
  const [opened, setOpened] = useState<Record<string, boolean>>({});

  const wanted = search.trim().toLowerCase();
  const shown = notes
    .map((note) => {
      const whole = [note.note_number, note.supplier_doc_number, note.supplier_name].some((v) =>
        v?.toLowerCase().includes(wanted)
      );
      const bikes =
        !wanted || whole
          ? note.bikes
          : note.bikes.filter((b) =>
              [b.chassis_number, b.engine_number, b.model_version, b.model, b.color].some((v) =>
                v?.toLowerCase().includes(wanted)
              )
            );
      return { note, bikes };
    })
    .filter(({ bikes }) => bikes.length > 0);

  return (
    <div className="lg:sticky lg:top-4">
      <h3 className="mb-2 text-sm font-semibold text-gray-900">รถที่รับแล้ว ยังไม่มีใบกำกับ</h3>
      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="ค้นหาเลขตัวถัง SKU สี เลขใบส่งของ"
        aria-label="ค้นหารถที่รับแล้ว"
        className={`${INPUT} ${PLAIN} mb-3`}
      />
      {shown.length === 0 ? (
        <p className="rounded-xl border border-gray-200 px-4 py-8 text-center text-sm text-gray-500">
          {wanted ? "ไม่พบรถที่ค้นหา" : "ไม่มีรถที่รอใบกำกับ รถจะมาอยู่ตรงนี้หลังอนุมัติใบรับรถ"}
        </p>
      ) : (
        <div className="space-y-3 lg:max-h-[65vh] lg:overflow-y-auto lg:pr-1">
          {shown.map(({ note, bikes }) => {
            const picked = bikes.filter((b) => chosen.has(b.id)).length;
            const open = wanted
              ? true
              : (opened[note.id] ?? (notes.length <= 3 || note.id === openNoteId || picked > 0));
            return (
              <section key={note.id} className="rounded-xl border border-gray-200">
                <div className="flex items-start gap-3 bg-gray-50 px-3 py-2.5">
                  <input
                    type="checkbox"
                    aria-label={`เลือกทั้งใบ ${note.note_number}`}
                    checked={picked === bikes.length}
                    ref={(box) => {
                      if (box) box.indeterminate = picked > 0 && picked < bikes.length;
                    }}
                    onChange={() => onToggle(bikes, picked < bikes.length, note.supplier_name)}
                    className="mt-0.5 h-5 w-5 shrink-0 rounded border-gray-300 text-primary-600"
                  />
                  <button
                    type="button"
                    onClick={() => setOpened((o) => ({ ...o, [note.id]: !open }))}
                    aria-expanded={open}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="flex justify-between gap-2 text-sm font-semibold text-gray-900">
                      <span>ใบส่งของ {note.supplier_doc_number ?? note.note_number}</span>
                      <span className="shrink-0 text-xs font-medium text-gray-500">
                        {picked > 0 ? `เลือก ${picked}/${bikes.length}` : `${bikes.length} คัน`} {open ? "▴" : "▾"}
                      </span>
                    </span>
                    <span className="block truncate text-xs text-gray-500">
                      {formatDate(note.received_date)} · {note.note_number}
                      {note.total_bikes > note.bikes.length &&
                        ` · อีก ${note.total_bikes - note.bikes.length} คันอยู่ในใบกำกับอื่นแล้ว`}
                    </span>
                  </button>
                </div>
                {open && (
                  <ul className="divide-y divide-gray-50">
                    {bikes.map((bike) => {
                      const on = chosen.has(bike.id);
                      return (
                        <li key={bike.id}>
                          <label
                            className={`flex cursor-pointer items-center gap-3 px-3 py-2 transition-colors ${
                              on ? "bg-primary-50" : "hover:bg-gray-50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => onToggle([bike], !on, note.supplier_name)}
                              className="h-5 w-5 shrink-0 rounded border-gray-300 text-primary-600"
                            />
                            <span className="min-w-0 flex-1">
                              <Frame number={bike.chassis_number} />
                              <span className="block truncate text-xs text-gray-500">
                                {[bike.model_version, bike.model, bike.color].filter(Boolean).join(" · ")}
                                {bike.status === "sold" && <span className="text-amber-700"> · ขายแล้ว</span>}
                              </span>
                            </span>
                            {on && <span className="text-xs font-medium text-primary-700">ในใบกำกับ</span>}
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Right: the invoice ───────────────────────────────────────────────────────

function PaperFile({
  invoice,
  file,
  editable,
  reading,
  onFile,
  onRemove,
}: {
  invoice: PurchaseInvoiceApi | null;
  file: File | null;
  editable: boolean;
  reading: boolean;
  onFile: (file: File) => void;
  onRemove: () => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const stored = invoice?.files ?? [];
  if (!editable && stored.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-3">
      {editable && (
        <label
          className={`rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white transition-colors ${
            reading ? "opacity-60" : "cursor-pointer hover:bg-primary-700"
          }`}
        >
          {reading ? "กำลังอ่านใบกำกับ…" : "ถ่ายรูป / เลือกไฟล์ใบกำกับ"}
          <input
            type="file"
            accept={DOCUMENT_TYPES}
            className="hidden"
            disabled={reading}
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = "";
              if (picked) onFile(picked);
            }}
          />
        </label>
      )}
      {stored.map((f, i) => (
        <a
          key={f.id}
          href={`${API_BASE_URL}/purchase-invoices/${invoice!.id}/files/${f.id}`}
          target="_blank"
          rel="noreferrer"
          className="text-sm font-medium text-primary-600 hover:text-primary-700"
        >
          เปิดดูเอกสาร{stored.length > 1 ? ` ${i + 1}` : ""}
        </a>
      ))}
      {file && preview ? (
        <span className="text-sm text-gray-600">
          <a href={preview} target="_blank" rel="noreferrer" className="font-medium text-primary-600 hover:text-primary-700">
            {file.name}
          </a>{" "}
          <button type="button" onClick={onRemove} aria-label="ไม่แนบไฟล์นี้" className="text-red-500 hover:text-red-700">
            ✕
          </button>
        </span>
      ) : (
        editable && stored.length === 0 && (
          <span className="text-xs text-gray-500">รูปหรือ PDF ระบบกรอกและเลือกรถที่ตรงกันให้ หรือกรอกเองด้านล่าง</span>
        )
      )}
    </div>
  );
}

type Line = { unitCost: number; unitVat: number; total: number };

function Group({
  sku,
  rows,
  lineOf,
  includesVat,
  pricesProven,
  editable,
  last,
  onChange,
  onRemove,
}: {
  sku: string | null;
  rows: Row[];
  lineOf: Map<string, Line>;
  includesVat: boolean;
  pricesProven: boolean;
  editable: boolean;
  last?: LastPriceApi;
  onChange: (ids: string[], patch: Partial<Row>, checked: string[]) => void;
  onRemove: (bike: StockBikeApi) => void;
}) {
  const ids = rows.map((r) => r.bike.id);
  const samePrice = rows.every((r) => r.price === rows[0]!.price);
  const [apart, setApart] = useState(false);
  const perBike = apart || !samePrice;
  const priceMarked = !pricesProven && rows.some((r) => r.check.includes("price"));
  const models = [...new Set(rows.map((r) => r.bike.model))].join(", ");
  const showLast =
    editable && last && last.includes_vat === includesVat && !rows.every((r) => toNum(r.price) === last.price);

  return (
    <section className="overflow-hidden rounded-xl border border-gray-200">
      <div className="grid grid-cols-2 items-end gap-3 bg-gray-50 px-3 py-3 md:grid-cols-12">
        <div className="md:col-span-3">
          <Label text="SKU (แบบ/Version)">
            <LazyInput
              value={sku ?? ""}
              onCommit={(v) => onChange(ids, { sku: v.toUpperCase().replace(/\s+/g, "") }, ["sku"])}
              placeholder="ตามใบกำกับ"
              className={`${INPUT} ${rows.some((r) => r.check.includes("sku")) ? MARKED : PLAIN} font-mono uppercase placeholder:font-sans placeholder:normal-case`}
            />
          </Label>
        </div>
        <div className="text-sm md:col-span-4 md:pb-1.5">
          <p className="truncate font-medium text-gray-900">{models}</p>
          <p className="text-xs text-gray-500">
            {rows.length} คัน · {countColors(rows.map((r) => r.color || null))}
          </p>
        </div>
        <div className="col-span-2 md:col-span-5">
          <Label text={`ราคาต่อคัน ${includesVat ? "รวม VAT" : "ก่อน VAT"}`}>
            <input
              type="number"
              inputMode="decimal"
              min={0}
              step={0.01}
              value={samePrice ? rows[0]!.price : ""}
              placeholder={samePrice ? "ตามใบกำกับ" : "แต่ละคันราคาไม่เท่ากัน"}
              onChange={(e) => onChange(ids, { price: e.target.value }, ["price"])}
              className={`${INPUT} ${priceMarked || rows.some((r) => toNum(r.price) <= 0) ? MARKED : PLAIN} text-right font-semibold tabular-nums`}
            />
          </Label>
          {editable && (
            <p className="mt-1 flex justify-between gap-3 text-xs">
              {showLast ? (
                <button
                  type="button"
                  onClick={() => onChange(ids, { price: String(last.price) }, ["price"])}
                  className="font-medium text-primary-600 hover:text-primary-700"
                >
                  ใช้ราคาครั้งก่อน {amountText(last.price)}
                </button>
              ) : (
                <span />
              )}
              {rows.length > 1 && samePrice && (
                <button type="button" onClick={() => setApart((v) => !v)} className="text-gray-500 hover:text-gray-700">
                  {apart ? "ใช้ราคาเดียวกัน" : "แยกราคารายคัน"}
                </button>
              )}
            </p>
          )}
        </div>
      </div>
      <ul className="divide-y divide-gray-100">
        {rows.map((r) => {
          const line = lineOf.get(r.bike.id)!;
          return (
            <li key={r.bike.id} className="grid grid-cols-2 items-center gap-x-3 gap-y-1.5 px-3 py-2 md:grid-cols-12">
              <div className="md:col-span-3">
                <Frame number={r.bike.chassis_number} />
                <span className="block truncate text-xs text-gray-500">
                  {[r.color, r.bike.note && `ใบส่งของ ${r.bike.note.supplier_doc_number ?? r.bike.note.note_number}`]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {r.readAs && <span className="block text-xs text-amber-700">ในรูปอ่านได้ {r.readAs}</span>}
              </div>
              <input
                type="text"
                aria-label={`เลขเครื่องยนต์ คัน ${r.bike.chassis_number.slice(-6)}`}
                placeholder="เลขเครื่องยนต์"
                value={r.engine}
                onChange={(e) => onChange([r.bike.id], { engine: e.target.value.toUpperCase() }, ["engine"])}
                className={`${INPUT} ${
                  r.check.includes("engine") || !r.engine.trim() ? MARKED : PLAIN
                } font-mono placeholder:font-sans md:col-span-3`}
              />
              <div className="col-span-2 flex items-center justify-end gap-3 text-right text-xs text-gray-500 md:col-span-6">
                {perBike && editable ? (
                  <input
                    type="number"
                    inputMode="decimal"
                    min={0}
                    step={0.01}
                    aria-label={`ราคา คัน ${r.bike.chassis_number.slice(-6)}`}
                    value={r.price}
                    onChange={(e) => onChange([r.bike.id], { price: e.target.value }, ["price"])}
                    className={`${INPUT} ${toNum(r.price) > 0 ? PLAIN : MARKED} !w-28 text-right tabular-nums`}
                  />
                ) : (
                  <Figure label="ก่อน VAT" value={line.unitCost} />
                )}
                <Figure label="VAT" value={line.unitVat} />
                <Figure label="รวม VAT" value={line.total} strong />
                {editable && (
                  <button
                    type="button"
                    onClick={() => onRemove(r.bike)}
                    aria-label={`เอาคัน ${r.bike.chassis_number} ออก`}
                    className="rounded p-1 text-base leading-none text-gray-400 hover:bg-red-50 hover:text-red-600"
                  >
                    ✕
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Figure({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <span className="w-24">
      <span className="block text-[11px]">{label}</span>
      <span className={`block text-sm tabular-nums ${strong ? "font-semibold text-gray-900" : "text-gray-700"}`}>
        {value > 0 ? amountText(value) : "—"}
      </span>
    </span>
  );
}

const TOTAL_ROWS = [
  { key: "subtotal", label: "ก่อน VAT" },
  { key: "vat", label: "VAT" },
  { key: "total", label: "รวม VAT" },
] as const;

function TotalsBox({
  priced,
  paper,
  marked,
  hasPaper,
  agrees,
  vatRate,
  reason,
  onVatRate,
  onPaper,
  onReason,
}: {
  priced: ReturnType<typeof priceDocument>;
  paper: Paper;
  marked: string[];
  hasPaper: boolean;
  agrees: boolean;
  vatRate: string;
  reason: string;
  onVatRate: (value: string) => void;
  onPaper: (key: keyof Paper, value: string) => void;
  onReason: (value: string) => void;
}) {
  const gap = toBaht(toSatang(priced.calculated.total) - toSatang(priced.totals.total));
  return (
    <div className="rounded-xl border border-gray-200 p-4">
      <div className="ml-auto grid max-w-xl grid-cols-3 items-center gap-x-4 gap-y-2 text-sm">
        <span />
        <span className="text-right text-xs font-medium text-gray-500">จากรถที่เลือก</span>
        <span className="text-right text-xs font-medium text-gray-500">ตามใบกำกับ</span>
        {TOTAL_ROWS.map(({ key, label }) => {
          const wrong = paper[key].trim() !== "" && !agrees && !sameMoney(toNum(paper[key]), priced.calculated[key]);
          return [
            <span key={`${key}-label`} className="flex items-center gap-2 text-gray-600">
              {label}
              {key === "vat" && (
                <span className="flex items-center gap-1 text-xs">
                  <input
                    type="number"
                    aria-label="อัตรา VAT"
                    min={0}
                    max={100}
                    step={0.01}
                    value={vatRate}
                    onChange={(e) => onVatRate(e.target.value)}
                    className={`${INPUT} ${PLAIN} !w-14 !px-1.5 !py-1 text-right`}
                  />
                  %
                </span>
              )}
            </span>,
            <span key={`${key}-sum`} className="text-right tabular-nums text-gray-900">
              {amountText(priced.calculated[key])}
            </span>,
            <input
              key={`${key}-paper`}
              type="number"
              inputMode="decimal"
              min={0}
              step={0.01}
              aria-label={`${label} ตามใบกำกับ`}
              value={paper[key]}
              onChange={(e) => onPaper(key, e.target.value)}
              className={`${INPUT} ${
                wrong ? "border-red-400 bg-red-50" : marked.includes(`document_${key}`) ? MARKED : PLAIN
              } text-right tabular-nums`}
            />,
          ];
        })}
      </div>
      <p
        className={`mt-3 text-right text-sm font-medium ${
          !hasPaper ? "text-gray-500" : agrees ? "text-green-700" : "text-red-700"
        }`}
      >
        {!hasPaper
          ? "พิมพ์ยอดจากใบกำกับอย่างน้อยหนึ่งช่อง ระบบจะเช็คว่ารถและราคาครบ"
          : priced.inconsistent
            ? "ยอดตามใบกำกับไม่ลงตัว: ก่อน VAT บวก VAT ไม่เท่ากับยอดรวม"
            : agrees
              ? "✓ ยอดตรงกับใบกำกับ VAT กระจายเข้ารถทุกคันแล้ว"
              : `ยอดของรถที่เลือก${gap > 0 ? "เกิน" : "ขาด"} ${amountText(Math.abs(gap))} บาท (รวม VAT) อาจเลือกรถไม่ครบ หรือราคาไม่ตรง`}
      </p>
      {hasPaper && !priced.inconsistent && priced.differs && (
        <div className="ml-auto mt-3 max-w-xl">
          <Label text="ถ้าใบกำกับต่างจากของจริงแน่นอน ใส่เหตุผลเพื่อยืนยันทั้งที่ยอดไม่ตรง">
            <input
              type="text"
              value={reason}
              maxLength={500}
              onChange={(e) => onReason(e.target.value)}
              placeholder="เช่น ในใบมีค่าขนส่งรวมอยู่"
              className={`${INPUT} ${PLAIN}`}
            />
          </Label>
        </div>
      )}
    </div>
  );
}
