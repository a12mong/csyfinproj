"use client";

import { FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import DateInput from "@/components/DateInput";
import FormModal from "@/components/FormModal";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError, apiFetch, API_BASE_URL } from "@/lib/api";
import { codeFits, parseBikeCode } from "@/lib/bike-code";
import {
  BikeApi,
  BikeNoteApi,
  countColors,
  DOCUMENT_TYPES,
  DocumentReadApi,
  fromThaiKeys,
  groupBySku,
  messageOf,
  ScanOutcome,
  STAGE_LABELS,
  STAGE_STYLES,
  uploadFile,
} from "@/lib/bikeReceiving";
import { formatDate, formatDateTime, formatPrice, todayLocalISO, toNum } from "@/lib/format";
import type { SupplierDefaultsApi } from "@/lib/receiving";
import { alertError, confirm, toastSuccess } from "@/lib/swal";
import BikeScanner, { signal } from "./BikeScanner";

// ─── Small pieces ─────────────────────────────────────────────────────────────

const INPUT =
  "w-full rounded-lg border px-3 py-2 text-sm focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";
const PLAIN = "border-gray-300 bg-white";
const MARKED = "border-amber-400 bg-amber-50";
const PRIMARY =
  "rounded-lg bg-primary-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-primary-700 disabled:opacity-50";
const APPROVE =
  "rounded-lg bg-green-600 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-green-700 disabled:opacity-50";
const SECONDARY =
  "rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-medium text-gray-700 transition-colors hover:bg-gray-50 disabled:opacity-50";

function Label({ text, hint, children }: { text: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-gray-600">{text}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-gray-500">{hint}</span>}
    </label>
  );
}

/** A frame number with the last six digits, by which staff tell bikes apart, made to stand out */
function Frame({ number }: { number: string }) {
  return (
    <span className="whitespace-nowrap font-mono text-xs text-gray-500">
      {number.slice(0, -6)}
      <span className="text-base font-bold text-gray-900">{number.slice(-6)}</span>
    </span>
  );
}

const describe = (b: BikeApi) => [b.model_version, b.model, b.color].filter(Boolean).join(" · ") || "ยังไม่ทราบรุ่น";

const STEPS = ["ใบส่งของ", "สแกนรับรถ", "อนุมัติเข้าสต็อก"];

function Steps({ current, onChoose }: { current: number; onChoose?: (step: number) => void }) {
  return (
    <ol className="mb-5 flex gap-2">
      {STEPS.map((label, i) => {
        const done = i < current;
        const active = i === current;
        const style = active
          ? "border-primary-600 text-primary-700"
          : done
            ? "border-green-500 text-green-700"
            : "border-gray-200 text-gray-400";
        const content = (
          <>
            <span className="mr-1.5 font-bold">{done ? "✓" : i + 1}</span>
            {label}
          </>
        );
        return (
          <li key={label} className={`flex-1 border-t-4 pt-2 text-xs font-medium sm:text-sm ${style}`}>
            {onChoose && i < 2 && !active ? (
              <button type="button" onClick={() => onChoose(i)} className="text-left hover:underline">
                {content}
              </button>
            ) : (
              content
            )}
          </li>
        );
      })}
    </ol>
  );
}

function Tile({ label, value, tone = "" }: { label: string; value: ReactNode; tone?: string }) {
  return (
    <div className={`rounded-xl border px-3 py-2 ${tone || "border-gray-200 text-gray-900"}`}>
      <p className="text-xs opacity-80">{label}</p>
      <p className="text-xl font-bold tabular-nums">{value}</p>
    </div>
  );
}

function Files({ note }: { note: BikeNoteApi }) {
  if (note.files.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {note.files.map((file, i) => {
        const url = `${API_BASE_URL}/bike-receivings/${note.id}/files/${file.id}`;
        return (
          <a key={file.id} href={url} target="_blank" rel="noreferrer" title="เปิดดูใบส่งของ">
            {file.mime_type === "application/pdf" ? (
              <span className="flex h-20 w-16 items-center justify-center rounded-lg border border-gray-200 text-xs font-medium text-gray-600">
                PDF
              </span>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={url}
                alt={`ใบส่งของ หน้า ${i + 1}`}
                className="h-20 w-16 rounded-lg border border-gray-200 object-cover"
              />
            )}
          </a>
        );
      })}
    </div>
  );
}

// ─── Modal ────────────────────────────────────────────────────────────────────

interface Props {
  /** Note to open; null starts a new one */
  noteId: string | null;
  onClose: () => void;
  /** Something was saved: the list behind the modal is out of date */
  onChanged: () => void;
}

/** What the last scan came to, shown large under the camera */
interface Feedback {
  tone: "ok" | "warn" | "error";
  title: string;
  bike?: BikeApi;
  /** Good to know, but nothing to do now */
  aside?: string;
}

const REFRESH_MS = 5000;

/** Scanned bikes whose number was not found on the paper. Without a list there is nothing to compare with. */
const oddBikes = (note: BikeNoteApi) =>
  note.bikes.some((b) => b.on_document) ? note.bikes.filter((b) => b.received_at && !b.on_document) : [];

/** Receiving a truckload of motorcycles on one page: delivery note, scanning, approval. */
export default function BikeReceivingModal({ noteId, onClose, onChanged }: Props) {
  const { hasPermission, hasAction } = useAuth();
  const canEdit = hasPermission("receiving", "canEdit");
  const canApprove = hasAction("receiving", "approve");

  const [note, setNote] = useState<BikeNoteApi | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  /** The last look at the numbers that differ from the photo, before submitting */
  const [comparing, setComparing] = useState(false);
  const [answers, setAnswers] = useState<Answers>({});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const id = note?.id ?? noteId;

  /** The newest answer, also for a question that was asked before it came */
  const newest = useRef<BikeNoteApi | null>(null);
  /** Never let an answer that was sent earlier replace a newer one */
  const showNote = useCallback((next: BikeNoteApi) => {
    const shown = newest.current;
    if (shown && shown.id === next.id && shown.updated_at > next.updated_at) return;
    newest.current = next;
    setNote(next);
  }, []);

  const load = useCallback(
    async (target: string) => {
      const res = await apiFetch<{ data: BikeNoteApi }>(`/bike-receivings/${target}`);
      showNote(res.data);
      return res.data;
    },
    [showNote]
  );

  useEffect(() => {
    if (!noteId) return;
    load(noteId)
      .then((opened) => setStep(opened.bikes.length > 0 ? 1 : 0))
      .catch((err) => setLoadError(messageOf(err, "โหลดใบรับรถไม่สำเร็จ")));
  }, [noteId, load]);

  // Another phone may be scanning the same note, or a manager looking at it
  const open = note?.stage === "receiving" || note?.stage === "submitted";
  useEffect(() => {
    if (!id || !open) return;
    const timer = setInterval(() => {
      if (!document.hidden && !busyRef.current) load(id).catch(() => undefined);
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [id, open, load]);

  /**
   * Run one change. Its answer is the whole note. Returns null, after telling why, when it was refused.
   * Changes go one after another: leaving a field saves it, and the button tapped next needs that done.
   */
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  function change(...args: Parameters<Change>): Promise<BikeNoteApi | null> {
    const next = queue.current.then(() => runChange(...args));
    queue.current = next;
    return next;
  }

  async function runChange(
    method: string,
    path: string,
    body?: unknown,
    failed = "บันทึกไม่สำเร็จ"
  ): Promise<BikeNoteApi | null> {
    busyRef.current = true;
    setBusy(true);
    try {
      const res = await apiFetch<{ data: BikeNoteApi }>(`/bike-receivings${path}`, {
        method,
        ...(body !== undefined && { body: JSON.stringify(body) }),
      });
      showNote(res.data);
      onChanged();
      return res.data;
    } catch (err) {
      alertError(messageOf(err, failed));
      // Changed by someone else: show it as it is now
      if (id && err instanceof ApiError && err.status === 409) load(id).catch(() => undefined);
      return null;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function cancel() {
    if (!note) return;
    const ok = await confirm({
      title: "ยกเลิกใบรับรถนี้?",
      text: "รถในใบนี้ยังไม่เข้าสต็อก ยกเลิกแล้วย้อนกลับไม่ได้",
      confirmText: "ยกเลิกใบรับ",
      cancelText: "กลับ",
      icon: "warning",
    });
    if (ok && (await change("POST", `/${note.id}/cancel`))) toastSuccess("ยกเลิกใบรับรถแล้ว");
  }

  async function submit() {
    // A field that was just left is saved first
    await queue.current;
    const asked = newest.current;
    if (!asked) return;
    const { received: got, missing } = asked.counts;
    if (oddBikes(asked).length > 0) {
      if (!comparing) {
        setComparing(true);
        return;
      }
      const { on_paper, missing: left } = compare(asked, answers);
      // Refused when the note changed since, e.g. by a scan on the other phone
      const sent = await change("POST", `/${asked.id}/submit`, {
        on_paper,
        accept_missing: left > 0,
        expected_updated_at: asked.updated_at,
      });
      if (sent) {
        setComparing(false);
        toastSuccess("ส่งให้ผู้จัดการแล้ว");
      }
      return;
    }
    const ok = await confirm({
      title: missing > 0 ? `ยังขาดรถ ${missing} คัน ส่งเลยไหม?` : `รับครบ ${got} คัน ส่งให้ผู้จัดการ?`,
      text:
        missing > 0
          ? "คันที่ไม่ได้สแกนจะไม่เข้าสต็อก ถ้ามาส่งทีหลังให้เปิดใบรับใหม่"
          : "ผู้จัดการจะตรวจ ใส่ราคาขาย แล้วอนุมัติเข้าสต็อก",
      confirmText: missing > 0 ? `ส่งเฉพาะ ${got} คัน` : "ส่งให้ผู้จัดการ",
      cancelText: "กลับไปสแกน",
      icon: missing > 0 ? "warning" : "question",
    });
    if (!ok) return;
    // The other phone may have scanned on while the question was open
    const now = newest.current!.counts;
    if (now.received !== got || now.missing !== missing) {
      alertError("มีการสแกนเพิ่มระหว่างนี้ กรุณาดูจำนวนแล้วส่งอีกครั้ง");
      return;
    }
    const sent = await change("POST", `/${asked.id}/submit`, {
      accept_missing: missing > 0,
      expected_updated_at: newest.current!.updated_at,
    });
    if (sent) toastSuccess("ส่งให้ผู้จัดการแล้ว");
  }

  const title = note ? `รับรถเข้า ${note.note_number}` : "รับรถเข้า";
  const received = note?.counts.received ?? 0;
  const comparison = note && comparing && oddBikes(note).length > 0 ? compare(note, answers) : null;
  const stage = note?.stage ?? "receiving";
  const editable = canEdit && stage === "receiving";

  const footer =
    note && editable ? (
      <div className="flex flex-wrap items-center justify-between gap-2">
        {comparison ? (
          <button type="button" onClick={() => setComparing(false)} className={SECONDARY}>
            กลับไปสแกน
          </button>
        ) : (
          <button type="button" onClick={cancel} disabled={busy} className="text-sm font-medium text-red-600 hover:text-red-700">
            ยกเลิกใบรับ
          </button>
        )}
        {comparison ? (
          <button type="button" onClick={submit} disabled={busy || received === 0} className={PRIMARY}>
            {comparison.missing > 0 ? `ขาด ${comparison.missing} คัน ส่งเฉพาะ ${received} คัน` : `ส่งให้ผู้จัดการ ${received} คัน`}
          </button>
        ) : step === 0 ? (
          <button type="button" onClick={() => setStep(1)} className={PRIMARY}>
            ไปสแกนรถ{note.bikes.length > 0 ? ` (${note.bikes.length} คัน)` : ""}
          </button>
        ) : (
          <button type="button" onClick={submit} disabled={busy || received === 0} className={PRIMARY}>
            สแกนเสร็จแล้ว ส่งให้ผู้จัดการ
          </button>
        )}
      </div>
    ) : undefined;

  return (
    <FormModal open onClose={onClose} title={title} maxWidth="max-w-5xl" fullOnPhone footer={footer}>
      {loadError ? (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {loadError}
        </p>
      ) : noteId && !note ? (
        <div className="space-y-3">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-10 animate-pulse rounded-lg bg-gray-100" />
          ))}
        </div>
      ) : (
        <>
          <Steps
            current={stage === "receiving" ? step : stage === "approved" ? 3 : 2}
            onChoose={
              note && editable
                ? (chosen) => {
                    setComparing(false);
                    setStep(chosen);
                  }
                : undefined
            }
          />
          {note?.return_reason && stage === "receiving" && (
            <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              ผู้จัดการส่งกลับ: {note.return_reason}
            </p>
          )}
          {!note ? (
            <OpenNote
              onOpened={(opened) => {
                showNote(opened);
                onChanged();
              }}
              onStep={setStep}
            />
          ) : stage !== "receiving" ? (
            <Approval
              key={note.id}
              note={note}
              canApprove={canApprove}
              busy={busy}
              change={change}
              onCancel={canEdit && stage === "submitted" ? cancel : undefined}
            />
          ) : comparison ? (
            <Compare note={note} comparison={comparison} onAnswer={setAnswers} />
          ) : step === 0 ? (
            <Paper note={note} editable={editable} busy={busy} change={change} onRead={showNote} onChanged={onChanged} />
          ) : (
            <Scanning note={note} editable={editable} change={change} showNote={showNote} onChanged={onChanged} />
          )}
        </>
      )}
    </FormModal>
  );
}

type Change = (method: string, path: string, body?: unknown, failed?: string) => Promise<BikeNoteApi | null>;

// ─── Step 1: open the note and photograph the paper ───────────────────────────

/** What came out of reading a photo, in one or two sentences */
function tellReading({ added, skipped, problem }: DocumentReadApi) {
  if (problem) {
    alertError(problem);
    return;
  }
  if (skipped.length > 0) {
    // Usually one reason for all: the same paper was photographed for another note
    const reasons = [...new Set(skipped.map((s) => s.reason))].map((reason) => {
      const bikes = skipped.filter((s) => s.reason === reason);
      const names = bikes.length > 3 ? `${bikes.length} คัน` : `คัน ${bikes.map((s) => s.chassis_number).join(", ")}`;
      return `${names} ${reason}`;
    });
    alertError(`อ่านได้เพิ่ม ${added} คัน ที่ไม่ได้เพิ่ม: ${reasons.join(" · ")}`);
    return;
  }
  toastSuccess(added > 0 ? `อ่านรายการได้ ${added} คัน` : "รถในรูปนี้อยู่ในรายการครบแล้ว");
}

function PhotoButton({
  label,
  hint,
  reading,
  onFile,
}: {
  label: string;
  hint?: string;
  reading: boolean;
  onFile: (file: File) => void;
}) {
  return (
    <label
      className={`flex w-full flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed border-primary-500 bg-primary-50 px-4 py-6 text-center transition-colors ${
        reading ? "opacity-70" : "cursor-pointer hover:bg-blue-100"
      }`}
    >
      <span className="text-base font-semibold text-primary-700">{reading ? "กำลังอ่านใบส่งของ…" : label}</span>
      {hint && <span className="text-xs text-gray-600">{hint}</span>}
      <input
        type="file"
        accept={DOCUMENT_TYPES}
        className="hidden"
        disabled={reading}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onFile(file);
        }}
      />
    </label>
  );
}

function OpenNote({ onOpened, onStep }: { onOpened: (note: BikeNoteApi) => void; onStep: (step: number) => void }) {
  const [supplier, setSupplier] = useState("");
  const [date, setDate] = useState(todayLocalISO());
  const [suppliers, setSuppliers] = useState<string[]>([]);
  const [working, setWorking] = useState<"photo" | "blank" | null>(null);

  useEffect(() => {
    apiFetch<{ data: SupplierDefaultsApi[] }>("/delivery-notes/suppliers")
      .then(({ data }) => {
        setSuppliers([...new Set(data.map((s) => s.supplier_name))]);
        const latest = data.find((s) => s.document_type === "motorcycle") ?? data[0];
        if (latest) setSupplier((s) => s || latest.supplier_name);
      })
      .catch(() => undefined); // only a convenience
  }, []);

  async function openNote(photo?: File) {
    if (!supplier.trim()) {
      alertError("กรุณากรอกผู้จำหน่าย");
      return;
    }
    setWorking(photo ? "photo" : "blank");
    let opened: BikeNoteApi | null = null;
    try {
      opened = (
        await apiFetch<{ data: BikeNoteApi }>("/bike-receivings", {
          method: "POST",
          body: JSON.stringify({ supplier_name: supplier.trim(), received_date: date }),
        })
      ).data;
      if (photo) {
        const result = await uploadFile<{ note: BikeNoteApi; read: DocumentReadApi }>(
          `/bike-receivings/${opened.id}/files`,
          photo
        );
        opened = result.note;
        tellReading(result.read);
      }
    } catch (err) {
      alertError(messageOf(err, "เปิดใบรับรถไม่สำเร็จ"));
    }
    setWorking(null);
    // A photo that failed to upload can be added again on the note that is open now
    if (opened) {
      onStep(photo ? 0 : 1);
      onOpened(opened);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Label text="ผู้จำหน่าย">
          <input
            type="text"
            value={supplier}
            list="bike-suppliers"
            onChange={(e) => setSupplier(e.target.value)}
            className={`${INPUT} ${PLAIN}`}
          />
          <datalist id="bike-suppliers">
            {suppliers.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Label>
        <Label text="วันที่รับรถ">
          <DateInput required value={date} onChange={setDate} className={`${INPUT} ${PLAIN}`} />
        </Label>
      </div>
      <PhotoButton
        label="ถ่ายรูปใบส่งของที่มากับรถ"
        hint="ระบบอ่านรายการรถจากรูปให้ แล้วเริ่มสแกนได้เลย"
        reading={working === "photo"}
        onFile={openNote}
      />
      <button
        type="button"
        disabled={working !== null}
        onClick={() => openNote()}
        className="w-full py-2 text-center text-sm font-medium text-gray-600 hover:text-gray-900 disabled:opacity-50"
      >
        {working === "blank" ? "กำลังเปิดใบรับ…" : "ไม่มีรูปใบส่งของ เริ่มสแกนเลย"}
      </button>
    </div>
  );
}

/** One value of a bike that is saved when the field is left */
function Cell({
  bike,
  field,
  label,
  disabled,
  save,
  className = "",
}: {
  bike: BikeApi;
  field: "chassis_number" | "engine_number" | "model" | "model_version" | "model_code" | "color";
  label: string;
  disabled: boolean;
  save: (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
  className?: string;
}) {
  const stored = bike[field] ?? "";
  const [value, setValue] = useState(stored);
  useEffect(() => setValue(stored), [stored]);
  return (
    <input
      type="text"
      aria-label={`${label} คัน ${bike.chassis_number.slice(-6)}`}
      placeholder={label}
      value={value}
      disabled={disabled}
      onChange={(e) => setValue(e.target.value)}
      onBlur={async () => {
        if (value.trim() === stored) return;
        if (!(await save(bike, { [field]: value.trim() || null }))) setValue(stored);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      className={`${INPUT} ${bike.unsure.includes(field) ? MARKED : PLAIN} disabled:bg-gray-50 ${className}`}
    />
  );
}

function Paper({
  note,
  editable,
  busy,
  change,
  onRead,
  onChanged,
}: {
  note: BikeNoteApi;
  editable: boolean;
  busy: boolean;
  change: Change;
  onRead: (note: BikeNoteApi) => void;
  onChanged: () => void;
}) {
  const [reading, setReading] = useState(false);
  const [docNumber, setDocNumber] = useState(note.supplier_doc_number ?? "");
  const [expected, setExpected] = useState(note.expected_count ? String(note.expected_count) : "");
  const [docNumberRead, setDocNumberRead] = useState(false);
  const [newFrame, setNewFrame] = useState("");
  useEffect(() => setDocNumber(note.supplier_doc_number ?? ""), [note.supplier_doc_number]);
  useEffect(() => setExpected(note.expected_count ? String(note.expected_count) : ""), [note.expected_count]);

  async function addPhoto(file: File) {
    setReading(true);
    try {
      const result = await uploadFile<{ note: BikeNoteApi; read: DocumentReadApi }>(
        `/bike-receivings/${note.id}/files`,
        file
      );
      onRead(result.note);
      onChanged();
      if (result.read.supplier_doc_number) setDocNumberRead(true);
      tellReading(result.read);
    } catch (err) {
      alertError(messageOf(err, "อัปโหลดรูปไม่สำเร็จ"));
    } finally {
      setReading(false);
    }
  }

  const saveBike = (bike: BikeApi, changes: Record<string, unknown>) =>
    change("PATCH", `/${note.id}/bikes`, { bikes: [{ id: bike.id, ...changes }] });

  async function saveHeader(changes: Record<string, unknown>) {
    return change("PATCH", `/${note.id}`, changes);
  }

  async function addByHand(e: FormEvent) {
    e.preventDefault();
    const chassis = newFrame.trim();
    if (!chassis) return;
    if (await change("POST", `/${note.id}/bikes`, { chassis_number: chassis }, "เพิ่มรถไม่สำเร็จ")) setNewFrame("");
  }

  const count = note.bikes.length;
  const wanted = Math.trunc(toNum(expected));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start gap-4">
        <Files note={note} />
        {editable && (
          <div className="min-w-[14rem] flex-1">
            <PhotoButton
              label={note.files.length > 0 ? "เพิ่มอีกหน้า" : "ถ่ายรูปใบส่งของที่มากับรถ"}
              hint={note.files.length > 0 ? undefined : "ระบบอ่านรายการรถจากรูปให้"}
              reading={reading}
              onFile={addPhoto}
            />
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Label
          text="เลขที่ใบส่งของ"
          hint={docNumberRead ? <span className="text-amber-700">อ่านจากรูป เทียบกับกระดาษอีกครั้ง</span> : undefined}
        >
          <input
            type="text"
            value={docNumber}
            disabled={!editable}
            onChange={(e) => {
              setDocNumber(e.target.value);
              setDocNumberRead(false);
            }}
            onBlur={async () => {
              if (docNumber.trim() === (note.supplier_doc_number ?? "")) return;
              if (!(await saveHeader({ supplier_doc_number: docNumber.trim() || null }))) {
                setDocNumber(note.supplier_doc_number ?? "");
              }
            }}
            className={`${INPUT} ${docNumberRead ? MARKED : PLAIN}`}
          />
        </Label>
        <Label
          text="จำนวนคันบนใบส่งของ"
          hint={
            wanted > 0 && wanted !== count ? (
              <span className="text-amber-700">
                ในรายการมี {count} คัน {wanted > count ? `ขาดอีก ${wanted - count}` : `เกินมา ${count - wanted}`}
              </span>
            ) : wanted > 0 ? (
              <span className="text-green-700">ตรงกับรายการ</span>
            ) : (
              "ใส่เพื่อเช็คว่าอ่านครบ"
            )
          }
        >
          <input
            type="number"
            inputMode="numeric"
            min={1}
            value={expected}
            disabled={!editable}
            onChange={(e) => setExpected(e.target.value)}
            onBlur={() => {
              if (wanted !== (note.expected_count ?? 0)) void saveHeader({ expected_count: wanted > 0 ? wanted : null });
            }}
            className={`${INPUT} ${PLAIN}`}
          />
        </Label>
        <div className="col-span-2 text-sm text-gray-600">
          <p className="mb-1 text-xs font-medium text-gray-600">ผู้จำหน่าย</p>
          <p className="text-gray-900">{note.supplier_name}</p>
          <p className="text-xs">
            รับวันที่ {formatDate(note.received_date)} โดย {note.received_by?.name ?? "—"}
          </p>
        </div>
      </div>

      <section>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-gray-900">รถในใบส่งของ {count} คัน</h3>
          {note.files.length > 0 && count > 0 && (
            <span className="text-xs text-gray-500">อ่านเลขตัวถังผิดบ้างไม่เป็นไร ตอนสแกนระบบใช้เลขจากป้ายรถ</span>
          )}
        </div>
        {count === 0 ? (
          <p className="rounded-xl border border-gray-200 px-4 py-8 text-center text-sm text-gray-500">
            ยังไม่มีรายการ ถ่ายรูปใบส่งของ หรือไปสแกนรถได้เลย ระบบจะเพิ่มคันที่สแกนให้เอง
          </p>
        ) : (
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
            {note.bikes.map((bike, i) => (
              <PaperRow
                key={bike.id}
                bike={bike}
                number={i + 1}
                editable={editable}
                save={saveBike}
                onRemove={() => change("DELETE", `/${note.id}/bikes/${bike.id}`, undefined, "ลบไม่สำเร็จ")}
              />
            ))}
          </ul>
        )}
        {editable && (
          <form onSubmit={addByHand} className="mt-3 flex gap-2">
            <input
              type="text"
              aria-label="เลขตัวถังที่จะเพิ่ม"
              placeholder="พิมพ์เลขตัวถังของคันที่ขาด"
              value={newFrame}
              onChange={(e) => setNewFrame(e.target.value)}
              className={`${INPUT} ${PLAIN} font-mono uppercase placeholder:font-sans placeholder:normal-case sm:max-w-xs`}
            />
            <button type="submit" disabled={busy || !newFrame.trim()} className={`${SECONDARY} whitespace-nowrap`}>
              เพิ่มรถ
            </button>
          </form>
        )}
      </section>
    </div>
  );
}

/** A bike on the paper. On a phone one line, which opens for correcting; on a wide screen all fields. */
function PaperRow({
  bike,
  number,
  editable,
  save,
  onRemove,
}: {
  bike: BikeApi;
  number: number;
  editable: boolean;
  save: (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
  onRemove: () => void;
}) {
  const [open, setOpen] = useState(false);
  const cell = { bike, disabled: !editable, save };
  return (
    <li className="px-3 py-2.5">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 text-left lg:hidden"
      >
        <span className="w-5 shrink-0 text-xs text-gray-400">{number}</span>
        <span className="min-w-0 flex-1">
          <Frame number={bike.chassis_number} />
          <span className="block truncate text-xs text-gray-500">{describe(bike)}</span>
        </span>
        {bike.received_at ? (
          <span className="shrink-0 text-xs text-green-700">✓ สแกนแล้ว</span>
        ) : (
          <span className="shrink-0 text-xs text-gray-500">{open ? "ปิด" : "แก้"}</span>
        )}
      </button>
      <div className={`${open ? "mt-3 grid" : "hidden"} grid-cols-2 items-center gap-2 lg:mt-0 lg:grid lg:grid-cols-12`}>
        <div className="col-span-2 flex items-center gap-2 lg:col-span-4">
          <span className="hidden w-6 shrink-0 text-xs text-gray-400 lg:block">{number}</span>
          {bike.received_at ? (
            <span className="hidden lg:block">
              <Frame number={bike.chassis_number} /> <span className="text-xs text-green-700">✓ สแกนแล้ว</span>
            </span>
          ) : (
            <Cell {...cell} field="chassis_number" label="เลขตัวถัง" className="font-mono uppercase" />
          )}
        </div>
        <div className="lg:col-span-2">
          <Cell {...cell} field="model_version" label="SKU (แบบ)" className="uppercase" />
        </div>
        <div className="lg:col-span-1">
          <Cell {...cell} field="color" label="สี" />
        </div>
        <div className="lg:col-span-2">
          <Cell {...cell} field="model" label="รุ่น" />
        </div>
        <div className="lg:col-span-2">
          <Cell {...cell} field="engine_number" label="เลขเครื่อง" className="font-mono uppercase" />
        </div>
        {editable && !bike.received_at && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`ลบคัน ${bike.chassis_number}`}
            className="col-span-2 justify-self-end text-xs text-red-500 hover:text-red-700 lg:col-span-1"
          >
            ลบ
          </button>
        )}
      </div>
    </li>
  );
}

// ─── Step 2: scan the bikes ───────────────────────────────────────────────────

const FEEDBACK_STYLES: Record<Feedback["tone"], string> = {
  ok: "border-green-300 bg-green-50 text-green-900",
  warn: "border-amber-300 bg-amber-50 text-amber-900",
  error: "border-red-300 bg-red-50 text-red-900",
};

/** The label's other barcode passes the camera right after the first one */
const SAME_LABEL_MS = 4000;

function Scanning({
  note,
  editable,
  change,
  showNote,
  onChanged,
}: {
  note: BikeNoteApi;
  editable: boolean;
  change: Change;
  showNote: (note: BikeNoteApi) => void;
  onChanged: () => void;
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [typed, setTyped] = useState("");
  const [filter, setFilter] = useState<"open" | "done">("open");
  const [opened, setOpened] = useState<string | null>(null);
  const last = useRef<{ chassis: string; at: number } | null>(null);
  const field = useRef<HTMLInputElement>(null);

  // A hand scanner types into this field. On a phone, focus would open the keyboard.
  useEffect(() => {
    if (window.matchMedia?.("(pointer: fine)").matches) field.current?.focus();
  }, []);

  async function send(code: string, method: "camera" | "scanner") {
    const parsed = parseBikeCode(code);
    const recent = last.current;
    if (method === "camera" && parsed && recent && Date.now() - recent.at < SAME_LABEL_MS && codeFits(parsed, recent.chassis)) {
      recent.at = Date.now(); // still in view
      return;
    }
    try {
      const { data } = await apiFetch<{ data: { scan: ScanOutcome; note: BikeNoteApi } }>(
        `/bike-receivings/${note.id}/scan`,
        { method: "POST", body: JSON.stringify({ code, method }) }
      );
      showNote(data.note);
      onChanged();
      show(data.scan, data.note);
    } catch (err) {
      signal("error");
      setFeedback({ tone: "error", title: messageOf(err, "บันทึกการสแกนไม่สำเร็จ ลองใหม่") });
      // Don't repeat the same complaint while the label is still in view
      if (parsed?.kind === "frame") last.current = { chassis: parsed.chassis, at: Date.now() };
    }
  }

  function show(scan: ScanOutcome, after: BikeNoteApi) {
    if (scan.result === "need_frame") {
      signal("warn");
      setFeedback({ tone: "warn", title: "ไม่พบคันนี้ในรายการ สแกนบาร์โค้ดเลขตัวถัง 17 หลัก (ป้ายยามาฮ่าอยู่แถบล่าง)" });
      return;
    }
    const bike = after.bikes.find((b) => b.id === scan.bike_id);
    if (bike) last.current = { chassis: bike.chassis_number, at: Date.now() };
    if (scan.result === "already") {
      signal("warn");
      setFeedback({ tone: "warn", title: "คันนี้สแกนไปแล้ว", bike });
      return;
    }
    // Not on the list is received like any other: usually the photo was read wrongly, and
    // stopping at each of them would hold up the work. They are compared once, at the end.
    signal("ok");
    const differs = scan.result === "added" && after.bikes.some((b) => b.on_document);
    setFeedback({ tone: "ok", title: "รับแล้ว", bike, aside: differs ? "เลขไม่ตรงกับที่อ่านจากรูป ไว้ดูตอนส่ง" : undefined });
  }

  /** From a hand scanner: a whole code. Typed by hand: the last digits of a bike on the list. */
  async function submitTyped(e: FormEvent) {
    e.preventDefault();
    const text = fromThaiKeys(typed).trim().toUpperCase();
    setTyped("");
    if (!text) return;
    if (parseBikeCode(text)) {
      await send(text, "scanner");
      return;
    }
    const matches = note.bikes.filter((b) => b.chassis_number.endsWith(text));
    if (text.length < 3 || matches.length === 0) {
      signal("error");
      setFeedback({ tone: "error", title: `ไม่พบรถที่ลงท้ายด้วย ${text} ในรายการ พิมพ์เลขตัวถังให้ครบ 17 หลัก` });
    } else if (matches.length > 1) {
      setFeedback({ tone: "warn", title: `มี ${matches.length} คันที่ลงท้ายด้วย ${text} พิมพ์ให้ยาวขึ้น` });
    } else {
      await receiveByHand(matches[0]!);
    }
  }

  async function receiveByHand(bike: BikeApi) {
    if (bike.received_at) {
      setFeedback({ tone: "warn", title: "คันนี้รับไปแล้ว", bike });
      return;
    }
    const ok = await confirm({
      title: "รับคันนี้โดยไม่สแกน?",
      text: `เทียบเลขตัวถังบนตัวรถแล้วว่าเป็น ${bike.chassis_number}`,
      confirmText: "ตรงกัน รับคันนี้",
    });
    if (!ok) return;
    const after = await change("PUT", `/${note.id}/bikes/${bike.id}/received`, { received: true });
    const now = after?.bikes.find((b) => b.id === bike.id);
    if (now) setFeedback({ tone: "ok", title: "รับแล้ว", bike: now });
  }

  const listed = note.bikes.some((b) => b.on_document);
  const done = note.bikes.filter((b) => b.received_at);
  // A row that is probably a scanned bike, read wrongly, is nothing to look for any more
  const found = new Set(note.bikes.map((b) => b.looks_like));
  const waiting = note.bikes.filter((b) => !b.received_at && !found.has(b.id));
  const target = note.counts.on_paper;
  const percent = target > 0 ? Math.min(100, Math.round((done.length / target) * 100)) : 0;
  const odd = oddBikes(note).length;
  // Newest scan on top
  const rows =
    filter === "open" ? waiting : [...done].sort((a, b) => (b.received_at! > a.received_at! ? 1 : -1));

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-3">
        <div>
          <div className="flex items-end justify-between">
            <p className="text-sm font-medium text-gray-600">รับแล้ว</p>
            <p className="tabular-nums text-gray-500">
              <span className="text-3xl font-bold text-gray-900">{done.length}</span>
              {target > 0 ? ` / ${target} คัน` : " คัน"}
            </p>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-gray-100">
            <div
              className={`h-full rounded-full transition-all ${percent === 100 ? "bg-green-500" : "bg-primary-600"}`}
              style={{ width: `${percent}%` }}
            />
          </div>
          {odd > 0 && <p className="mt-1 text-xs text-gray-500">เลขไม่ตรงกับที่อ่านจากรูป {odd} คัน ไว้ดูทีเดียวตอนส่ง</p>}
        </div>

        {editable && (
          <>
            <BikeScanner onCode={(text) => send(text, "camera")} />
            <form onSubmit={submitTyped} className="flex gap-2">
              <input
                ref={field}
                type="text"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                aria-label="ยิงบาร์โค้ดหรือพิมพ์เลขท้าย"
                placeholder="ยิงบาร์โค้ด หรือพิมพ์เลขท้ายตัวถัง"
                autoComplete="off"
                autoCapitalize="characters"
                className={`${INPUT} ${PLAIN}`}
              />
              <button type="submit" disabled={!typed.trim()} className={SECONDARY}>
                ตกลง
              </button>
            </form>
          </>
        )}

        {feedback && (
          <div role="status" className={`rounded-xl border px-4 py-3 ${FEEDBACK_STYLES[feedback.tone]}`}>
            <p className="text-base font-semibold">
              {feedback.tone === "ok" && "✓ "}
              {feedback.title}
            </p>
            {feedback.bike && (
              <p className="mt-0.5 text-sm">
                <Frame number={feedback.bike.chassis_number} /> <span className="block">{describe(feedback.bike)}</span>
              </p>
            )}
            {feedback.aside && <p className="mt-1 text-xs text-gray-600">{feedback.aside}</p>}
          </div>
        )}
      </div>

      <div>
        <div className="mb-2 flex rounded-lg bg-gray-100 p-1">
          {(
            [
              ["open", listed ? `ยังไม่สแกน ${waiting.length}` : "ยังไม่สแกน"],
              ["done", `สแกนแล้ว ${done.length}`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              onClick={() => setFilter(value)}
              className={`flex-1 rounded-md px-3 py-2 text-sm font-semibold transition-colors ${
                filter === value ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-900"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {rows.length === 0 ? (
          <p className="rounded-xl border border-gray-200 px-4 py-8 text-center text-sm text-gray-500">
            {filter === "done" ? "ยังไม่ได้สแกนรถ" : listed ? "สแกนครบทุกคันในใบส่งของแล้ว" : "ไม่มีรายการจากใบส่งของ คันที่สแกนจะเพิ่มให้เอง"}
          </p>
        ) : (
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
            {rows.map((bike) => (
              <ScanRow
                key={bike.id}
                bike={bike}
                differs={listed && !bike.on_document}
                open={opened === bike.id}
                editable={editable}
                onToggle={() => setOpened(opened === bike.id ? null : bike.id)}
                onReceive={() => receiveByHand(bike)}
                onUndo={() => change("PUT", `/${note.id}/bikes/${bike.id}/received`, { received: false })}
                onSave={(changes) => change("PATCH", `/${note.id}/bikes`, { bikes: [{ id: bike.id, ...changes }] })}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function ScanRow({
  bike,
  differs,
  open,
  editable,
  onToggle,
  onReceive,
  onUndo,
  onSave,
}: {
  bike: BikeApi;
  /** Its number was not found on the paper */
  differs: boolean;
  open: boolean;
  editable: boolean;
  onToggle: () => void;
  onReceive: () => void;
  onUndo: () => void;
  onSave: (changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-gray-50"
      >
        <span
          className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
            bike.received_at ? "bg-green-500 text-white" : "border-2 border-gray-300"
          }`}
        >
          {bike.received_at ? "✓" : ""}
        </span>
        <span className="min-w-0 flex-1">
          <Frame number={bike.chassis_number} />
          <span className="block truncate text-xs text-gray-500">{describe(bike)}</span>
          {bike.condition_note && <span className="block text-xs text-red-600">ตำหนิ: {bike.condition_note}</span>}
        </span>
        {differs && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">ไม่ตรงกับรูป</span>}
        {bike.scan_method === "manual" && (
          <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">รับด้วยมือ</span>
        )}
      </button>
      {open && editable && (
        <div className="space-y-2 bg-gray-50 px-3 py-3">
          <div className="grid grid-cols-2 gap-2">
            <Label text="สี">
              <Cell bike={bike} field="color" label="สี" disabled={false} save={(_, changes) => onSave(changes)} />
            </Label>
            <Label text="เลขเครื่อง (ถ้ามี)">
              <Cell
                bike={bike}
                field="engine_number"
                label="เติมจากใบกำกับทีหลังได้"
                disabled={false}
                save={(_, changes) => onSave(changes)}
                className="font-mono uppercase placeholder:font-sans placeholder:normal-case"
              />
            </Label>
          </div>
          <ConditionNote bike={bike} onSave={onSave} />
          {bike.received_at ? (
            <button type="button" onClick={onUndo} className="text-sm font-medium text-red-600 hover:text-red-700">
              ยกเลิกการรับคันนี้
            </button>
          ) : (
            <button type="button" onClick={onReceive} className={`${SECONDARY} w-full`}>
              บาร์โค้ดอ่านไม่ได้ รับคันนี้ด้วยมือ
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function ConditionNote({
  bike,
  onSave,
}: {
  bike: BikeApi;
  onSave: (changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
}) {
  const stored = bike.condition_note ?? "";
  const [value, setValue] = useState(stored);
  useEffect(() => setValue(stored), [stored]);
  return (
    <Label text="ตำหนิหรือของไม่ครบ">
      <input
        type="text"
        value={value}
        placeholder="เช่น รอยขีดที่ฝาข้างซ้าย"
        maxLength={500}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value.trim() !== stored && void onSave({ condition_note: value.trim() || null })}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && e.currentTarget.blur()}
        className={`${INPUT} ${PLAIN}`}
      />
    </Label>
  );
}

// ─── Before submitting: the numbers that differ from the photo, all at once ───

/** What staff said about a scanned bike: the row of the paper it is, or one of these */
const UNREAD = "unread";
const NOT_ON_PAPER = "none";
type Answers = Record<string, string>;

interface Comparison {
  rows: Array<{ bike: BikeApi; answer: string; paper: BikeApi | null }>;
  /** Rows of the paper that no scanned bike is */
  open: BikeApi[];
  missing: number;
  extra: number;
  /** For the API */
  on_paper: Array<{ id: string; paper_id: string | null }>;
}

/** Staff's answers, completed with what is most likely, so that usually nothing has to be chosen. */
function compare(note: BikeNoteApi, answers: Answers): Comparison {
  const paper = note.bikes.filter((b) => b.on_document);
  const open = new Map(paper.filter((b) => !b.received_at).map((b) => [b.id, b]));
  const odd = oddBikes(note);
  const chosen = new Map<string, string>();
  for (const { id } of odd) {
    const answer = answers[id];
    if (answer === UNREAD || answer === NOT_ON_PAPER || (answer && open.has(answer))) chosen.set(id, answer);
  }
  const taken = new Set(chosen.values());
  for (const { id, looks_like } of odd) {
    if (!chosen.has(id) && looks_like && open.has(looks_like) && !taken.has(looks_like)) chosen.set(id, looks_like);
  }
  // The paper has more bikes than were read from the photo: the others are probably those
  let unread = (note.expected_count ?? 0) - paper.length - [...chosen.values()].filter((a) => a === UNREAD).length;
  for (const { id } of odd) if (!chosen.has(id)) chosen.set(id, unread-- > 0 ? UNREAD : NOT_ON_PAPER);

  const rows = odd.map((bike) => {
    const answer = chosen.get(bike.id)!;
    return { bike, answer, paper: open.get(answer) ?? null };
  });
  for (const row of rows) if (row.paper) open.delete(row.paper.id);
  const onPaper = rows.filter((row) => row.answer !== NOT_ON_PAPER);
  const added = rows.filter((row) => row.answer === UNREAD).length;
  const found = paper.filter((b) => b.received_at).length + onPaper.length;
  return {
    rows,
    open: [...open.values()],
    missing: Math.max(paper.length + added, note.expected_count ?? 0) - found,
    extra: rows.length - onPaper.length,
    on_paper: onPaper.map((row) => ({ id: row.bike.id, paper_id: row.paper?.id ?? null })),
  };
}

/** A number read from the photo, with the characters that differ from the scanned one marked */
function ReadNumber({ number, scanned }: { number: string; scanned: string }) {
  return (
    <span className="whitespace-nowrap font-mono">
      {[...number].map((c, i) => (c === scanned[i] ? c : <mark key={i} className="rounded bg-amber-200 px-0.5 font-bold">{c}</mark>))}
    </span>
  );
}

function Compare({
  note,
  comparison,
  onAnswer,
}: {
  note: BikeNoteApi;
  comparison: Comparison;
  onAnswer: (update: (all: Answers) => Answers) => void;
}) {
  const { rows, open, missing, extra } = comparison;
  const papers = [...rows.flatMap((row) => row.paper ?? []), ...open];
  const agreeing = note.counts.received - rows.length;
  const answer = (id: string, value: string) =>
    onAnswer((all) => {
      // A row of the paper is one bike: choosing it here takes it from the bike that had it
      const others = Object.entries(all).filter(([, a]) => a !== value || value === UNREAD || value === NOT_ON_PAPER);
      return { ...Object.fromEntries(others), [id]: value };
    });
  const left = rows.filter((row) => row.answer === NOT_ON_PAPER);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-gray-900">ดูใบส่งของอีกครั้ง {rows.length} คัน</h3>
          <p className="mt-1 text-sm text-gray-600">
            {agreeing > 0 && `อีก ${agreeing} คันตรงกับใบแล้ว `}
            ระบบใช้เลขที่สแกนจากป้ายรถ ถ้าจับคู่ให้ถูกแล้วกดส่งได้เลย
          </p>
        </div>
        <Files note={note} />
      </div>

      <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
        {rows.map(({ bike, answer: value, paper }) => (
          <li key={bike.id} className="grid gap-x-6 gap-y-2 px-4 py-3 sm:grid-cols-2 sm:items-center">
            <div className="min-w-0">
              <Frame number={bike.chassis_number} />
              <span className="block truncate text-xs text-gray-500">{describe(paper ? { ...paper, color: bike.color ?? paper.color } : bike)}</span>
            </div>
            <div className="min-w-0">
              <select
                aria-label={`คัน ${bike.chassis_number.slice(-6)} บนใบส่งของคือ`}
                value={value}
                onChange={(e) => answer(bike.id, e.target.value)}
                className={`${INPUT} ${value === NOT_ON_PAPER ? MARKED : PLAIN}`}
              >
                {papers.map((p) => (
                  <option key={p.id} value={p.id}>
                    ในรูปอ่านได้ …{[p.chassis_number.slice(-6), p.color].filter(Boolean).join(" ")}
                  </option>
                ))}
                <option value={UNREAD}>มีในใบ แต่รูปอ่านไม่ได้</option>
                <option value={NOT_ON_PAPER}>ไม่มีในใบส่งของ</option>
              </select>
              {paper && (
                <span className="mt-1 block text-xs text-gray-500">
                  ในรูป <ReadNumber number={paper.chassis_number} scanned={bike.chassis_number} />
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>
      {left.length > 1 && (
        <button
          type="button"
          onClick={() => onAnswer((all) => ({ ...all, ...Object.fromEntries(left.map((row) => [row.bike.id, UNREAD])) }))}
          className="text-sm font-medium text-primary-600 hover:text-primary-700"
        >
          ทั้ง {left.length} คันที่เหลือมีในใบส่งของ
        </button>
      )}

      {open.length > 0 && (
        <div className="rounded-xl border border-red-200 px-4 py-3 text-sm">
          <p className="font-medium text-red-700">อยู่ในใบส่งของแต่ยังไม่ได้สแกน จะไม่เข้าสต็อก</p>
          <ul className="mt-1 space-y-0.5">
            {open.map((b) => (
              <li key={b.id}>
                <Frame number={b.chassis_number} /> <span className="text-xs text-gray-500">{describe(b)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid grid-cols-3 gap-3">
        <Tile label="รับแล้ว" value={`${note.counts.received} คัน`} tone="border-green-200 bg-green-50 text-green-800" />
        <Tile label="ขาดจากใบ" value={`${missing} คัน`} tone={missing > 0 ? "border-red-200 bg-red-50 text-red-700" : ""} />
        <Tile label="เกินจากใบ" value={`${extra} คัน`} tone={extra > 0 ? "border-amber-200 bg-amber-50 text-amber-800" : ""} />
      </div>
    </div>
  );
}

// ─── Step 3: the manager checks and approves ──────────────────────────────────

interface GroupForm {
  brand: string;
  sku: string;
  model: string;
  price: string;
}

function Approval({
  note,
  canApprove,
  busy,
  change,
  onCancel,
}: {
  note: BikeNoteApi;
  canApprove: boolean;
  busy: boolean;
  change: Change;
  onCancel?: () => void;
}) {
  const canInvoice = useAuth().hasAction("receiving", "purchase_invoice");
  const received = note.bikes.filter((b) => b.received_at);
  const missing = note.bikes.filter((b) => !b.received_at);
  const extra = oddBikes(note);
  const damaged = received.filter((b) => b.condition_note);
  const waiting = note.stage === "submitted";
  const editable = waiting && canApprove;

  // Bikes of one SKU share a name and a price, so each is typed once
  const groups = groupBySku(received, (b) => ({ sku: b.model_version, chassis: b.chassis_number }));
  const [forms, setForms] = useState<Record<string, Partial<GroupForm>>>({});
  const formOf = (group: (typeof groups)[number]): GroupForm => {
    const first = <K extends "model" | "selling_price">(key: K) => group.rows.find((b) => b[key])?.[key];
    return {
      brand: group.rows[0]!.brand,
      sku: group.sku ?? "",
      model: first("model") ?? "",
      price: String(first("selling_price") ?? ""),
      ...forms[group.key],
    };
  };
  const edit = (key: string, patch: Partial<GroupForm>) =>
    setForms((all) => ({ ...all, [key]: { ...all[key], ...patch } }));

  async function approve() {
    const bikes: Array<Record<string, unknown>> = [];
    for (const group of groups) {
      const form = formOf(group);
      const name = form.sku || group.rows[0]!.chassis_number.slice(0, 8);
      if (!form.model.trim()) return alertError(`กรุณาใส่ชื่อรุ่นของ ${name}`);
      if (toNum(form.price) <= 0) return alertError(`กรุณาใส่ราคาขายของ ${form.model}`);
      for (const bike of group.rows) {
        bikes.push({
          id: bike.id,
          brand: form.brand.trim() || undefined,
          model: form.model.trim(),
          model_version: form.sku.trim() || null,
          selling_price: toNum(form.price),
        });
      }
    }
    const ok = await confirm({
      title: `อนุมัติรถ ${received.length} คันเข้าสต็อก?`,
      text: "รถจะขายได้ทันที ส่วนต้นทุนจะมาจากใบกำกับภาษีซื้อที่ทำทีหลัง หลังอนุมัติจะแก้ใบรับไม่ได้",
      confirmText: "อนุมัติเข้าสต็อก",
    });
    if (!ok) return;
    if (await change("POST", `/${note.id}/approve`, { expected_updated_at: note.updated_at, bikes }, "อนุมัติไม่สำเร็จ")) {
      toastSuccess(`รถ ${received.length} คันเข้าสต็อกแล้ว`);
    }
  }

  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  async function sendBack(e: FormEvent) {
    e.preventDefault();
    if (await change("POST", `/${note.id}/return`, { reason: reason.trim() })) toastSuccess("ส่งกลับให้ตรวจใหม่แล้ว");
  }

  const invoiced = received.filter((b) => b.invoice?.status === "confirmed").length;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="text-sm text-gray-600">
          <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${STAGE_STYLES[note.stage]}`}>
            {STAGE_LABELS[note.stage]}
          </span>
          <p className="mt-2 text-gray-900">{note.supplier_name}</p>
          <p>
            ใบส่งของ {note.supplier_doc_number ?? "ไม่ได้ระบุเลขที่"} · รับวันที่ {formatDate(note.received_date)}
          </p>
          {note.submitted_by && (
            <p>
              ส่งโดย {note.submitted_by.name} {formatDateTime(note.submitted_at)}
            </p>
          )}
          {note.approved_by && (
            <p>
              อนุมัติโดย {note.approved_by.name} {formatDateTime(note.approved_at)}
            </p>
          )}
        </div>
        <Files note={note} />
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="รับแล้ว" value={`${received.length} คัน`} tone="border-green-200 bg-green-50 text-green-800" />
        <Tile
          label="ขาดจากใบส่งของ"
          value={`${note.counts.missing} คัน`}
          tone={note.counts.missing > 0 ? "border-red-200 bg-red-50 text-red-700" : ""}
        />
        <Tile label="เกินจากใบส่งของ" value={`${note.counts.extra} คัน`} tone={note.counts.extra > 0 ? "border-amber-200 bg-amber-50 text-amber-800" : ""} />
        {note.stage === "approved" ? (
          <Tile
            label="มีใบกำกับแล้ว"
            value={`${invoiced} / ${received.length}`}
            tone={invoiced < received.length ? "border-amber-200 bg-amber-50 text-amber-800" : "border-green-200 bg-green-50 text-green-800"}
          />
        ) : (
          <Tile label="มีตำหนิ" value={`${damaged.length} คัน`} tone={damaged.length > 0 ? "border-red-200 bg-red-50 text-red-700" : ""} />
        )}
      </div>

      {missing.length > 0 && (
        <div className="rounded-xl border border-red-200 px-4 py-3 text-sm">
          <p className="font-medium text-red-700">อยู่ในใบส่งของแต่ไม่ได้สแกน จะไม่เข้าสต็อก</p>
          <ul className="mt-1 space-y-0.5">
            {missing.map((b) => (
              <li key={b.id}>
                <Frame number={b.chassis_number} /> <span className="text-xs text-gray-500">{describe(b)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <section className="space-y-3">
        <h3 className="text-sm font-semibold text-gray-900">
          {editable ? "ตรวจรุ่นและใส่ราคาขาย ทีละ SKU" : "รถที่รับ แยกตาม SKU"}
        </h3>
        {groups.map((group) => {
          const form = formOf(group);
          return (
            <div key={group.key} className="rounded-xl border border-gray-200">
              <div className="grid grid-cols-2 gap-3 border-b border-gray-100 bg-gray-50 px-4 py-3 lg:grid-cols-6">
                {editable ? (
                  <>
                    <Label text="SKU (แบบ)">
                      <input
                        type="text"
                        value={form.sku}
                        placeholder="เติมจากใบกำกับได้"
                        onChange={(e) => edit(group.key, { sku: e.target.value.toUpperCase() })}
                        className={`${INPUT} ${PLAIN} font-mono placeholder:font-sans`}
                      />
                    </Label>
                    <Label text="ยี่ห้อ">
                      <input
                        type="text"
                        value={form.brand}
                        onChange={(e) => edit(group.key, { brand: e.target.value })}
                        className={`${INPUT} ${PLAIN}`}
                      />
                    </Label>
                    <div className="order-1 col-span-2 lg:order-none">
                      <Label text="รุ่น">
                        <input
                          type="text"
                          value={form.model}
                          onChange={(e) => edit(group.key, { model: e.target.value })}
                          className={`${INPUT} ${form.model.trim() ? PLAIN : MARKED}`}
                        />
                      </Label>
                    </div>
                    <div className="order-1 lg:order-none">
                      <Label text="ราคาขายต่อคัน (รวม VAT)">
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step={0.01}
                          value={form.price}
                          onChange={(e) => edit(group.key, { price: e.target.value })}
                          className={`${INPUT} ${toNum(form.price) > 0 ? PLAIN : MARKED}`}
                        />
                      </Label>
                    </div>
                  </>
                ) : (
                  <div className="lg:col-span-5">
                    <p className="font-semibold text-gray-900">
                      {form.brand}{" "}
                      {group.sku && <span className="mr-2 font-mono">{group.sku}</span>}
                      {form.model || "ยังไม่ทราบรุ่น"}
                    </p>
                    <p className="text-sm text-gray-600">ราคาขาย {formatPrice(form.price)}</p>
                  </div>
                )}
                <div className="order-2 self-center text-right text-sm lg:order-none">
                  <p className="text-lg font-bold text-gray-900">{group.rows.length} คัน</p>
                  <p className="text-xs text-gray-500">{countColors(group.rows.map((b) => b.color))}</p>
                </div>
              </div>
              <ul className="grid gap-x-6 px-4 py-2 sm:grid-cols-2">
                {group.rows.map((b) => (
                  <li key={b.id} className="flex flex-wrap items-baseline justify-between gap-x-2 border-b border-gray-50 py-1.5">
                    <span>
                      <Frame number={b.chassis_number} />{" "}
                      <span className="text-xs text-gray-500">{b.color ?? ""}</span>
                    </span>
                    <span className="text-xs text-gray-500">
                      {extra.includes(b) && <span className="mr-1 text-amber-700">นอกใบ</span>}
                      {b.scan_method === "manual" && <span className="mr-1">รับด้วยมือ</span>}
                      {note.stage === "approved" &&
                        (b.invoice ? (
                          <span className={b.invoice.status === "confirmed" ? "text-green-700" : "text-amber-700"}>
                            ใบกำกับ {b.invoice.invoice_number}
                            {b.invoice.status === "draft" && " (ร่าง)"}
                          </span>
                        ) : (
                          <span className="text-amber-700">รอใบกำกับ</span>
                        ))}
                    </span>
                    {b.condition_note && <span className="w-full text-xs text-red-600">ตำหนิ: {b.condition_note}</span>}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>

      {note.stage === "approved" && canInvoice && received.some((b) => !b.invoice) && (
        <Link href={`/purchase-invoices?note=${note.id}`} className={`${PRIMARY} inline-block`}>
          ทำใบกำกับภาษีซื้อจากใบรับนี้
        </Link>
      )}

      {waiting && !canApprove && (
        <p className="rounded-lg border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm text-yellow-800">
          รอผู้จัดการตรวจและอนุมัติ รถจะเข้าสต็อกหลังจากนั้น
        </p>
      )}
      {editable &&
        (returning ? (
          <form onSubmit={sendBack} className="space-y-2 rounded-xl border border-gray-200 p-4">
            <Label text="บอกพนักงานว่าต้องตรวจอะไรใหม่">
              <input type="text" autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} className={`${INPUT} ${PLAIN}`} />
            </Label>
            <div className="flex gap-2">
              <button type="submit" disabled={busy || !reason.trim()} className={PRIMARY}>
                ส่งกลับ
              </button>
              <button type="button" onClick={() => setReturning(false)} className={SECONDARY}>
                ไม่ส่งกลับ
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-4">
            <div className="flex gap-4 whitespace-nowrap text-sm font-medium">
              <button type="button" onClick={() => setReturning(true)} disabled={busy} className="text-gray-700 hover:text-gray-900">
                ส่งกลับให้ตรวจใหม่
              </button>
              {onCancel && (
                <button type="button" onClick={onCancel} disabled={busy} className="text-red-600 hover:text-red-700">
                  ยกเลิกใบรับ
                </button>
              )}
            </div>
            <button type="button" onClick={approve} disabled={busy} className={APPROVE}>
              อนุมัติเข้าสต็อก {received.length} คัน
            </button>
          </div>
        ))}
    </div>
  );
}
