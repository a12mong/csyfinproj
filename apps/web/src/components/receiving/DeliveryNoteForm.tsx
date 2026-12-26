"use client";

import { useAuth } from "@/contexts/AuthContext";
import { ClipboardEvent, FormEvent, KeyboardEvent, ReactNode, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Select from "@/components/Select";
import { apiErrorFrom, apiFetch, API_BASE_URL } from "@/lib/api";
import { confirm, toastSuccess, alertError } from "@/lib/swal";
import { formatDate, formatPrice, toNum, todayLocalISO } from "@/lib/format";
import {
  BikeRow,
  DeliveryNoteDetailApi,
  DocumentType,
  KnownBike,
  KnownPart,
  LookupApi,
  PartRow,
  ReadDocumentApi,
  SameNameItem,
  SupplierDefaultsApi,
  addToDate,
  amountText,
  isBikeFilled,
  isPartFilled,
  makeBike,
  makePart,
  markupPrice,
  partPrice,
  retailPrice,
  splitFrameEngine,
} from "@/lib/receiving";
import { gregorianDate, priceDocument, sameMoney, toBaht, toSatang } from "@/lib/document-math";

// ─── Small inputs ─────────────────────────────────────────────────────────────

const INPUT =
  "w-full rounded-lg border px-2.5 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";
const PLAIN = "border-gray-300 bg-white";
const MARKED = "border-amber-400 bg-amber-50";

function Field({
  label,
  required,
  hint,
  className,
  children,
}: {
  label: string;
  required?: boolean;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`block ${className ?? ""}`}>
      <span className="block text-xs font-medium text-gray-600 mb-1">
        {label} {required && <span className="text-red-500">*</span>}
      </span>
      {children}
      {hint && <span className="block text-xs text-gray-400 mt-1">{hint}</span>}
    </label>
  );
}

/** The goods will be added to a stock item that sales can't pick */
const isSwitchedOff = (part: KnownPart | null) => part !== null && "active" in part && part.active === false;

// ─── Header state ─────────────────────────────────────────────────────────────

const EMPTY_HEADER = {
  supplier_name: "",
  supplier_doc_number: "",
  document_date: "",
  due_date: "",
  received_date: "",
  order_number: "",
  order_date: "",
  supplier_tax_id: "",
  supplier_branch: "",
  supplier_account_code: "",
  payment_terms: "",
  picking_slip_number: "",
  carrier: "",
  vat_rate: "7",
  note_number: "",
  notes: "",
};
type Header = typeof EMPTY_HEADER;
type HeaderKey = keyof Header;

const SUPPLIER_DEFAULT_KEYS = [
  "supplier_tax_id",
  "supplier_branch",
  "supplier_account_code",
  "payment_terms",
  "carrier",
] as const;

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "");
const text = (v: string | number | null | undefined) => (v == null ? "" : String(v));

function headerFromNote(note: DeliveryNoteDetailApi): Header {
  return {
    supplier_name: note.supplier_name,
    supplier_doc_number: text(note.supplier_doc_number),
    document_date: day(note.document_date),
    due_date: day(note.due_date),
    received_date: day(note.received_date),
    order_number: text(note.order_number),
    order_date: day(note.order_date),
    supplier_tax_id: text(note.supplier_tax_id),
    supplier_branch: text(note.supplier_branch),
    supplier_account_code: text(note.supplier_account_code),
    payment_terms: text(note.payment_terms),
    picking_slip_number: text(note.picking_slip_number),
    carrier: text(note.carrier),
    vat_rate: text(note.vat_rate ?? 7),
    note_number: note.note_number,
    notes: text(note.notes),
  };
}

function rowsFromNote(note: DeliveryNoteDetailApi): { parts: PartRow[]; bikes: BikeRow[] } {
  const parts: PartRow[] = [];
  const bikes: BikeRow[] = [];
  for (const it of note.items) {
    if (it.item_type === "motorcycle") {
      for (const u of it.units) {
        bikes.push(
          makeBike({
            description: it.description,
            model_version: text(it.model_version),
            model_code: text(it.model_code),
            color: text(it.color),
            year: text(it.year),
            chassis_number: u.chassis_number,
            engine_number: u.engine_number,
            // as typed, with or without VAT
            unit_cost: text(it.list_price ?? it.unit_cost),
            selling_price: text(it.selling_price),
          })
        );
      }
    } else {
      parts.push(
        makePart({
          item_type: it.item_type,
          part_number: text(it.part_number),
          description: it.description,
          quantity: text(it.quantity),
          list_price: text(it.list_price ?? it.unit_cost),
          discount_percent: text(it.discount_percent || ""),
          selling_price: text(it.selling_price),
          addon_id: text(it.addon_id),
        })
      );
    }
  }
  return { parts, bikes };
}

const NEGATIVE_VAT = "ยอดรวม VAT น้อยกว่าราคาก่อน VAT (VAT ติดลบ) กรุณาตรวจยอดจากเอกสาร";
const NO_PAPER_TOTALS = { subtotal: "", vat: "", total: "" };

const partLine = (p: PartRow) => ({
  price: partPrice(p),
  quantity: Math.max(0, Math.trunc(toNum(p.quantity))),
});
const bikeLine = (b: BikeRow) => ({ price: toNum(b.unit_cost), quantity: 1 });

/**
 * Totals of a saved note that differ from what its lines give, as typed input.
 * Filling in the others too would hold every later correction against figures
 * nobody typed.
 */
function paperFromNote(note: DeliveryNoteDetailApi, { parts, bikes }: ReturnType<typeof rowsFromNote>) {
  if (note.document_total == null || note.subtotal == null || note.vat_amount == null || note.grand_total == null) {
    return NO_PAPER_TOTALS;
  }
  const { calculated } = priceDocument({
    lines: [...bikes.map(bikeLine), ...parts.map(partLine)],
    vatRate: note.vat_rate ?? 7,
    includesVat: note.prices_include_vat,
  });
  const sameGoods = note.prices_include_vat
    ? sameMoney(note.grand_total, calculated.total)
    : sameMoney(note.subtotal, calculated.subtotal);
  if (!sameGoods) {
    return { subtotal: text(note.subtotal), vat: text(note.vat_amount), total: text(note.grand_total) };
  }
  return sameMoney(note.vat_amount, calculated.vat)
    ? NO_PAPER_TOTALS
    : { ...NO_PAPER_TOTALS, vat: text(note.vat_amount) };
}

const TOTAL_ROWS = [
  { key: "subtotal", check: "document_subtotal", label: "ราคาก่อน VAT" },
  { key: "vat", check: "document_vat", label: "ยอด VAT" },
  { key: "total", check: "document_total", label: "ราคารวม VAT" },
] as const;

// ─── Form ─────────────────────────────────────────────────────────────────────

interface Props {
  /** Note to correct; leave out to create a new one */
  note?: DeliveryNoteDetailApi;
}

export default function DeliveryNoteForm({ note }: Props) {
  const router = useRouter();
  const canPrice = useAuth().hasAction("inventory", "set_selling_price");
  const formRef = useRef<HTMLFormElement>(null);
  const initialRows = useMemo(() => (note ? rowsFromNote(note) : null), [note]);

  const [mode, setMode] = useState<DocumentType>(
    note?.document_type ?? (initialRows?.bikes.length ? "motorcycle" : "parts")
  );
  const [header, setHeader] = useState<Header>(() =>
    note ? headerFromNote(note) : { ...EMPTY_HEADER, received_date: todayLocalISO() }
  );
  const [headerCheck, setHeaderCheck] = useState<string[]>([]);
  const [parts, setParts] = useState<PartRow[]>(initialRows?.parts.length ? initialRows.parts : [makePart()]);
  const [bikes, setBikes] = useState<BikeRow[]>(initialRows?.bikes.length ? initialRows.bikes : [makeBike()]);
  const [includesVat, setIncludesVat] = useState(note?.prices_include_vat ?? false);
  /** The user set the tick for this kind of document; a supplier's habit no longer does */
  const vatTickChosen = useRef(false);
  /** Totals as printed on the paper; empty ones are calculated */
  const [paper, setPaper] = useState(() =>
    note && initialRows ? paperFromNote(note, initialRows) : NO_PAPER_TOTALS
  );
  const [newPartPrice, setNewPartPrice] = useState<"markup" | "retail">("markup");

  const [suppliers, setSuppliers] = useState<SupplierDefaultsApi[]>([]);
  const [knownBikes, setKnownBikes] = useState<KnownBike[]>([]);
  const [sameNames, setSameNames] = useState<SameNameItem[]>([]);

  const [reading, setReading] = useState(false);
  const [readInfo, setReadInfo] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState<ReadDocumentApi["existing_note"]>(null);
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState("");
  /** The save that is running: kept waiting for the check, or received into stock */
  const [submitting, setSubmitting] = useState<"pending" | "verify" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // ── Supplier defaults ───────────────────────────────────────────────────────

  function applySupplier(name: string, type: DocumentType, list = suppliers) {
    const same = list.filter((s) => s.supplier_name === name);
    const ofType = same.find((s) => s.document_type === type);
    // Whether prices include VAT is a habit of the supplier's documents of this
    // kind. Prices already typed keep the tick they were typed with.
    if (!note && !vatTickChosen.current && !parts.some(isPartFilled) && !bikes.some(isBikeFilled)) {
      setIncludesVat(ofType?.prices_include_vat ?? false);
    }
    const known = ofType ?? same[0];
    if (!known) return;
    setHeader((h) => {
      const next = { ...h };
      for (const key of SUPPLIER_DEFAULT_KEYS) {
        // The branch differs between bike and parts invoices
        if (key === "supplier_branch" && known.document_type !== type) continue;
        if (!next[key]) next[key] = text(known[key]);
      }
      return next;
    });
  }

  useEffect(() => {
    apiFetch<{ data: SupplierDefaultsApi[] }>("/delivery-notes/suppliers")
      .then((res) => {
        setSuppliers(res.data);
        const latest = res.data[0];
        if (!note && latest) {
          setHeader((h) => (h.supplier_name ? h : { ...h, supplier_name: latest.supplier_name }));
          applySupplier(latest.supplier_name, mode, res.data);
        }
      })
      .catch(() => {
        /* only a convenience */
      });
    // Correcting a note: show what is in stock for the parts it already has
    if (initialRows) initialRows.parts.forEach((row) => void (row.part_number ? completePart(row) : findSameName(row)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function changeMode(next: DocumentType) {
    setMode(next);
    if (note || next === mode) return;
    // Details that belong to the other kind of invoice
    setHeader((h) => ({ ...h, supplier_branch: "", payment_terms: "", carrier: "" }));
    vatTickChosen.current = false;
    applySupplier(header.supplier_name, next);
  }

  // ── Editing ─────────────────────────────────────────────────────────────────

  const setField = (key: HeaderKey, value: string) => {
    setHeader((h) => ({ ...h, [key]: value }));
    setHeaderCheck((c) => c.filter((k) => k !== key));
  };

  function updatePart(id: string, patch: Partial<PartRow>) {
    setParts((rows) =>
      rows.map((r) =>
        r.localId === id
          ? { ...r, ...patch, check: patch.check ?? r.check.filter((c) => !(c in patch)) }
          : r
      )
    );
  }

  function updateBike(id: string, patch: Partial<BikeRow>) {
    setBikes((rows) =>
      rows.map((r) =>
        r.localId === id
          ? { ...r, ...patch, check: patch.check ?? r.check.filter((c) => !(c in patch)) }
          : r
      )
    );
  }

  function mergeKnown(found: LookupApi) {
    setKnownBikes((prev) => [
      ...found.bikes,
      ...prev.filter((p) => !found.bikes.some((b) => b.model_version === p.model_version)),
    ]);
    setSameNames((prev) => [
      ...found.same_name,
      ...prev.filter((p) => !found.same_name.some((u) => u.id === p.id)),
    ]);
  }

  async function lookup(query: { part?: string; name?: string; version?: string }) {
    const params = new URLSearchParams();
    if (query.part) params.set("part_numbers", query.part);
    if (query.name) params.append("part_names", query.name);
    if (query.version) params.set("model_versions", query.version);
    try {
      const res = await apiFetch<{ data: LookupApi }>(`/delivery-notes/lookup?${params}`);
      mergeKnown(res.data);
      return res.data;
    } catch {
      return null; // typing still works without it
    }
  }

  function findSameName(row: PartRow) {
    if (row.description.trim() && !row.known?.in_stock) void lookup({ name: row.description.trim() });
  }

  /**
   * Stock items a row could belong to by name. With a part number only one that
   * has no number yet; without, the API's rule: those without a number first.
   */
  function nameMatches(row: PartRow): SameNameItem[] {
    if (row.known?.in_stock) return [];
    const name = row.description.trim().toLowerCase();
    const all = name ? sameNames.filter((s) => s.name.trim().toLowerCase() === name) : [];
    const withoutNumber = all.filter((s) => !s.part_number);
    return row.part_number.trim() || withoutNumber.length > 0 ? withoutNumber : all;
  }

  /** The stock item a row will be added to, or null when it becomes a new one. */
  function stockItemOf(row: PartRow): { selling_price: number | null } | null {
    if (row.known?.in_stock) return row.known;
    const matches = nameMatches(row);
    if (row.addon_id) return matches.find((m) => m.id === row.addon_id) ?? { selling_price: null };
    return row.part_number.trim() ? null : (matches[0] ?? null);
  }

  /** Fill the empty fields of a row from what the shop knows about the part. */
  async function completePart(row: PartRow) {
    if (!row.part_number.trim()) {
      if (row.known) updatePart(row.localId, { known: null });
      findSameName({ ...row, known: null });
      return;
    }
    const found = await lookup({ part: row.part_number, name: row.description.trim() || undefined });
    const known = found?.parts[0];
    if (!known) return;
    setParts((rows) =>
      rows.map((r) => {
        if (r.localId !== row.localId || r.part_number !== row.part_number) return r;
        return {
          ...r,
          known,
          item_type: known.item_type ?? r.item_type,
          description: r.description || text(known.name),
          // The last price only helps when it was typed the same way
          list_price:
            r.list_price ||
            (known.last_price_includes_vat === includesVat ? text(known.last_list_price) : ""),
          discount_percent: r.discount_percent || text(known.last_discount_percent || ""),
          addon_id: known.in_stock ? "" : r.addon_id,
        };
      })
    );
  }

  async function completeBike(row: BikeRow) {
    if (!row.model_version.trim()) return;
    const found = await lookup({ version: row.model_version });
    const known = found?.bikes[0];
    if (!known) return;
    setBikes((rows) =>
      rows.map((r) =>
        r.localId === row.localId
          ? {
              ...r,
              description: r.description || known.model,
              color: r.color || colorOf(known, r.model_code),
              unit_cost:
                r.unit_cost ||
                (!includesVat
                  ? text(known.last_unit_cost)
                  : known.last_unit_vat === null
                    ? ""
                    : text(toBaht(toSatang(known.last_unit_cost) + toSatang(known.last_unit_vat)))),
              selling_price: r.selling_price || text(known.selling_price),
            }
          : r
      )
    );
  }

  const colorOf = (known: KnownBike | undefined, code: string) =>
    known?.colors.find((c) => c.model_code === code.trim().toUpperCase())?.color ?? "";

  function completeColor(row: BikeRow) {
    const known = knownBikes.find((b) => b.model_version === row.model_version.trim().toUpperCase());
    const color = colorOf(known, row.model_code);
    if (color && !row.color) updateBike(row.localId, { color });
  }

  function pasteFrameEngine(e: ClipboardEvent, row: BikeRow) {
    const both = splitFrameEngine(e.clipboardData.getData("text"));
    if (!both) return;
    e.preventDefault();
    updateBike(row.localId, { chassis_number: both.chassis, engine_number: both.engine });
  }

  /** Enter (also sent by barcode scanners) moves on instead of submitting. */
  function handleKeyDown(e: KeyboardEvent<HTMLFormElement>) {
    const target = e.target as HTMLElement;
    if (e.key !== "Enter" || target.tagName !== "INPUT" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    const fields = [...(formRef.current?.querySelectorAll<HTMLElement>("[data-row] input, [data-row] select") ?? [])];
    const at = fields.indexOf(target);
    if (at < 0) return;
    if (at < fields.length - 1) {
      fields[at + 1]!.focus();
    } else if (showParts) {
      setParts((rows) => [...rows, makePart()]);
      setTimeout(() => {
        const all = formRef.current?.querySelectorAll<HTMLElement>("[data-first]");
        all?.[all.length - 1]?.focus();
      }, 0);
    }
  }

  // ── Reading a document ──────────────────────────────────────────────────────

  async function readDocument(source: File | string) {
    const hasRows = parts.some(isPartFilled) || bikes.some(isBikeFilled);
    if (hasRows) {
      const ok = await confirm({
        title: "แทนที่รายการที่กรอกไว้?",
        text: "ข้อมูลจากเอกสารจะมาแทนรายการที่อยู่ในฟอร์มตอนนี้",
        confirmText: "แทนที่",
        icon: "warning",
      });
      if (!ok) return;
    }

    setReading(true);
    setError(null);
    setReadInfo(null);
    setDuplicate(null);
    try {
      let doc: ReadDocumentApi;
      if (typeof source === "string") {
        doc = (
          await apiFetch<{ data: ReadDocumentApi }>("/delivery-notes/read", {
            method: "POST",
            body: JSON.stringify({ text: source }),
          })
        ).data;
      } else {
        const fd = new FormData();
        fd.append("photo", source);
        const res = await fetch(`${API_BASE_URL}/delivery-notes/read`, {
          method: "POST",
          credentials: "include",
          body: fd,
        });
        if (!res.ok) throw await apiErrorFrom(res);
        doc = ((await res.json()) as { data: ReadDocumentApi }).data;
      }
      applyDocument(doc);
      setShowPaste(false);
      setPasteText("");
    } catch (err) {
      alertError(err instanceof Error ? err.message : "อ่านเอกสารไม่สำเร็จ");
    } finally {
      setReading(false);
    }
  }

  function applyDocument(doc: ReadDocumentApi) {
    if (!note && doc.bikes.length > 0) {
      alertError(
        "ใบนี้เป็นใบรถจักรยานยนต์ รถที่เพิ่งมาส่งให้ใช้ปุ่ม รับรถเข้า ส่วนใบกำกับภาษีให้บันทึกในเมนู ใบกำกับภาษีซื้อ"
      );
      return;
    }
    const type = doc.bikes.length > 0 ? "motorcycle" : "parts";
    setMode(type);
    mergeKnown(doc.known);
    setHeader((h) => {
      const next = { ...h };
      const keys = [
        "supplier_name", "supplier_doc_number", "document_date", "due_date", "order_number", "order_date",
        "supplier_tax_id", "supplier_branch", "supplier_account_code", "payment_terms",
        "picking_slip_number", "carrier",
      ] as const;
      for (const key of keys) next[key] = text(doc[key]);
      if (!next.supplier_name) next.supplier_name = h.supplier_name;
      if (doc.vat_rate !== null) next.vat_rate = text(doc.vat_rate);
      return next;
    });
    applySupplier(doc.supplier_name ?? header.supplier_name, type);
    setHeaderCheck([
      ...doc.check,
      ...(doc.supplier_doc_number ? [] : ["supplier_doc_number"]),
      ...(doc.document_date ? [] : ["document_date"]),
      ...(doc.due_date ? [] : ["due_date"]),
    ]);
    // The parser reads the supplier's layout, which prints prices before VAT
    setIncludesVat(false);
    setPaper({
      subtotal: text(doc.document_subtotal),
      vat: text(doc.document_vat),
      total: text(doc.document_total),
    });
    setParts(
      doc.parts.length === 0
        ? [makePart()]
        : doc.parts.map((p) =>
            makePart({
              part_number: p.part_number,
              description: p.description,
              quantity: text(p.quantity),
              list_price: text(p.list_price),
              discount_percent: text(p.discount_percent || ""),
              // "amount" means the numbers don't add up: any of them can be wrong
              check: p.check.flatMap((c) =>
                c === "amount" ? ["quantity", "list_price", "discount_percent"] : [c]
              ),
              known: doc.known.parts.find((k) => k.part_number === p.part_number) ?? null,
              item_type:
                doc.known.parts.find((k) => k.part_number === p.part_number)?.item_type ?? "part",
            })
          )
    );
    setBikes(
      doc.bikes.length === 0
        ? [makeBike()]
        : doc.bikes.map((b) =>
            makeBike({
              description: b.description,
              model_version: text(b.model_version),
              model_code: text(b.model_code),
              color: text(b.color),
              chassis_number: b.chassis_number,
              engine_number: b.engine_number,
              unit_cost: text(b.unit_cost),
              selling_price: text(
                doc.known.bikes.find((k) => k.model_version === b.model_version)?.selling_price
              ),
              check: b.check,
            })
          )
    );
    setDuplicate(doc.existing_note);
    setReadInfo(
      doc.bikes.length > 0
        ? `อ่านได้รถ ${doc.bikes.length} คัน`
        : `อ่านได้ ${doc.parts.length} รายการ`
    );
  }

  // ── Totals ──────────────────────────────────────────────────────────────────

  const filledParts = parts.filter(isPartFilled);
  const filledBikes = bikes.filter(isBikeFilled);
  const showParts = mode === "parts" || filledParts.length > 0;
  const showBikes = mode === "motorcycle" || filledBikes.length > 0;
  const vatRate = toNum(header.vat_rate);
  // Bikes first, then parts: the order the API gets them in
  const paperNumber = (v: string) => (v.trim() ? toNum(v) : null);
  const priced = priceDocument({
    lines: [
      ...filledBikes.map(bikeLine),
      ...filledParts.map(partLine),
    ],
    vatRate,
    includesVat,
    paper: {
      subtotal: paperNumber(paper.subtotal),
      vat: paperNumber(paper.vat),
      total: paperNumber(paper.total),
    },
  });
  const { totals, calculated } = priced;
  const lineOf = new Map(
    [...filledBikes, ...filledParts].map((row, i) => [row.localId, priced.lines[i]!] as const)
  );
  const hasPaperTotals = Object.values(paper).some((v) => v.trim());
  const vatFromPaper = hasPaperTotals && !sameMoney(totals.vat, calculated.vat);
  const vatIsNegative = !priced.inconsistent && totals.vat < 0;
  const priceNote = includesVat ? "รวม VAT" : "ก่อน VAT";

  // Bikes are confirmed one by one, because their numbers are also compared with
  // the bike itself
  const paperMarks = filledParts.reduce((n, p) => n + p.check.length, 0) + headerCheck.length;
  const marksLeft = paperMarks + filledBikes.reduce((n, b) => n + b.check.length, 0);

  // ── Saving ──────────────────────────────────────────────────────────────────

  function validate(receiveNow: boolean): string | null {
    if (filledParts.length + filledBikes.length === 0) return "ยังไม่มีรายการสินค้า";
    const rate = Number(header.vat_rate);
    if (!header.vat_rate.trim() || !(rate >= 0 && rate <= 100)) {
      return "กรุณากรอกอัตรา VAT (ใส่ 0 ถ้าเอกสารไม่มี VAT)";
    }
    for (const p of filledParts) {
      const name = p.description || p.part_number;
      if (!p.description.trim()) return `อะไหล่ ${p.part_number} ยังไม่มีชื่อ`;
      if (!Number.isInteger(toNum(p.quantity)) || toNum(p.quantity) < 1) return `จำนวนของ "${name}" ต้องเป็นจำนวนเต็มตั้งแต่ 1`;
      if (toNum(p.list_price) <= 0) return `ยังไม่ได้ใส่ราคาของ "${name}"`;
      if (p.selling_price.trim() && toNum(p.selling_price) <= 0) return `ราคาขายของ "${name}" ต้องมากกว่า 0`;
      if (receiveNow && !stockItemOf(p) && !sellingPriceOf(p) && partPrice(p) === 0) {
        return `กรุณาใส่ราคาขายของ "${name}" (ของแถมไม่มีราคาทุนให้คิดราคาขาย)`;
      }
    }
    for (const b of filledBikes) {
      const name = b.description || b.chassis_number;
      if (!b.description.trim()) return "มีรถที่ยังไม่ได้ใส่รุ่น";
      if (!b.chassis_number.trim() || !b.engine_number.trim()) return `รถ "${name}" ต้องมีทั้งเลขตัวถังและเลขเครื่องยนต์`;
      if (toNum(b.unit_cost) <= 0) return `ยังไม่ได้ใส่ราคาของรถ "${name}"`;
      if (b.selling_price.trim() && toNum(b.selling_price) <= 0) return `ราคาขายของรถ "${name}" ต้องมากกว่า 0`;
    }
    return null;
  }

  async function save(receiveNow: boolean) {
    setError(null);
    const problem = validate(receiveNow);
    if (problem) {
      setError(problem);
      return;
    }
    if (receiveNow && marksLeft > 0) {
      setError(`ยังมีช่องสีเหลือง ${marksLeft} ช่องที่ต้องเทียบกับกระดาษก่อนรับเข้าสต็อก`);
      return;
    }

    if (priced.inconsistent) {
      setError("ยอดจากเอกสารไม่ลงตัว: ราคาก่อน VAT บวกยอด VAT ต้องเท่ากับราคารวม VAT");
      return;
    }
    if (receiveNow && readInfo && !hasPaperTotals) {
      // The total is what reveals a line that could not be read at all
      setError("พิมพ์ยอดจากกระดาษอย่างน้อยหนึ่งช่องก่อน เพื่อเช็คว่าระบบอ่านรายการได้ครบ");
      return;
    }

    const mismatch = priced.differs;
    if (mismatch) {
      const ok = await confirm({
        title: "ยอดรวมไม่ตรงกับเอกสาร",
        text: `จากรายการได้ ${amountText(calculated.subtotal)} + VAT ${amountText(calculated.vat)} = ${amountText(calculated.total)} แต่บนกระดาษเป็น ${amountText(totals.subtotal)} + VAT ${amountText(totals.vat)} = ${amountText(totals.total)} ต้องการบันทึกตามกระดาษไหม?`,
        confirmText: "บันทึกตามกระดาษ",
        cancelText: "กลับไปแก้",
        icon: "warning",
      });
      if (!ok) return;
    } else if (receiveNow) {
      const goods = [
        ...(filledBikes.length ? [`รถ ${filledBikes.length} คัน`] : []),
        ...(filledParts.length ? [`อะไหล่/อุปกรณ์ ${filledParts.length} รายการ`] : []),
      ].join(" และ ");
      const ok = await confirm({
        title: "รับเข้าสต็อกเลย?",
        text: `${goods} ราคารวม VAT ${formatPrice(totals.total)} (VAT ${formatPrice(totals.vat)}) นับของครบและตรวจสภาพแล้วใช่ไหม? เมื่อรับแล้วจะแก้ใบรับไม่ได้`,
        confirmText: "ครบแล้ว รับเข้าสต็อก",
      });
      if (!ok) return;
    }

    setSubmitting(receiveNow ? "verify" : "pending");
    const opt = (v: string) => v.trim() || undefined;
    const optNum = (v: string) => (v.trim() ? toNum(v) : undefined);
    const payload = {
      ...Object.fromEntries(Object.entries(header).map(([k, v]) => [k, opt(v)])),
      vat_rate: vatRate,
      document_type: mode,
      prices_include_vat: includesVat,
      document_subtotal: paperNumber(paper.subtotal) ?? undefined,
      document_vat: paperNumber(paper.vat) ?? undefined,
      document_total: paperNumber(paper.total) ?? undefined,
      accept_total_mismatch: mismatch || undefined,
      verify_now: receiveNow || undefined,
      items: [
        ...filledBikes.map((b) => ({
          item_type: "motorcycle",
          description: b.description.trim(),
          quantity: 1,
          unit_cost: toNum(b.unit_cost),
          selling_price: optNum(b.selling_price),
          model_version: opt(b.model_version),
          model_code: opt(b.model_code),
          color: opt(b.color),
          year: optNum(b.year),
          chassis_numbers: [b.chassis_number.trim()],
          engine_numbers: [b.engine_number.trim()],
        })),
        ...filledParts.map((p) => ({
          item_type: p.item_type,
          description: p.description.trim(),
          quantity: toNum(p.quantity),
          part_number: opt(p.part_number),
          list_price: toNum(p.list_price),
          discount_percent: toNum(p.discount_percent),
          selling_price: sellingPriceOf(p),
          addon_id: opt(p.addon_id),
        })),
      ],
    };

    try {
      const res = await apiFetch<{ data: { id: string } }>(
        note ? `/delivery-notes/${note.id}` : "/delivery-notes",
        {
          method: note ? "PUT" : "POST",
          // The stamp makes the API refuse it when someone else edited the note meanwhile
          body: JSON.stringify(note ? { ...payload, expected_updated_at: note.updated_at } : payload),
        }
      );
      toastSuccess(receiveNow ? "รับเข้าสต็อกเรียบร้อยแล้ว" : "บันทึกใบรับสินค้าแล้ว");
      router.push(`/receiving/${res.data.id}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "บันทึกใบรับสินค้าไม่สำเร็จ";
      setError(msg);
      alertError(msg);
      setSubmitting(null);
    }
  }

  /** Selling price to send for a part; undefined = stock keeps its own, or cost + 25% for a new one */
  function sellingPriceOf(p: PartRow): number | undefined {
    if (p.selling_price.trim()) return toNum(p.selling_price);
    return newPartPrice === "retail" && !stockItemOf(p) ? retailPrice(p, vatRate, includesVat) : undefined;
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
  const dateInput = (key: HeaderKey, required = false) =>
    headerInput(key, {
      type: "date",
      required,
      onBlur: (e) => {
        const fixed = gregorianDate(e.target.value);
        if (fixed !== e.target.value) setField(key, fixed);
      },
    });
  const thaiDate = (iso: string) => (iso ? formatDate(iso) : undefined);

  return (
    <form
      ref={formRef}
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        save(false);
      }}
      onKeyDown={handleKeyDown}
      className="space-y-5"
    >
      {/* Document type. New motorcycles are received by scanning, not on this form. */}
      <div className={`flex bg-gray-100 p-1 rounded-lg w-fit ${note ? "" : "hidden"}`}>
        {(
          [
            ["parts", "ใบอะไหล่ / อุปกรณ์"],
            ["motorcycle", "ใบรถจักรยานยนต์"],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            onClick={() => changeMode(value)}
            className={`px-4 py-2 text-sm font-semibold rounded-md transition-colors ${
              mode === value ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-900"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Fill from the document */}
      <section className="bg-primary-50 border border-blue-200 rounded-xl p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label
            className={`px-4 py-2.5 bg-primary-600 text-white text-sm font-medium rounded-lg transition-colors ${
              reading ? "opacity-60" : "hover:bg-primary-700 cursor-pointer"
            }`}
          >
            {reading ? "กำลังอ่านเอกสาร…" : "ถ่ายรูป / เลือกรูปเอกสาร"}
            <input
              type="file"
              accept="image/jpeg,image/png"
              className="hidden"
              disabled={reading}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) readDocument(file);
              }}
            />
          </label>
          <button
            type="button"
            disabled={reading}
            onClick={() => setShowPaste((v) => !v)}
            className="px-4 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-60 transition-colors"
          >
            วางข้อความจาก PDF / Excel
          </button>
          <p className="text-xs text-gray-600">
            ระบบกรอกให้จากเอกสาร แล้วคุณตรวจเทียบกับกระดาษ หรือจะพิมพ์เองด้านล่างก็ได้
          </p>
        </div>

        {showPaste && (
          <div className="mt-3 space-y-2">
            <textarea
              rows={6}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="คัดลอกรายการจากไฟล์ของผู้จำหน่ายแล้ววางที่นี่ บรรทัดละ 1 รายการ"
              className={`${INPUT} ${PLAIN} font-mono`}
            />
            <button
              type="button"
              disabled={reading || !pasteText.trim()}
              onClick={() => readDocument(pasteText)}
              className="px-4 py-2 bg-primary-600 text-white text-sm font-medium rounded-lg hover:bg-primary-700 disabled:opacity-50"
            >
              กรอกให้
            </button>
          </div>
        )}

        {readInfo && (
          <p className="mt-3 text-sm text-gray-800">
            {readInfo}{" "}
            {marksLeft > 0 ? (
              <>
                <span className="text-amber-700 font-medium">
                  ช่องสีเหลือง {marksLeft} ช่องต้องเทียบกับกระดาษ
                </span>
                {paperMarks > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setHeaderCheck([]);
                      setParts((rows) => rows.map((r) => ({ ...r, check: [] })));
                    }}
                    className="ml-3 text-green-700 hover:text-green-800 font-medium"
                  >
                    ✓ เทียบแล้ว ตรงกับกระดาษทุกช่อง
                  </button>
                )}
              </>
            ) : (
              <span className="text-green-700 font-medium">ตรวจครบทุกช่องแล้ว</span>
            )}
          </p>
        )}
        {duplicate && (
          <p className="mt-2 text-sm text-red-700">
            เอกสารใบนี้รับเข้าไว้แล้วในใบรับ{" "}
            <Link href={`/receiving/${duplicate.id}`} className="underline font-medium">
              {duplicate.note_number}
            </Link>
          </p>
        )}
      </section>

      {/* Document header */}
      <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-4">
        <h2 className="text-sm font-semibold text-gray-900">ข้อมูลบนเอกสาร</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <Field label="ผู้จำหน่าย" required className="lg:col-span-2">
            {headerInput("supplier_name", {
              required: true,
              list: "grn-suppliers",
              onBlur: (e) => applySupplier(e.target.value, mode),
            })}
            <datalist id="grn-suppliers">
              {[...new Set(suppliers.map((s) => s.supplier_name))].map((name) => (
                <option key={name} value={name} />
              ))}
            </datalist>
          </Field>
          <Field label="เลขที่เอกสาร">{headerInput("supplier_doc_number")}</Field>
          <Field label={mode === "parts" ? "เลขที่ใบสั่ง (No.)" : "เลขที่ใบสั่งซื้อ"}>
            {headerInput("order_number")}
          </Field>
          <Field label="วันที่เอกสาร" hint={thaiDate(header.document_date)}>
            {dateInput("document_date")}
          </Field>
          <Field
            label="วันครบกำหนดชำระ"
            hint={
              thaiDate(header.due_date) ??
              (header.document_date ? (
                <>
                  {(
                    [
                      ["+1 วัน", { days: 1 }],
                      ["+1 เดือน", { months: 1 }],
                    ] as const
                  ).map(([label, add]) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => setField("due_date", addToDate(header.document_date, add))}
                      className="mr-2 text-primary-600 hover:underline"
                    >
                      {label}
                    </button>
                  ))}
                </>
              ) : undefined)
            }
          >
            {dateInput("due_date")}
          </Field>
          <Field label="วันที่รับของ" required hint={thaiDate(header.received_date)}>
            {dateInput("received_date", true)}
          </Field>
        </div>

        <details>
          <summary className="text-sm text-primary-600 cursor-pointer select-none">
            ข้อมูลเพิ่มเติม (เลขผู้เสียภาษี สาขา ผู้ส่งของ หมายเหตุ)
          </summary>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-3">
            <Field label="เลขประจำตัวผู้เสียภาษีของผู้จำหน่าย">{headerInput("supplier_tax_id")}</Field>
            <Field label="สาขาของผู้จำหน่าย">{headerInput("supplier_branch")}</Field>
            <Field label="รหัสร้านกับผู้จำหน่าย">{headerInput("supplier_account_code")}</Field>
            <Field label="เงื่อนไขชำระเงิน">{headerInput("payment_terms", { placeholder: "NET30" })}</Field>
            <Field label="วันที่สั่ง" hint={thaiDate(header.order_date)}>
              {dateInput("order_date")}
            </Field>
            {mode === "parts" && (
              <Field label="เลขที่ Picking slip">{headerInput("picking_slip_number")}</Field>
            )}
            <Field label="ผู้ส่งของ">{headerInput("carrier")}</Field>
            <Field label="VAT (%)">
              {headerInput("vat_rate", { type: "number", step: 0.01 })}
            </Field>
            <Field label="เลขที่ใบรับของร้าน">
              {headerInput("note_number", { placeholder: "ออกให้อัตโนมัติ" })}
            </Field>
            <Field label="หมายเหตุ" className="lg:col-span-3">
              {headerInput("notes")}
            </Field>
          </div>
        </details>
      </section>

      {/* How the prices are typed */}
      <label className="flex items-start gap-3 bg-white rounded-xl border border-gray-200 shadow-sm px-5 py-4 cursor-pointer">
        <input
          type="checkbox"
          checked={includesVat}
          onChange={(e) => {
            vatTickChosen.current = true;
            setIncludesVat(e.target.checked);
          }}
          className="mt-0.5 h-4 w-4"
        />
        <span>
          <span className="block text-sm font-medium text-gray-900">ราคาที่กรอกรวม VAT แล้ว</span>
          <span className="block text-xs text-gray-500 mt-0.5">
            {includesVat
              ? "ระบบแยกยอด VAT ออกจากราคาที่กรอกให้"
              : "ไม่ติ๊ก = ราคาก่อน VAT เหมือนบนใบของยามาฮ่า ระบบบวก VAT ให้"}
          </span>
        </span>
      </label>

      {/* Motorcycles */}
      {showBikes && (
        <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-4">
          <h2 className="text-sm font-semibold text-gray-900">รถจักรยานยนต์</h2>
          {bikes.map((bike, idx) => {
            const cell = (key: keyof BikeRow, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
              <input
                type="text"
                value={bike[key] as string}
                onChange={(e) => updateBike(bike.localId, { [key]: e.target.value })}
                {...props}
                className={`${INPUT} ${bike.check.includes(key) ? MARKED : PLAIN} ${props.className ?? ""}`}
              />
            );
            return (
              <div key={bike.localId} data-row className="rounded-lg border border-gray-200 p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-gray-600">คันที่ {idx + 1}</span>
                  <div className="flex gap-3">
                    {bike.check.length > 0 && (
                      <button
                        type="button"
                        onClick={() => updateBike(bike.localId, { check: [] })}
                        className="text-xs text-green-700 hover:text-green-800 font-medium"
                      >
                        ✓ ตรงกับกระดาษและตัวรถ
                      </button>
                    )}
                    {bikes.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setBikes((rows) => rows.filter((r) => r.localId !== bike.localId))}
                        className="text-xs text-red-500 hover:text-red-700"
                      >
                        ลบ
                      </button>
                    )}
                  </div>
                </div>
                <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
                  <Field label="แบบ (Version)">
                    {cell("model_version", { onBlur: () => completeBike(bike) })}
                  </Field>
                  <Field label="รหัส (Code)">
                    {cell("model_code", { onBlur: () => completeColor(bike) })}
                  </Field>
                  <Field label="ปี">{cell("year", { type: "number", min: 1900, max: 2100 })}</Field>
                  <Field label="รุ่น (Model)" required className="col-span-2">
                    {cell("description")}
                  </Field>
                  <Field label="สี">{cell("color")}</Field>
                  <Field label="เลขตัวถัง" required className="col-span-2 lg:col-span-3">
                    {cell("chassis_number", {
                      className: "font-mono uppercase",
                      placeholder: "วางแบบ เลขตัวถัง/เลขเครื่อง ได้ทีเดียว",
                      onPaste: (e) => pasteFrameEngine(e, bike),
                    })}
                  </Field>
                  <Field label="เลขเครื่องยนต์" required className="col-span-2 lg:col-span-3">
                    {cell("engine_number", {
                      className: "font-mono uppercase",
                      onPaste: (e) => pasteFrameEngine(e, bike),
                    })}
                  </Field>
                  <Field
                    label={`ราคา (${priceNote})`}
                    required
                    className="lg:col-span-3"
                    hint={
                      toNum(bike.unit_cost) > 0 && lineOf.get(bike.localId) ? (
                        <span className="grid grid-cols-3 gap-2 tabular-nums text-gray-600">
                          {(
                            [
                              ["ก่อน VAT", "amount"],
                              ["ยอด VAT", "vat"],
                              ["รวม VAT", "total"],
                            ] as const
                          ).map(([label, key]) => (
                            <span key={key}>
                              <span className="block text-gray-400">{label}</span>
                              {amountText(lineOf.get(bike.localId)![key])}
                            </span>
                          ))}
                          {includesVat && (
                            <span className="col-span-3 text-amber-700">ราคาที่กรอกถือว่ารวม VAT แล้ว</span>
                          )}
                        </span>
                      ) : includesVat ? (
                        <span className="text-amber-700">ราคาที่กรอกถือว่ารวม VAT แล้ว</span>
                      ) : undefined
                    }
                  >
                    {cell("unit_cost", { type: "number", min: 0, step: 0.01 })}
                  </Field>
                  {canPrice && (
                    <Field
                      label="ราคาขาย (รวม VAT)"
                      className="lg:col-span-3"
                      hint={!bike.selling_price && isBikeFilled(bike) ? "ตั้งทีหลังในคลังสินค้าได้" : undefined}
                    >
                      {cell("selling_price", { type: "number", min: 0, step: 0.01 })}
                    </Field>
                  )}
                </div>
              </div>
            );
          })}
          <button
            type="button"
            onClick={() =>
              setBikes((rows) => {
                // The next bike is usually the same model
                const last = rows[rows.length - 1];
                return [
                  ...rows,
                  makeBike(
                    last && {
                      description: last.description,
                      model_version: last.model_version,
                      model_code: last.model_code,
                      color: last.color,
                      year: last.year,
                      unit_cost: last.unit_cost,
                      selling_price: last.selling_price,
                    }
                  ),
                ];
              })
            }
            className="text-sm text-primary-600 hover:text-primary-700 font-medium"
          >
            + เพิ่มรถอีกคัน
          </button>
        </section>
      )}

      {/* Parts */}
      {showParts && (
        <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-gray-900">อะไหล่ / อุปกรณ์</h2>
            <label className="flex items-center gap-2 text-xs text-gray-600">
              ราคาขายของอะไหล่ใหม่
              <Select
                value={newPartPrice}
                onChange={(e) => setNewPartPrice(e.target.value as "markup" | "retail")}
                className="rounded-lg border border-gray-300 px-2 py-1.5 text-xs bg-white"
              >
                <option value="markup">ทุนรวม VAT + 25%</option>
                <option value="retail">ราคาบนใบก่อนลด รวม VAT</option>
              </Select>
            </label>
          </div>
          <div className="overflow-x-auto -mx-5 px-5">
            <table className="w-full min-w-[1120px] text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500">
                  <th className="pb-2 pr-2 font-medium w-40">รหัสอะไหล่</th>
                  <th className="pb-2 pr-2 font-medium">ชื่อ</th>
                  <th className="pb-2 pr-2 font-medium w-28">ประเภท</th>
                  <th className="pb-2 pr-2 font-medium w-20">จำนวน</th>
                  <th className="pb-2 pr-2 font-medium w-28">ราคา/หน่วย ({priceNote})</th>
                  <th className="pb-2 pr-2 font-medium w-20">ลด %</th>
                  <th className="pb-2 pr-2 font-medium w-24 text-right">ก่อน VAT</th>
                  <th className="pb-2 pr-2 font-medium w-20 text-right">VAT</th>
                  <th className="pb-2 pr-2 font-medium w-24 text-right">รวม VAT</th>
                  <th className="pb-2 pr-2 font-medium w-28">ราคาขาย (รวม VAT)</th>
                  <th className="pb-2 w-8" />
                </tr>
              </thead>
              <tbody>
                {parts.map((part) => {
                  const cell = (key: keyof PartRow, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
                    <input
                      type="text"
                      aria-label={key}
                      value={part[key] as string}
                      onChange={(e) => updatePart(part.localId, { [key]: e.target.value })}
                      {...props}
                      className={`${INPUT} ${part.check.includes(key) ? MARKED : PLAIN} ${props.className ?? ""}`}
                    />
                  );
                  const line = lineOf.get(part.localId);
                  const matches = nameMatches(part);
                  const hasNumber = part.part_number.trim() !== "";
                  const stockItem = stockItemOf(part);
                  const autoPrice = stockItem
                    ? stockItem.selling_price
                    : newPartPrice === "retail"
                      ? retailPrice(part, vatRate, includesVat)
                      : markupPrice(line?.unitCost ?? 0, line?.unitVat ?? 0);
                  return (
                    <tr key={part.localId} data-row className="align-top">
                      <td className="pb-2 pr-2 whitespace-normal">
                        {cell("part_number", {
                          className: "font-mono uppercase",
                          onChange: (e) =>
                            updatePart(part.localId, { part_number: e.target.value, addon_id: "" }),
                          onBlur: () => completePart(part),
                          ...{ "data-first": "" },
                        })}
                        {part.known?.in_stock ? (
                          <span className="text-xs text-green-700">
                            มีในสต็อก {part.known.stock_qty}
                          </span>
                        ) : (
                          part.part_number.trim() !== "" &&
                          !part.addon_id && <span className="text-xs text-blue-700">อะไหล่ใหม่</span>
                        )}
                      </td>
                      <td className="pb-2 pr-2 whitespace-normal">
                        {cell("description", {
                          // A stock item was chosen for the old name
                          onChange: (e) =>
                            updatePart(part.localId, { description: e.target.value, addon_id: "" }),
                          onBlur: () => findSameName(part),
                        })}
                        {!hasNumber && matches.length === 1 && (
                          <span className="block text-xs text-green-700 mt-1">
                            จะรวมกับของเดิมชื่อเดียวกัน (เหลือ {matches[0]!.stock_qty}) ถ้าเป็นคนละตัวให้ใส่รหัสอะไหล่
                          </span>
                        )}
                        {(hasNumber || matches.length > 1) &&
                          matches.map((m) => (
                            <label key={m.id} className="flex items-center gap-1.5 text-xs text-gray-600 mt-1">
                              <input
                                type="checkbox"
                                checked={part.addon_id === m.id}
                                onChange={(e) =>
                                  updatePart(part.localId, { addon_id: e.target.checked ? m.id : "" })
                                }
                              />
                              รวมกับของเดิมชื่อเดียวกัน
                              {m.part_number ? ` รหัส ${m.part_number}` : "ที่ยังไม่มีรหัส"} (
                              {m.item_type === "part" ? "อะไหล่" : "อุปกรณ์"} เหลือ {m.stock_qty})
                            </label>
                          ))}
                        {isSwitchedOff(part.known) && (
                          <span className="block text-xs text-amber-700 mt-1">
                            สินค้านี้ปิดการขายอยู่ รับเข้าได้แต่จะไม่แสดงในหน้าขาย
                          </span>
                        )}
                      </td>
                      <td className="pb-2 pr-2">
                        <Select
                          aria-label="item_type"
                          value={part.item_type}
                          disabled={!!part.known?.in_stock}
                          onChange={(e) =>
                            updatePart(part.localId, { item_type: e.target.value as PartRow["item_type"] })
                          }
                          className={`${INPUT} ${PLAIN} disabled:text-gray-400`}
                        >
                          <option value="part">อะไหล่</option>
                          <option value="accessory">อุปกรณ์</option>
                        </Select>
                      </td>
                      <td className="pb-2 pr-2">{cell("quantity", { type: "number", min: 1, step: 1 })}</td>
                      <td className="pb-2 pr-2">{cell("list_price", { type: "number", min: 0, step: 0.01 })}</td>
                      <td className="pb-2 pr-2">
                        {cell("discount_percent", { type: "number", min: 0, max: 100, step: 0.01, placeholder: "0" })}
                      </td>
                      <td className="pb-2 pr-2 pt-2 text-right text-gray-900 tabular-nums">
                        {amountText(line?.amount)}
                      </td>
                      <td className="pb-2 pr-2 pt-2 text-right text-gray-600 tabular-nums">
                        {amountText(line?.vat)}
                      </td>
                      <td className="pb-2 pr-2 pt-2 text-right font-medium text-gray-900 tabular-nums">
                        {amountText(line?.total)}
                      </td>
                      <td className="pb-2 pr-2">
                        {cell("selling_price", {
                          type: "number",
                          min: 0,
                          step: 0.01,
                          placeholder: autoPrice ? autoPrice.toFixed(2) : "",
                        })}
                      </td>
                      <td className="pb-2 pt-2 text-right whitespace-nowrap">
                        {part.check.length > 0 && (
                          <button
                            type="button"
                            title="ตรงกับกระดาษแล้ว"
                            aria-label="ตรงกับกระดาษแล้ว"
                            onClick={() => updatePart(part.localId, { check: [] })}
                            className="text-green-700 hover:text-green-800 font-bold mr-2"
                          >
                            ✓
                          </button>
                        )}
                        {parts.length > 1 && (
                          <button
                            type="button"
                            title="ลบรายการ"
                            aria-label="ลบรายการ"
                            onClick={() => setParts((rows) => rows.filter((r) => r.localId !== part.localId))}
                            className="text-red-500 hover:text-red-700"
                          >
                            ×
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button
            type="button"
            onClick={() => setParts((rows) => [...rows, makePart()])}
            className="text-sm text-primary-600 hover:text-primary-700 font-medium"
          >
            + เพิ่มรายการ
          </button>
        </section>
      )}

      {/* Totals */}
      <section className="bg-white rounded-xl border border-gray-200 shadow-sm p-5">
        <table className="ml-auto text-sm">
          <thead>
            <tr className="text-xs text-gray-500">
              <th />
              <th className="pb-2 px-3 font-medium text-right">คำนวณจากรายการ</th>
              <th className="pb-2 font-medium text-right">บนเอกสาร (แก้ได้)</th>
            </tr>
          </thead>
          <tbody>
            {TOTAL_ROWS.map(({ key, check, label }) => (
              <tr key={key} className={key === "total" ? "font-semibold text-gray-900" : "text-gray-600"}>
                <td className="py-1 text-right">
                  {label}
                  {key === "vat" && ` ${vatRate}%`}
                </td>
                <td className="py-1 px-3 text-right tabular-nums">{amountText(calculated[key])}</td>
                <td className="py-1">
                  <input
                    type="number"
                    min={0}
                    step={0.01}
                    aria-label={`${label}บนเอกสาร`}
                    value={paper[key]}
                    placeholder={totals[key].toFixed(2)}
                    onChange={(e) => {
                      setPaper((p) => ({ ...p, [key]: e.target.value }));
                      setHeaderCheck((c) => c.filter((k) => k !== check));
                    }}
                    className={`${INPUT} ${headerCheck.includes(check) ? MARKED : PLAIN} !w-36 text-right tabular-nums`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p
          className={`mt-2 text-right text-sm font-medium ${
            !hasPaperTotals
              ? "text-gray-400 font-normal"
              : priced.inconsistent || vatIsNegative || priced.differs
                ? "text-red-600"
                : "text-green-700"
          }`}
        >
          {!hasPaperTotals
            ? "ใส่ยอดจากกระดาษเพื่อเช็ค ถ้า VAT บนเอกสารปัดเศษต่างไป แก้ที่ช่องยอด VAT ได้"
            : priced.inconsistent
              ? "ราคาก่อน VAT บวกยอด VAT ไม่เท่ากับราคารวม VAT"
              : vatIsNegative
                ? NEGATIVE_VAT
              : priced.differs
                ? `ต่างจากรายการ ${amountText(Math.abs(toBaht(toSatang(totals.total) - toSatang(calculated.total))))} บาท`
                : vatFromPaper
                  ? `✓ ตรงกับเอกสาร ใช้ยอด VAT ตามเอกสาร (คำนวณได้ ${amountText(calculated.vat)})`
                  : "✓ ตรงกับเอกสาร"}
        </p>
      </section>

      {error && (
        <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}

      <div className="flex flex-wrap gap-2 justify-end">
        <Link
          href={note ? `/receiving/${note.id}` : "/receiving"}
          className="px-5 py-2.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors"
        >
          ยกเลิก
        </Link>
        <button
          type="submit"
          disabled={submitting !== null || reading || vatIsNegative}
          className="px-5 py-2.5 text-sm font-medium text-primary-700 bg-white border border-primary-600 rounded-lg hover:bg-primary-50 disabled:opacity-50 transition-colors"
        >
          {submitting === "pending" ? "กำลังบันทึก…" : "บันทึกไว้ รอตรวจรับ"}
        </button>
        <button
          type="button"
          disabled={submitting !== null || reading || vatIsNegative}
          onClick={() => {
            if (formRef.current?.reportValidity()) save(true);
          }}
          className="px-5 py-2.5 bg-green-600 text-white text-sm font-medium rounded-lg hover:bg-green-700 disabled:opacity-50 transition-colors"
        >
          {submitting === "verify" ? "กำลังบันทึก…" : "ตรวจครบแล้ว รับเข้าสต็อก"}
        </button>
      </div>
    </form>
  );
}
