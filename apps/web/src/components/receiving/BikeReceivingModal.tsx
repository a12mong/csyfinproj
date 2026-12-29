"use client";

import { FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import DateInput from "@/components/DateInput";
import FormModal from "@/components/FormModal";
import Select from "@/components/Select";
import { Segments } from "@/components/Tabs";
import { Badge, Button, buttonClass, Field, IconButton, Input, inputLook, Notice, Stat } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError, apiFetch, API_BASE_URL } from "@/lib/api";
import { codeFits, parseBikeCode } from "@/lib/bike-code";
import { productCode, splitCode } from "@/lib/bikeCards";
import {
  BikeApi,
  BikeNoteApi,
  compared,
  countColors,
  DOCUMENT_TYPES,
  DocumentReadApi,
  doubtsOf,
  expectedHere,
  frameUnsure,
  fromThaiKeys,
  groupBySku,
  messageOf,
  ScanOutcome,
  ScanQuestion,
  STAGE_LABELS,
  STAGE_TONES,
  uploadFile,
} from "@/lib/bikeReceiving";
import { formatDate, formatDateTime, formatPrice, todayLocalISO, toNum } from "@/lib/format";
import { MAX_LABEL_PHOTOS, useLabelPhotos, type LabelPhotos as PhotoQueue } from "@/lib/labelPhotos";
import type { SupplierDefaultsApi } from "@/lib/receiving";
import { alertError, confirm, toastSuccess } from "@/lib/swal";
import BikeFacts, { describe, Engine, Frame, ModelColor } from "./BikeFacts";
import BikeScanner, { signal, type TakePicture } from "./BikeScanner";
import LabelPhotos, { TakePhoto } from "./LabelPhotos";
import { DoubtField, FrameLength, PaperCell, PaperDoubts, UnreadLine } from "./PaperCheck";
import ReceivedBike, { type Mark } from "./ReceivedBike";

// ─── Small pieces ─────────────────────────────────────────────────────────────

/** A box for a code: capitals, but not its hint */
const CODE = "font-mono uppercase placeholder:font-sans placeholder:normal-case";

const STEPS = ["ใบส่งของ", "สแกนหรือถ่ายรูปรถ", "อนุมัติเข้าสต็อก"];
/** The step that can be left out */
const OPTIONAL = 1;

function Steps({ current, skipped, onChoose }: { current: number; skipped: boolean; onChoose?: (step: number) => void }) {
  return (
    <ol className="mb-5 flex gap-2">
      {STEPS.map((label, i) => {
        const past = i < current;
        const done = past && !(i === OPTIONAL && skipped);
        const active = i === current;
        const style = active
          ? "border-primary-600 text-primary-700"
          : done
            ? "border-green-500 text-green-700"
            : "border-gray-200 text-gray-500";
        const content = (
          <>
            <span className="mr-1.5 font-bold">{done ? "✓" : i + 1}</span>
            {label}
            {i === OPTIONAL && !done && <span className="whitespace-nowrap font-normal"> ({past ? "ข้าม" : "ข้ามได้"})</span>}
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

/** The pictures of a bike or its label, and a button for the first one or another. Nothing where there are none and none can be added. */
function BikePhotos({
  note,
  bike,
  photos,
  canAdd,
  onDelete,
}: {
  note: BikeNoteApi;
  bike: BikeApi;
  photos: PhotoQueue;
  canAdd: boolean;
  onDelete?: (id: string) => Promise<unknown>;
}) {
  const unsent = photos.unsent.filter((p) => p.bikeId === bike.id);
  const count = bike.label_photos.length + unsent.length;
  const mayAdd = canAdd && count < MAX_LABEL_PHOTOS;
  if (count === 0 && !mayAdd) return null;
  return (
    <div className="flex w-16 shrink-0 flex-col items-center gap-1">
      <LabelPhotos
        bike={bike}
        photos={bike.label_photos}
        urlOf={(photo) => `${API_BASE_URL}/bike-receivings/${note.id}/files/${photo.id}`}
        unsent={unsent}
        onDelete={onDelete}
      />
      {mayAdd && (
        <TakePhoto
          onPhoto={(picture) => photos.add(bike.id, picture, true)}
          aria-label={`ถ่ายรูปรถ คัน ${bike.chassis_number.slice(-6)}`}
          className={
            count > 0
              ? "rounded py-1 text-xs font-medium text-primary-600"
              : "flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-gray-400 px-1 text-center text-xs font-medium text-primary-600 hover:border-primary-500"
          }
        >
          {count > 0 ? "ถ่ายเพิ่ม" : "ถ่ายรูปรถ"}
        </TakePhoto>
      )}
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
  aside?: ReactNode;
}

const REFRESH_MS = 5000;

/** Scanned bikes whose number was not found on the paper. Without a list there is nothing to compare with. */
const oddBikes = (note: BikeNoteApi) =>
  note.bikes.some((b) => b.on_document) ? note.bikes.filter((b) => b.received_at && !b.on_document) : [];

/** Cells and lines of the paper that nobody has looked at though they were not read clearly */
const openDoubts = (note: BikeNoteApi) =>
  note.bikes.filter((b) => !b.missing).reduce((sum, b) => sum + doubtsOf(b).length, 0) + note.unread.length;

/** What to know before a note goes to the manager. None of it holds it up. */
function beforeSending(note: BikeNoteApi) {
  const { received, missing } = note.counts;
  const byPaper = received > note.counts.compared;
  const unlisted = Math.max(0, (expectedHere(note) ?? 0) - note.bikes.filter((b) => b.on_document).length);
  const doubts = openDoubts(note);
  return {
    title:
      missing > 0
        ? `ขาดรถ ${missing} คันจากใบส่งของ ส่งเลยไหม?`
        : byPaper
          ? `รถมาครบ ${received} คันตามใบส่งของ?`
          : `ส่งรถ ${received} คันให้ผู้จัดการ?`,
    text: [
      unlisted > 0 && `อีก ${unlisted} คันบนใบยังไม่มีในรายการ ถ้ารถมาแล้ว กลับไปพิมพ์เลขตัวถังเพิ่มก่อน`,
      missing > unlisted && "คันที่ไม่ได้มาจะไม่เข้าสต็อก ถ้ามาส่งทีหลังให้เปิดใบรับใหม่",
      missing === 0 && (byPaper ? "คันไหนไม่ได้มา กลับไปกด ไม่ได้มา ในรายการรถก่อน" : "ผู้จัดการจะตรวจ แล้วอนุมัติเข้าสต็อก"),
      doubts > 0 && `ยังมี ${doubts} ช่องที่อ่านไม่ชัด ผู้จัดการจะเห็นตอนอนุมัติ`,
    ]
      .filter(Boolean)
      .join(" · "),
    confirmText: missing > 0 ? `ส่งเฉพาะ ${received} คัน` : byPaper ? "มาครบ ส่งให้ผู้จัดการ" : "ส่งให้ผู้จัดการ",
    icon: missing > 0 ? ("warning" as const) : ("question" as const),
  };
}

/** Receiving a truckload of motorcycles on one page: the delivery note, scans or pictures of the bikes for who wants them, approval. */
export default function BikeReceivingModal({ noteId, onClose, onChanged }: Props) {
  const { hasPermission, hasAction } = useAuth();
  const canEdit = hasPermission("receiving", "canEdit");
  const canApprove = hasAction("receiving", "approve");

  const [note, setNote] = useState<BikeNoteApi | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [step, setStep] = useState(0);
  /** The question which bikes on the paper the scanned ones are that are not on it, before submitting */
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
      .then((opened) => setStep(opened.counts.compared > 0 ? 1 : 0))
      .catch((err) => setLoadError(messageOf(err, "โหลดใบรับรถไม่สำเร็จ")));
  }, [noteId, load]);

  const photos = useLabelPhotos(id, load);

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
    if (asked.needs_photo) {
      setStep(0);
      alertError("ถ่ายรูปใบส่งของก่อน แล้วค่อยส่งให้ผู้จัดการ");
      return;
    }
    let body: Record<string, unknown>;
    if (oddBikes(asked).length > 0) {
      if (!comparing) {
        setComparing(true);
        return;
      }
      const { on_paper, not_on_paper, missing } = compare(asked, answers);
      body = { on_paper, not_on_paper, accept_missing: missing > 0 };
    } else {
      const ok = await confirm({ ...beforeSending(asked), cancelText: "กลับ" });
      if (!ok) return;
      // Someone may have changed the list on another phone while the question was open
      const now = newest.current!.counts;
      if (now.received !== asked.counts.received || now.missing !== asked.counts.missing) {
        alertError("รายการรถเปลี่ยนระหว่างนี้ กรุณาดูจำนวนแล้วส่งอีกครั้ง");
        return;
      }
      body = { accept_missing: now.missing > 0 };
    }
    // Refused when the note changed since, e.g. by a scan on the other phone
    const sent = await change("POST", `/${asked.id}/submit`, { ...body, expected_updated_at: newest.current!.updated_at });
    if (!sent) return;
    setComparing(false);
    toastSuccess("ส่งให้ผู้จัดการแล้ว");
  }

  const title = note ? `รับรถเข้า ${note.note_number}` : "รับรถเข้า";
  const received = note?.counts.received ?? 0;
  const comparison = note && comparing ? compare(note, answers) : null;
  const stage = note?.stage ?? "receiving";
  const editable = canEdit && stage === "receiving";

  const send = (count: number) => (
    <Button onClick={submit} disabled={busy || count === 0} variant="primary" size="lg">
      {comparison && comparison.missing > 0 ? `ขาด ${comparison.missing} คัน ส่งเฉพาะ ${count} คัน` : `ส่งให้ผู้จัดการ ${count} คัน`}
    </Button>
  );
  const footer =
    note && editable ? (
      <div className="flex flex-wrap items-center justify-between gap-2">
        {comparison ? (
          <Button onClick={() => setComparing(false)} size="lg">
            ← กลับ
          </Button>
        ) : step === 1 ? (
          <Button onClick={() => setStep(0)} size="lg">
            ← ใบส่งของ
          </Button>
        ) : (
          <Button onClick={cancel} disabled={busy} variant="dangerLink" size="md">
            ยกเลิกใบรับ
          </Button>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {step === 0 && !comparison && note.bikes.length > 0 && (
            <Button onClick={() => setStep(1)} size="lg">
              สแกน / ถ่ายรูปรถ
            </Button>
          )}
          {send(comparison?.received ?? received)}
        </div>
      </div>
    ) : undefined;

  return (
    <FormModal open onClose={onClose} title={title} maxWidth="max-w-5xl" fullOnPhone footer={footer}>
      {loadError ? (
        <Notice tone="error">{loadError}</Notice>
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
            skipped={note?.counts.compared === 0}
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
            <Notice tone="warning" className="mb-4">
              ผู้จัดการส่งกลับ: {note.return_reason}
            </Notice>
          )}
          {!note ? (
            <OpenNote
              onOpened={(opened) => {
                showNote(opened);
                onChanged();
              }}
            />
          ) : stage !== "receiving" ? (
            <Approval
              key={note.id}
              note={note}
              canApprove={canApprove}
              canEdit={canEdit}
              busy={busy}
              change={change}
              photos={photos}
              onCancel={canEdit && stage === "submitted" ? cancel : undefined}
            />
          ) : comparison ? (
            <Compare note={note} comparison={comparison} busy={busy} change={change} onAnswer={setAnswers} />
          ) : step === 0 ? (
            <Paper note={note} editable={editable} busy={busy} change={change} onRead={showNote} onChanged={onChanged} />
          ) : (
            <Scanning
              note={note}
              editable={editable}
              change={change}
              photos={photos}
              showNote={showNote}
              onChanged={onChanged}
            />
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

/** The suppliers of earlier notes, newest first; `latest` is the one motorcycles came from last */
function useSuppliers() {
  const [suppliers, setSuppliers] = useState<{ names: string[]; latest: string | null }>({ names: [], latest: null });
  useEffect(() => {
    apiFetch<{ data: SupplierDefaultsApi[] }>("/delivery-notes/suppliers")
      .then(({ data }) =>
        setSuppliers({
          names: [...new Set(data.map((s) => s.supplier_name))],
          latest: (data.find((s) => s.document_type === "motorcycle") ?? data[0])?.supplier_name ?? null,
        })
      )
      .catch(() => undefined); // only a convenience
  }, []);
  return suppliers;
}

function SupplierNames({ names }: { names: string[] }) {
  return (
    <datalist id="bike-suppliers">
      {names.map((name) => (
        <option key={name} value={name} />
      ))}
    </datalist>
  );
}

function OpenNote({ onOpened }: { onOpened: (note: BikeNoteApi) => void }) {
  /** null until staff type one: the last supplier is a guess, which the paper may correct */
  const [typed, setTyped] = useState<string | null>(null);
  const [date, setDate] = useState(todayLocalISO());
  const [working, setWorking] = useState(false);
  const { names, latest } = useSuppliers();
  const supplier = typed ?? latest ?? "";

  async function openNote(photo: File) {
    if (!supplier.trim()) {
      alertError("กรุณากรอกผู้จำหน่าย");
      return;
    }
    setWorking(true);
    let opened: BikeNoteApi | null = null;
    try {
      opened = (
        await apiFetch<{ data: BikeNoteApi }>("/bike-receivings", {
          method: "POST",
          body: JSON.stringify({ supplier_name: supplier.trim(), received_date: date }),
        })
      ).data;
      const result = await uploadFile<{ note: BikeNoteApi; read: DocumentReadApi }>(`/bike-receivings/${opened.id}/files`, photo);
      opened = result.note;
      tellReading(result.read);
      const printed = result.read.supplier_name;
      if (typed === null && printed && printed !== opened.supplier_name) {
        opened = (
          await apiFetch<{ data: BikeNoteApi }>(`/bike-receivings/${opened.id}`, {
            method: "PATCH",
            body: JSON.stringify({ supplier_name: printed }),
          })
        ).data;
      }
    } catch (err) {
      alertError(messageOf(err, "เปิดใบรับรถไม่สำเร็จ"));
    }
    setWorking(false);
    // A photo that failed to upload can be added again on the note that is open now
    if (opened) onOpened(opened);
  }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="ผู้จำหน่าย">
          <Input
            type="text"
            value={supplier}
            list="bike-suppliers"
            onChange={(e) => setTyped(e.target.value)}
          />
          <SupplierNames names={names} />
        </Field>
        <Field label="วันที่รับรถ">
          <DateInput required value={date} onChange={setDate} />
        </Field>
      </div>
      <PhotoButton
        label="ถ่ายรูปใบส่งของที่มากับรถ"
        hint="ระบบเก็บรุ่น สี เลขตัวถัง และเลขเครื่องจากใบให้ ไม่ต้องสแกนรถทีละคัน"
        reading={working}
        onFile={openNote}
      />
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
  field: "chassis_number" | "engine_number" | "model" | "model_code" | "color";
  label: string;
  disabled: boolean;
  save: (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
  className?: string;
}) {
  // The paper has one product code: the SKU and the colour code together
  const isCode = field === "model_code";
  const stored = (isCode ? productCode(bike) : bike[field]) ?? "";
  const unsure = bike.doubtful.includes(field) || (isCode && bike.doubtful.includes("model_version"));
  const [value, setValue] = useState(stored);
  useEffect(() => setValue(stored), [stored]);
  return (
    <Input
      type="text"
      aria-label={`${label} คัน ${bike.chassis_number.slice(-6)}`}
      placeholder={label}
      value={value}
      disabled={disabled}
      onChange={(e) => setValue(e.target.value)}
      onBlur={async () => {
        if (value.trim() === stored) return;
        if (!(await save(bike, isCode ? splitCode(value) : { [field]: value.trim() || null }))) setValue(stored);
      }}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      marked={unsure}
      className={className}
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
  const [supplier, setSupplier] = useState(note.supplier_name);
  /** The supplier on the page photographed last */
  const [printed, setPrinted] = useState<string | null>(null);
  const [newFrame, setNewFrame] = useState("");
  const { names } = useSuppliers();
  useEffect(() => setSupplier(note.supplier_name), [note.supplier_name]);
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
      setPrinted(result.read.supplier_name);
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
    if (await addBike(chassis)) setNewFrame("");
  }

  const setMissing = (bike: BikeApi, missing: boolean) => change("PUT", `/${note.id}/bikes/${bike.id}/missing`, { missing });

  const [showAll, setShowAll] = useState(false);
  const listed = note.bikes.filter((b) => b.on_document);
  const asked = listed.filter((b) => !b.missing && doubtsOf(b).length > 0);
  const questions = asked.reduce((sum, b) => sum + doubtsOf(b).length, 0) + note.unread.length;
  const away = note.elsewhere.filter((b) => b.where).length;
  const wanted = Math.trunc(toNum(expected));
  const addBike = (chassis: string) =>
    change("POST", `/${note.id}/bikes`, { chassis_number: chassis }, "เพิ่มรถไม่สำเร็จ");

  const paper = (
    <section className="space-y-4">
      {listed.length > 0 && <h3 className="text-sm font-semibold text-gray-900">ใบส่งของ</h3>}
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
        <Field
          label="เลขที่ใบส่งของ"
          hint={docNumberRead ? <span className="text-amber-700">อ่านจากรูป เทียบกับกระดาษอีกครั้ง</span> : undefined}
        >
          <Input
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
            marked={docNumberRead}
          />
        </Field>
        <Field label="จำนวนคันบนใบส่งของ" hint={note.expected_count ? undefined : "ใส่เพื่อเช็คว่าครบ"}>
          <Input
            type="number"
            inputMode="numeric"
            min={1}
            value={expected}
            disabled={!editable}
            onChange={(e) => setExpected(e.target.value)}
            onBlur={() => {
              if (wanted !== (note.expected_count ?? 0)) void saveHeader({ expected_count: wanted > 0 ? wanted : null });
            }}
          />
        </Field>
        <div className="col-span-2">
          <Field label="ผู้จำหน่าย" hint={`รับวันที่ ${formatDate(note.received_date)} โดย ${note.received_by?.name ?? "—"}`}>
            <Input
              type="text"
              value={supplier}
              list="bike-suppliers"
              disabled={!editable}
              onChange={(e) => setSupplier(e.target.value)}
              onBlur={async () => {
                const name = supplier.trim();
                if (name === note.supplier_name) return;
                if (!name || !(await saveHeader({ supplier_name: name }))) setSupplier(note.supplier_name);
              }}
            />
            <SupplierNames names={names} />
          </Field>
          {editable && printed && printed !== note.supplier_name && (
            <Button variant="link" size="sm" onClick={() => saveHeader({ supplier_name: printed })} className="mt-1 text-left">
              บนใบเป็น {printed} แตะเพื่อใช้ชื่อนี้
            </Button>
          )}
        </div>
      </div>
    </section>
  );

  return (
    <div className="space-y-5">
      {listed.length === 0 && paper}
      {listed.length > 0 && <PaperCount listed={listed.length + away} expected={note.expected_count} free={note.elsewhere.length - away} questions={questions} fromPhoto={note.files.length > 0} />}
      <Elsewhere note={note} add={editable && !busy ? addBike : undefined} />

      {editable && questions > 0 && (
        <section className="space-y-3">
          <div>
            <h3 className="text-base font-semibold text-gray-900">ช่วยดู {questions} ช่อง</h3>
            <p className="text-sm text-gray-600">
              เทียบกับภาพจากใบ ข้ามได้ ผู้จัดการจะเห็นช่องที่ยังไม่ได้ดู
              {asked.some((b) => b.doubtful.includes("chassis_number") && b.doubtful.includes("model_version")) &&
                " รุ่นที่ร้านเพิ่งรับครั้งแรก ดูคันเดียว ระบบใช้กับคันอื่นในรุ่นให้"}
            </p>
          </div>
          {note.unread.length > 0 && (
            <div className="grid gap-3 md:grid-cols-2">
              {note.unread.map((line) => (
                <UnreadLine key={`${line.file} ${line.place.chassis_number?.top}`} noteId={note.id} printed={line} busy={busy} add={addBike} />
              ))}
            </div>
          )}
          <PaperDoubts note={note} bikes={asked} busy={busy} save={saveBike} />
        </section>
      )}

      <section>
        {listed.length > 0 && (
          <>
            <h3 className="mb-2 text-base font-semibold text-gray-900">รถในใบนี้</h3>
            <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
              {groupBySku(listed, (b) => ({ sku: b.model_version, chassis: b.chassis_number })).map((group) => (
                <li key={group.key} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-900">
                      {group.rows[0]!.brand} {group.rows.find((b) => b.model)?.model ?? "ยังไม่ทราบรุ่น"}
                      {group.sku && <span className="ml-2 font-mono text-xs font-normal text-gray-500">{group.sku}</span>}
                    </p>
                    <p className="text-gray-600">{countColors(group.rows.map((b) => b.color))}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-semibold tabular-nums text-gray-900">{group.rows.length} คัน</p>
                    {group.rows.some((b) => b.missing) && (
                      <p className="text-xs font-medium text-red-700">ไม่ได้มา {group.rows.filter((b) => b.missing).length}</p>
                    )}
                  </div>
                </li>
              ))}
            </ul>
            <Button variant="link" size="md" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} className="mt-2">
              {showAll ? "ซ่อนรายการทุกคัน" : editable ? "ดูทุกคัน แก้ หรือบอกคันที่ไม่ได้มา" : "ดูทุกคัน"}
            </Button>
          </>
        )}
        {(showAll || listed.length === 0) &&
          (note.bikes.length === 0 ? (
            <p className="rounded-xl border border-gray-200 px-4 py-8 text-center text-sm text-gray-500">
              ยังไม่มีรายการ ถ่ายรูปใบส่งของให้ระบบอ่าน หรือพิมพ์เลขตัวถังตามใบด้านล่าง
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200">
              {note.bikes.map((bike, i) => (
                <PaperRow
                  key={bike.id}
                  bike={bike}
                  number={i + 1}
                  editable={editable}
                  save={saveBike}
                  onRemove={() => change("DELETE", `/${note.id}/bikes/${bike.id}`, undefined, "ลบไม่สำเร็จ")}
                  onMissing={(missing) => setMissing(bike, missing)}
                />
              ))}
            </ul>
          ))}
        {editable && (showAll || listed.length === 0 || (expectedHere(note) ?? 0) > listed.length) && (
          <form onSubmit={addByHand} className="mt-3 flex gap-2">
            <Input
              type="text"
              aria-label="เลขตัวถังที่จะเพิ่ม"
              placeholder="พิมพ์เลขตัวถังของคันที่ขาด"
              value={newFrame}
              onChange={(e) => setNewFrame(e.target.value)}
              className={`${CODE} sm:max-w-xs`}
            />
            <Button type="submit" disabled={busy || !newFrame.trim()} size="lg" className="shrink-0">
              เพิ่มรถ
            </Button>
          </form>
        )}
        {newFrame.trim() && <FrameLength number={newFrame} />}
      </section>
      {listed.length > 0 && <div className="border-t border-gray-100 pt-4">{paper}</div>}
    </div>
  );
}

/** Whether the list has as many bikes as the paper says. `free`: bikes that were left out and can be added now */
function PaperCount({ listed, expected, free, questions, fromPhoto }: { listed: number; expected: number | null; free: number; questions: number; fromPhoto: boolean }) {
  const full = expected === listed;
  const read = fromPhoto ? "อ่านได้" : "ในรายการมี";
  const [title, hint] = full
    ? [
        `✓ ${read}ครบ ${listed} คัน ตรงกับจำนวนบนใบ`,
        !fromPhoto ? "" : questions > 0 ? "ช่องอื่นอ่านชัดแล้ว ไม่ต้องตรวจ" : "อ่านชัดทุกช่อง ส่งให้ผู้จัดการได้เลย",
      ]
    : expected === null
      ? [`${read} ${listed} คัน`, "ดูว่าครบตามใบไหม หรือใส่จำนวนคันบนใบไว้ด้านล่าง ระบบเช็คให้"]
      : expected > listed
        ? [
            `${read} ${listed} จาก ${expected} คัน ขาดอีก ${expected - listed} คัน`,
            free >= expected - listed ? "ถ้ารถมาแล้ว กด เพิ่มเข้าใบนี้ ที่คันด้านล่าง" : "พิมพ์เลขตัวถังของคันที่ขาดด้านล่าง หรือถ่ายใบใหม่ให้ชัด",
          ]
        : [`ในรายการมี ${listed} คัน แต่บนใบมี ${expected} คัน`, "ดูว่ามีคันที่เกินมาไหม หรือแก้จำนวนคันบนใบด้านล่าง"];
  return (
    <Notice role="status" tone={expected === null ? "plain" : full ? "success" : "warning"}>
      <p className="font-semibold">{title}</p>
      {hint && <p className="mt-0.5 text-sm opacity-90">{hint}</p>}
    </Notice>
  );
}

/** Bikes on the paper that are not on the list, since they are in stock or on another note: where, and how to get there */
function Elsewhere({ note, add }: { note: BikeNoteApi; add?: (chassis: string) => Promise<unknown> }) {
  const { elsewhere } = note;
  if (elsewhere.length === 0) return null;
  const all = !note.bikes.some((b) => b.on_document);
  return (
    <Notice tone="warning">
      <p className="font-semibold">
        {all ? "ทั้ง" : "อีก"} {elsewhere.length} คันบนใบส่งของ
        {elsewhere.every((b) => b.where) ? "อยู่ในระบบแล้ว จึงไม่ได้เพิ่มในใบรับนี้" : "ยังไม่ได้อยู่ในใบรับนี้"}
      </p>
      {elsewhere.some((b) => b.note) && <p className="mt-0.5">ถ้าเป็นใบส่งของใบเดียวกัน ใช้ใบรับใบเดียว แล้วยกเลิกอีกใบ</p>}
      <ul className="mt-2 space-y-2">
        {elsewhere.map((bike) => (
          <li key={bike.chassis_number} className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-gray-900">
            <BikeFacts bike={bike} />
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-gray-600">
              <span>{bike.where ?? "ตอนนี้ไม่ได้อยู่ในใบรับอื่นแล้ว"}</span>
              {bike.note && (
                <Link href={`/receiving?open=${bike.note.id}`} className="font-medium text-primary-600 hover:underline">
                  เปิดใบรับ {bike.note.note_number}
                </Link>
              )}
              {!bike.where && add && (
                <Button size="sm" onClick={() => add(bike.chassis_number)}>
                  เพิ่มเข้าใบนี้
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Notice>
  );
}

/** A bike on the paper. On a phone one line, which opens for correcting; on a wide screen all fields. */
function PaperRow({
  bike,
  number,
  editable,
  save,
  onRemove,
  onMissing,
}: {
  bike: BikeApi;
  number: number;
  editable: boolean;
  save: (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
  onRemove: () => void;
  /** It was not on the truck, or it was after all */
  onMissing: (missing: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const cell = { bike, disabled: !editable, save };
  return (
    <li className={`px-3 py-2.5 ${bike.missing ? "bg-red-50" : ""}`}>
      {bike.missing && <p className="mb-1 text-xs font-medium text-red-700">ไม่ได้มากับรถส่งของ จะไม่เข้าสต็อก</p>}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 text-left lg:hidden"
      >
        <span className="w-5 shrink-0 text-xs text-gray-400">{number}</span>
        <span className="min-w-0 flex-1">
          <BikeFacts bike={bike} />
        </span>
        {bike.received_at ? (
          <span className="shrink-0 text-xs text-green-700">✓ สแกนแล้ว</span>
        ) : (
          <span className={`shrink-0 text-xs ${doubtsOf(bike).length > 0 && !open ? "font-medium text-amber-700" : "text-gray-500"}`}>
            {open ? "ปิด" : doubtsOf(bike).length > 0 ? "ดูและแก้" : "แก้"}
          </span>
        )}
      </button>
      <div className={`${open ? "mt-3 grid" : "hidden"} grid-cols-2 items-center gap-2 lg:mt-0 lg:grid lg:grid-cols-12`}>
        <div className="flex items-center gap-2 lg:col-span-2">
          <span className="hidden w-6 shrink-0 text-xs text-gray-400 lg:block">{number}</span>
          <Cell {...cell} field="model_code" label="รหัสสินค้า" className="font-mono uppercase" />
        </div>
        {/* An item card says this one */}
        <div className="lg:col-span-2">
          <Cell {...cell} field="model" label="รุ่น" disabled={cell.disabled || !!bike.card} />
        </div>
        <div className="col-span-2 lg:col-span-1">
          <Cell {...cell} field="color" label="สี" />
        </div>
        <div className="col-span-2 lg:col-span-4">
          {bike.received_at && !frameUnsure(bike) ? (
            <span className="hidden lg:block">
              <Frame number={bike.chassis_number} /> <span className="text-xs text-green-700">✓ สแกนแล้ว</span>
            </span>
          ) : (
            <Cell {...cell} field="chassis_number" label="เลขตัวถัง" className="font-mono uppercase" />
          )}
        </div>
        <div className="col-span-2">
          <Cell {...cell} field="engine_number" label="เลขเครื่อง" className="font-mono uppercase" />
        </div>
        {editable && !bike.received_at && (
          <div className="col-span-2 flex justify-end gap-5 lg:col-span-1 lg:flex-col lg:items-end lg:gap-1">
            {bike.on_document && (
              <Button variant="link" size="sm" onClick={() => onMissing(!bike.missing)} aria-label={`${bike.missing ? "มาแล้ว" : "ไม่ได้มา"} คัน ${bike.chassis_number}`}>
                {bike.missing ? "มาแล้ว" : "ไม่ได้มา"}
              </Button>
            )}
            <Button variant="dangerLink" size="sm" onClick={onRemove} aria-label={`ลบคัน ${bike.chassis_number}`}>
              ลบ
            </Button>
          </div>
        )}
      </div>
    </li>
  );
}

// ─── Step 2, which can be left out: scan the bikes or take pictures of them ───

const FEEDBACK_TONES = { ok: "success", warn: "warning", error: "error" } as const;

/** The label's other barcode passes the camera right after the first one */
const SAME_LABEL_MS = 4000;

function Scanning({
  note,
  editable,
  change,
  photos,
  showNote,
  onChanged,
}: {
  note: BikeNoteApi;
  editable: boolean;
  change: Change;
  photos: PhotoQueue;
  showNote: (note: BikeNoteApi) => void;
  onChanged: () => void;
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [typed, setTyped] = useState("");
  const [filter, setFilter] = useState<"open" | "done">("open");
  const [opened, setOpened] = useState<string | null>(null);
  const [asking, setAsking] = useState<{
    code: string;
    method: "camera" | "scanner";
    /** Of the label it is about, for the bike that it turns out to be */
    picture?: Promise<Blob | null>;
    question: ScanQuestion;
  } | null>(null);
  /** The label scanned last, and the bike it is on */
  const last = useRef<{ code: string; bike: BikeApi | null; at: number } | null>(null);
  const field = useRef<HTMLInputElement>(null);

  // A hand scanner types into this field. On a phone, focus would open the keyboard.
  useEffect(() => {
    if (window.matchMedia?.("(pointer: fine)").matches) field.current?.focus();
  }, []);

  /** `answer`: what staff said when the label alone didn't settle which bike it is */
  async function send(
    code: string,
    method: "camera" | "scanner",
    answer?: { bike_id: string } | { chassis_number: string },
    picture?: TakePicture
  ) {
    const recent = last.current;
    if (method === "camera" && !answer && recent) {
      if (asking?.code === code) return; // the question about it is on the screen
      const same = recent.code === code || (recent.bike && codeFits(code, recent.bike));
      if (same && Date.now() - recent.at < SAME_LABEL_MS) {
        recent.at = Date.now(); // still in view
        return;
      }
    }
    try {
      const { data } = await apiFetch<{ data: { scan: ScanOutcome; note: BikeNoteApi } }>(
        `/bike-receivings/${note.id}/scan`,
        { method: "POST", body: JSON.stringify({ code, method, ...answer }) }
      );
      showNote(data.note);
      onChanged();
      show(data.scan, data.note, code, method, picture);
    } catch (err) {
      signal("error");
      setFeedback({ tone: "error", title: messageOf(err, "บันทึกการสแกนไม่สำเร็จ ลองใหม่") });
      // Don't repeat the same complaint while the label is still in view
      last.current = { code, bike: null, at: Date.now() };
    }
  }

  /** The same scan again, with what staff said about it */
  function answer(said: { bike_id: string } | { chassis_number: string }) {
    if (!asking) return;
    const { code, method, picture } = asking;
    void send(code, method, said, picture && (() => picture));
  }

  /** A barcode that says nothing about any bike, held in front of the camera or typed */
  function tellOther(text: string) {
    signal("warn");
    setAsking(null);
    setFeedback({
      tone: "warn",
      title: "บาร์โค้ดนี้ไม่ตรงกับรถคันไหนในใบ",
      aside: `อ่านได้ ${text.slice(0, 40)} ลองบาร์โค้ดอื่นบนป้าย หรือแตะคันในรายการเพื่อรับด้วยมือ`,
    });
  }

  function show(scan: ScanOutcome, after: BikeNoteApi, code: string, method: "camera" | "scanner", picture?: TakePicture) {
    if (scan.result === "choose") {
      signal("warn");
      last.current = { code, bike: null, at: Date.now() };
      setFeedback(null);
      setAsking({ code, method, question: scan, picture: picture?.() });
      return;
    }
    setAsking(null);
    const bike = after.bikes.find((b) => b.id === scan.bike_id);
    last.current = { code, bike: bike ?? null, at: Date.now() };
    // One is enough: its other barcode is on the same label
    if (picture && bike && !photos.has(bike)) photos.add(bike.id, picture());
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
    if (parseBikeCode(text) || note.bikes.some((b) => codeFits(text, b))) {
      await send(text, "scanner");
      return;
    }
    const matches = note.bikes.filter((b) => b.chassis_number.endsWith(text) || b.engine_number?.endsWith(text));
    if (text.length > 9 && matches.length === 0) {
      tellOther(text);
    } else if (text.length < 3 || matches.length === 0) {
      signal("error");
      setFeedback({ tone: "error", title: `ไม่พบรถที่เลขตัวถังหรือเลขเครื่องลงท้ายด้วย ${text} พิมพ์เลขตัวถังให้ครบ 17 หลัก` });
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
      title: "ดูเลขบนตัวรถแล้ว ตรงกันไหม?",
      text: `${describe(bike)} เลขตัวถัง ${bike.chassis_number}${bike.engine_number ? ` เลขเครื่อง ${bike.engine_number}` : ""}`,
      confirmText: "ตรงกัน",
      cancelText: "กลับ",
    });
    if (!ok) return;
    const after = await change("PUT", `/${note.id}/bikes/${bike.id}/received`, { received: true });
    const now = after?.bikes.find((b) => b.id === bike.id);
    if (now) {
      setAsking(null);
      setFeedback({ tone: "ok", title: "รับแล้ว", bike: now });
    }
  }

  const saveBike = (bike: BikeApi, changes: Record<string, unknown>) =>
    change("PATCH", `/${note.id}/bikes`, { bikes: [{ id: bike.id, ...changes }] });

  const onDelete = (bike: BikeApi) =>
    editable ? (id: string) => change("DELETE", `/${note.id}/bikes/${bike.id}/photos/${id}`, undefined, "ลบรูปไม่สำเร็จ") : undefined;

  async function undo(bike: BikeApi) {
    if (bike.label_photos.length > 0) {
      const ok = await confirm({
        title: "ยกเลิกการสแกนคันนี้?",
        text: "รูปของคันนี้จะถูกลบด้วย",
        confirmText: "ยกเลิกการสแกน",
        cancelText: "กลับ",
        icon: "warning",
      });
      if (!ok) return;
    }
    photos.drop(bike.id);
    await change("PUT", `/${note.id}/bikes/${bike.id}/received`, { received: false });
  }

  const listed = note.bikes.some((b) => b.on_document);
  const done = note.bikes.filter((b) => b.received_at);
  // A row that is probably a scanned bike, read wrongly, is nothing to look for any more
  const found = new Set(note.bikes.map((b) => b.looks_like));
  const waiting = note.bikes.filter((b) => !b.received_at && !found.has(b.id));
  const setMissing = (bike: BikeApi, missing: boolean) => change("PUT", `/${note.id}/bikes/${bike.id}/missing`, { missing });
  const target = note.counts.on_paper;
  const percent = target > 0 ? Math.min(100, Math.round((done.length / target) * 100)) : 0;
  const odd = oddBikes(note).length;
  // As it is now: its frame number may have been confirmed since
  const shown = feedback?.bike && (note.bikes.find((b) => b.id === feedback.bike!.id) ?? feedback.bike);
  // Newest scan on top
  const rows =
    filter === "open" ? waiting : [...done].sort((a, b) => (b.received_at! > a.received_at! ? 1 : -1));

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <div className="space-y-3">
        <div>
          <p className="mb-3 text-sm text-gray-600">
            ไม่บังคับ ทำเฉพาะคันที่ทำได้ สแกนไม่ผ่านให้ถ่ายรูปรถแทน หรือข้ามไปส่งได้เลย คันที่เหลือรับตามใบส่งของ
          </p>
          <div className="flex items-end justify-between">
            <p className="text-sm font-medium text-gray-600">เทียบกับตัวรถแล้ว</p>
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
            <BikeScanner bikes={note.bikes} onCode={(text, picture) => send(text, "camera", undefined, picture)} onOther={tellOther} />
            <form onSubmit={submitTyped} className="flex gap-2">
              <Input
                ref={field}
                type="text"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                aria-label="ยิงบาร์โค้ดหรือพิมพ์เลขท้าย"
                placeholder="ยิงบาร์โค้ด หรือพิมพ์เลขท้ายตัวถัง/เครื่อง"
                autoComplete="off"
                autoCapitalize="characters"
              />
              <Button type="submit" disabled={!typed.trim()} size="lg">
                ตกลง
              </Button>
            </form>
          </>
        )}

        {feedback && (
          <Notice tone={FEEDBACK_TONES[feedback.tone]} role="status">
            <p className="text-base font-semibold">
              {feedback.tone === "ok" && "✓ "}
              {feedback.title}
            </p>
            {shown && (
              <div className="flex items-start justify-between gap-3">
                <BikeFacts bike={shown} />
                {shown.received_at && <BikePhotos note={note} bike={shown} photos={photos} canAdd={editable} onDelete={onDelete(shown)} />}
              </div>
            )}
            {feedback.aside && <p className="mt-1 break-words text-xs text-gray-600">{feedback.aside}</p>}
            {/* What was read clearly is asked once, before the note is sent */}
            {editable && shown?.received_at && shown.doubtful.includes("chassis_number") && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-green-200 pt-2">
                <p className="text-xs text-gray-700">เลขตัวถังนี้มาจากรูปใบส่งของ ตรงกับบนป้ายไหม</p>
                <Button variant="successPlain" onClick={() => saveBike(shown, { chassis_number: shown.chassis_number })}>
                  ตรงกัน
                </Button>
              </div>
            )}
          </Notice>
        )}
        {photos.unsent.some((p) => p.failed) && (
          <Notice tone="warning" role="alert" className="flex items-center justify-between gap-3">
            <span>รูปรถ {photos.unsent.filter((p) => p.failed).length} รูปยังส่งไม่ได้ ทำต่อได้เลย</span>
            <Button onClick={photos.retry} className="shrink-0">
              ส่งอีกครั้ง
            </Button>
          </Notice>
        )}
        {asking && (
          <WhichBike
            key={asking.code}
            question={asking.question}
            note={note}
            onBike={(bike) => answer({ bike_id: bike.id })}
            onNew={(chassis) => answer({ chassis_number: chassis })}
            onClose={() => setAsking(null)}
          />
        )}
      </div>

      <div>
        <div className="mb-2">
          <Segments
            label="รถที่แสดง"
            options={[
              { value: "open", label: listed ? `ยังไม่ได้เทียบ ${waiting.length}` : "ยังไม่ได้เทียบ" },
              { value: "done", label: `เทียบแล้ว ${done.length}` },
            ]}
            value={filter}
            onChange={setFilter}
          />
        </div>
        {rows.length === 0 ? (
          <p className="rounded-xl border border-gray-200 px-4 py-8 text-center text-sm text-gray-500">
            {filter === "done" ? "ยังไม่ได้เทียบรถสักคัน ข้ามได้" : listed ? "เทียบครบทุกคันในใบส่งของแล้ว" : "ไม่มีรายการจากใบส่งของ คันที่สแกนจะเพิ่มให้เอง"}
          </p>
        ) : (
          <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
            {rows.map((bike) => (
              <ScanRow
                key={bike.id}
                noteId={note.id}
                bike={bike}
                differs={listed && !bike.on_document}
                open={opened === bike.id}
                editable={editable}
                onToggle={() => setOpened(opened === bike.id ? null : bike.id)}
                onReceive={() => receiveByHand(bike)}
                onUndo={() => undo(bike)}
                onMissing={(missing) => setMissing(bike, missing)}
                photos={
                  <BikePhotos
                    note={note}
                    bike={bike}
                    photos={photos}
                    canAdd={editable && !bike.missing && (opened === bike.id || !photos.has(bike))}
                    onDelete={onDelete(bike)}
                  />
                }
                onSave={(changes) => saveBike(bike, changes)}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** The question after a label that fits no bike on the list, or several */
function WhichBike({
  question,
  note,
  onBike,
  onNew,
  onClose,
}: {
  question: ScanQuestion;
  note: BikeNoteApi;
  onBike: (bike: BikeApi) => void;
  onNew: (chassis: string) => void;
  onClose: () => void;
}) {
  const { field, number, exact } = question;
  const [chassis, setChassis] = useState(question.chassis_number ?? "");
  const [others, setOthers] = useState(false);
  const engine = field === "engine_number";
  const likely = note.bikes.filter((b) => question.likely.includes(b.id));
  const rest = note.bikes.filter((b) => !b.received_at && !question.likely.includes(b.id));
  // A whole frame number needs no typing
  const whole = question.chassis_number !== null && question.chassis_number === number;

  const choice = (bike: BikeApi) => {
    const read = engine ? bike.engine_number : bike.chassis_number;
    // The label has the model and the last six digits
    const label = engine || whole ? number : bike.chassis_number.slice(0, 3) + number.slice(0, 5) + bike.chassis_number.slice(8, 11) + number.slice(-6);
    // The digits by which the paper differs from the label stand out
    const differing =
      read && !exact ? (
        <span className="whitespace-nowrap text-xs text-gray-500">
          {engine ? "เครื่อง" : "ตัวถัง"}{" "}
          <span className="text-sm text-gray-900">
            <ReadNumber number={read} scanned={label} />
          </span>
        </span>
      ) : undefined;
    return (
      <li key={bike.id}>
        <button
          type="button"
          onClick={() => onBike(bike)}
          className="flex w-full items-center justify-between gap-3 rounded-lg border border-gray-300 bg-white px-3 py-2 text-left hover:border-primary-500"
        >
          <span className="min-w-0">
            <BikeFacts bike={bike} frame={engine ? undefined : differing} engine={engine ? differing : undefined} />
          </span>
          <span className="shrink-0 text-sm font-medium text-primary-600">คันนี้</span>
        </button>
      </li>
    );
  };

  return (
    <Notice tone="warning" role="alert" className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-base font-semibold text-amber-900">
            {exact ? "บาร์โค้ดนี้ตรงกับรถมากกว่าหนึ่งคัน" : likely.length > 0 ? "ไม่ตรงกับคันไหนพอดี ใช่คันนี้ไหม" : "ไม่พบคันนี้ในใบส่งของ"}
          </p>
          <p className="text-sm text-gray-700">
            ป้ายรถ: {engine ? "เลขเครื่อง" : "เลขตัวถัง"} <span className="font-mono font-semibold">{number}</span>
          </p>
        </div>
        <IconButton label="ปิดคำถาม" onClick={onClose} className="-mr-1">
          ✕
        </IconButton>
      </div>
      {likely.length > 0 && <ul className="space-y-2">{likely.map(choice)}</ul>}
      {rest.length > 0 &&
        (others ? (
          <ul className="max-h-60 space-y-2 overflow-y-auto">{rest.map(choice)}</ul>
        ) : (
          <Button onClick={() => setOthers(true)} variant="link" size="md">
            เลือกจากคันอื่นในใบ {rest.length} คัน
          </Button>
        ))}
      {whole ? (
        <Button onClick={() => onNew(number)} size="lg" className="w-full">
          เป็นอีกคัน รับเพิ่ม
        </Button>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (chassis.trim()) onNew(chassis.trim());
          }}
        >
          <Field label={`ไม่มีในใบ ${question.chassis_number ? "ดูว่าเลขตัวถังตรงกับบนป้าย" : "พิมพ์เลขตัวถังจากป้าย"} แล้วเพิ่มรถ`}>
            <span className="flex gap-2">
              <Input
                type="text"
                value={chassis}
                placeholder="เลขตัวถัง 17 หลัก"
                autoCapitalize="characters"
                autoComplete="off"
                onChange={(e) => setChassis(e.target.value)}
                className={CODE}
              />
              <Button type="submit" disabled={!chassis.trim()} size="lg" className="shrink-0">
                เพิ่มรถ
              </Button>
            </span>
          </Field>
        </form>
      )}
    </Notice>
  );
}

/** A frame number read from the photo, to be compared with the paper beside it or with the bike */
function FrameCheck({
  noteId,
  bike,
  save,
}: {
  noteId: string;
  bike: BikeApi;
  save: (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
}) {
  return (
    <span className="block space-y-1.5">
      <PaperCell noteId={noteId} printed={bike.printed} cell="chassis_number" />
      <span className="flex max-w-md gap-2">
        <Cell bike={bike} field="chassis_number" label="เลขตัวถัง" disabled={false} save={save} className="font-mono uppercase" />
        <Button variant="successPlain" onClick={() => save(bike, { chassis_number: bike.chassis_number })} className="shrink-0">
          ตรงกัน
        </Button>
      </span>
    </span>
  );
}

/**
 * The same on a bike's card, which shows the number already: the piece of paper it was read from, to look at.
 * One that was not read clearly is asked about. Neither has to be answered.
 */
function FrameFromPaper({
  noteId,
  bike,
  busy,
  save,
  onMissing,
}: {
  noteId: string;
  bike: BikeApi;
  busy: boolean;
  save: (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
  /** Left out for a bike that someone has seen */
  onMissing?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const unclear = bike.doubtful.includes("chassis_number");
  async function saveAndClose(...args: Parameters<typeof save>) {
    const saved = await save(...args);
    if (saved) setEditing(false);
    return saved;
  }
  const frame = { chassis_number: bike.chassis_number };
  return (
    <div className="space-y-2">
      {unclear && <p className="text-sm text-amber-900">เลขตัวถังอ่านไม่ชัด ตรงกับบนใบไหม</p>}
      {editing ? (
        <FrameCheck noteId={noteId} bike={bike} save={saveAndClose} />
      ) : (
        <PaperCell noteId={noteId} printed={bike.printed} cell="chassis_number" />
      )}
      {!editing && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {unclear && (
            <Button variant="successPlain" disabled={busy} onClick={() => save(bike, frame)}>
              ตรงกัน
            </Button>
          )}
          <Button variant="link" size="md" disabled={busy} onClick={() => setEditing(true)}>
            แก้เลขตัวถัง
          </Button>
          {onMissing && (
            <Button variant="dangerLink" size="md" disabled={busy} onClick={onMissing}>
              คันนี้ไม่ได้มา
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function ScanRow({
  noteId,
  bike,
  differs,
  open,
  editable,
  photos,
  onToggle,
  onReceive,
  onUndo,
  onMissing,
  onSave,
}: {
  noteId: string;
  bike: BikeApi;
  /** Its number was not found on the paper */
  differs: boolean;
  open: boolean;
  editable: boolean;
  /** Of the bike or its label */
  photos: ReactNode;
  onToggle: () => void;
  onReceive: () => void;
  onUndo: () => void;
  onMissing: (missing: boolean) => void;
  onSave: (changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
}) {
  return (
    <li>
      <div className="flex items-center gap-2 py-1 pr-3">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-3 px-3 py-2.5 text-left hover:bg-gray-50"
        >
          <span
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
              bike.received_at ? "bg-green-500 text-white" : "border-2 border-gray-300"
            }`}
          >
            {bike.received_at ? "✓" : ""}
          </span>
          <span className="min-w-0 flex-1">
            <BikeFacts bike={bike} />
            {bike.condition_note && <span className="block text-xs text-red-600">ตำหนิ: {bike.condition_note}</span>}
            {/* Under the numbers: beside them they would cover them on a phone */}
            <span className="flex flex-wrap gap-1">
              {bike.missing && <Badge tone="red">ไม่ได้มา</Badge>}
              {differs && <Badge>ไม่ตรงกับรูป</Badge>}
              {bike.scan_method === "manual" && <Badge>เทียบด้วยตา</Badge>}
              {bike.received_at && bike.doubtful.includes("chassis_number") && <Badge tone="amber">เทียบเลขตัวถัง</Badge>}
            </span>
          </span>
        </button>
        {photos}
      </div>
      {open && editable && (
        <div className="space-y-2 bg-gray-50 px-3 py-3">
          {bike.received_at && frameUnsure(bike) && (
            <Field label="เลขตัวถังจากรูปใบส่งของ เทียบกับบนป้าย">
              <FrameCheck noteId={noteId} bike={bike} save={(_, changes) => onSave(changes)} />
            </Field>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label="สี">
              <Cell bike={bike} field="color" label="สี" disabled={false} save={(_, changes) => onSave(changes)} />
            </Field>
            <Field label="เลขเครื่อง (ถ้ามี)">
              <Cell
                bike={bike}
                field="engine_number"
                label="เติมจากใบกำกับทีหลังได้"
                disabled={false}
                save={(_, changes) => onSave(changes)}
                className={CODE}
              />
            </Field>
          </div>
          <ConditionNote bike={bike} onSave={onSave} />
          {bike.received_at ? (
            <Button onClick={onUndo} variant="dangerLink" size="md">
              ยกเลิกการสแกนคันนี้
            </Button>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button variant="successPlain" onClick={onReceive}>
                ดูเลขบนตัวรถแล้ว ตรงกัน
              </Button>
              <Button onClick={() => onMissing(!bike.missing)} variant={bike.missing ? "link" : "dangerLink"} size="md">
                {bike.missing ? "คันนี้มาแล้ว" : "คันนี้ไม่ได้มา"}
              </Button>
            </div>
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
    <Field label="ตำหนิหรือของไม่ครบ">
      <Input
        type="text"
        value={value}
        placeholder="เช่น รอยขีดที่ฝาข้างซ้าย"
        maxLength={500}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value.trim() !== stored && void onSave({ condition_note: value.trim() || null })}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && e.currentTarget.blur()}
      />
    </Field>
  );
}

// ─── Before submitting: scanned numbers that are not on the paper, all at once ───

/** What staff said about a scanned bike: the row of the paper it is, or one of these */
const UNREAD = "unread";
const NOT_ON_PAPER = "none";
type Answers = Record<string, string>;

interface Comparison {
  rows: Array<{ bike: BikeApi; answer: string; paper: BikeApi | null }>;
  /** Rows of the paper that no scanned bike is. They are received too, but for the missing ones */
  open: BikeApi[];
  received: number;
  missing: number;
  extra: number;
  /** For the API */
  on_paper: Array<{ id: string; paper_id: string | null }>;
  not_on_paper: string[];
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
  let unread = (expectedHere(note) ?? 0) - paper.length - [...chosen.values()].filter((a) => a === UNREAD).length;
  for (const { id } of odd) if (!chosen.has(id)) chosen.set(id, unread-- > 0 ? UNREAD : NOT_ON_PAPER);

  const rows = odd.map((bike) => {
    const answer = chosen.get(bike.id)!;
    return { bike, answer, paper: open.get(answer) ?? null };
  });
  for (const row of rows) if (row.paper) open.delete(row.paper.id);
  const onPaper = rows.filter((row) => row.answer !== NOT_ON_PAPER);
  const added = rows.filter((row) => row.answer === UNREAD).length;
  const left = [...open.values()];
  const found = paper.filter((b) => b.received_at).length + left.filter((b) => !b.missing).length + onPaper.length;
  const extra = rows.length - onPaper.length;
  return {
    rows,
    open: left,
    received: found + extra,
    missing: Math.max(paper.length + added, expectedHere(note) ?? 0) - found,
    extra,
    on_paper: onPaper.map((row) => ({ id: row.bike.id, paper_id: row.paper?.id ?? null })),
    not_on_paper: rows.filter((row) => row.answer === NOT_ON_PAPER).map((row) => row.bike.id),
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
  busy,
  change,
  onAnswer,
}: {
  note: BikeNoteApi;
  comparison: Comparison;
  busy: boolean;
  change: Change;
  onAnswer: (update: (all: Answers) => Answers) => void;
}) {
  const { rows, open, received, missing, extra } = comparison;
  const papers = [...rows.flatMap((row) => row.paper ?? []), ...open];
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
          <h3 className="text-base font-semibold text-gray-900">
            {rows.length > 0 ? `สแกนแล้วเลขไม่ตรงกับใบส่งของ ${rows.length} คัน` : "✓ ตรงกับใบส่งของแล้ว"}
          </h3>
          <p className="mt-1 text-sm text-gray-600">
            {rows.length > 0 && "ระบบใช้เลขที่สแกนจากป้ายรถ ดูว่าเป็นคันไหนในใบ ถ้าจับคู่ให้ถูกแล้วกดส่งได้เลย"}
          </p>
        </div>
        <Files note={note} />
      </div>

      {rows.length > 0 && <ul className="divide-y divide-gray-100 rounded-xl border border-gray-200">
        {rows.map(({ bike, answer: value, paper }) => (
          <li key={bike.id} className="grid gap-x-6 gap-y-2 px-4 py-3 sm:grid-cols-2 sm:items-center">
            {/* What only the paper says goes to the bike when it is sent */}
            <BikeFacts
              bike={
                paper
                  ? {
                      model_version: paper.model_version ?? bike.model_version,
                      model: paper.model ?? bike.model,
                      color: bike.color ?? paper.color,
                      chassis_number: bike.chassis_number,
                      engine_number: bike.engine_number ?? paper.engine_number,
                    }
                  : bike
              }
            />
            <div className="min-w-0">
              <Select
                aria-label={`คัน ${bike.chassis_number.slice(-6)} บนใบส่งของคือ`}
                value={value}
                onChange={(e) => answer(bike.id, e.target.value)}
                className={inputLook({ marked: value === NOT_ON_PAPER })}
              >
                {papers.map((p) => (
                  <option key={p.id} value={p.id}>
                    ในรูปอ่านได้ …{[p.chassis_number.slice(-6), p.color].filter(Boolean).join(" ")}
                  </option>
                ))}
                <option value={UNREAD}>มีในใบ แต่รูปอ่านไม่ได้</option>
                <option value={NOT_ON_PAPER}>ไม่มีในใบส่งของ</option>
              </Select>
              {paper && (
                <span className="mt-1 block text-xs text-gray-500">
                  ในรูป <ReadNumber number={paper.chassis_number} scanned={bike.chassis_number} />
                </span>
              )}
            </div>
          </li>
        ))}
      </ul>}
      {left.length > 1 && (
        <Button
         
          onClick={() => onAnswer((all) => ({ ...all, ...Object.fromEntries(left.map((row) => [row.bike.id, UNREAD])) }))}
          variant="link" size="md"
        >
          ทั้ง {left.length} คันที่เหลือมีในใบส่งของ
        </Button>
      )}

      {open.length > 0 && (
        <section>
          <h4 className="text-sm font-semibold text-gray-900">อยู่ในใบแต่ยังไม่ได้สแกน {open.length} คัน</h4>
          <p className="text-xs text-gray-600">รับตามใบส่งของ ถ้าคันไหนไม่ได้มา หรือเป็นคันเดียวกับด้านบน บอกก่อนส่ง</p>
          <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200">
            {open.map((b) => (
              <li key={b.id} className={`flex items-center justify-between gap-3 px-4 py-2.5 ${b.missing ? "bg-red-50" : ""}`}>
                <BikeFacts bike={b} />
                <Button
                  variant="link"
                  size="md"
                  disabled={busy}
                  onClick={() => change("PUT", `/${note.id}/bikes/${b.id}/missing`, { missing: !b.missing })}
                  className="shrink-0"
                >
                  {b.missing ? "มาแล้ว" : "ไม่ได้มา"}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="grid grid-cols-3 gap-3">
        <Stat dense label="รับ" value={`${received} คัน`} tone="green" />
        <Stat dense label="ขาดจากใบ" value={`${missing} คัน`} tone={missing > 0 ? "red" : "gray"} />
        <Stat dense label="เกินจากใบ" value={`${extra} คัน`} tone={extra > 0 ? "amber" : "gray"} />
      </div>
    </div>
  );
}

// ─── Step 3: the manager checks and approves ──────────────────────────────────

/** What the manager types about bikes whose SKU has no item card. All of it can wait. */
interface CardForm {
  /** SKU, for a bike without one */
  code: string;
  model: string;
}

/** The bikes by SKU, or by how their frame numbers start while that is unknown. */
function groupByCard(bikes: BikeApi[]) {
  const groups = new Map<string, { key: string; known: boolean; rows: BikeApi[] }>();
  for (const bike of bikes) {
    // Once in stock there is nothing left to match
    const known = !!bike.card || (!!bike.motorcycle_id && !!bike.model);
    const key = known
      ? `card:${bike.model_version ?? ""}:${bike.model}`
      : `code:${bike.model_version || bike.chassis_number.slice(0, 8)}`;
    const group = groups.get(key) ?? { key, known, rows: [] };
    group.rows.push(bike);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** What was not read clearly, but for the frame number, which is asked by itself */
const otherDoubts = (bike: BikeApi) => (bike.received_at ? doubtsOf(bike).filter((d) => d.cell !== "chassis_number") : []);

/** Why a bike is worth a look before it is approved, the most pressing first. None of it has to be settled. */
const REASONS: Array<Mark & { of: (bike: BikeApi, note: BikeNoteApi) => boolean }> = [
  { text: "เลขตัวถังอ่านไม่ชัด", tone: "look", of: (bike) => bike.doubtful.includes("chassis_number") },
  { text: "ไม่อยู่ในใบส่งของ", tone: "look", of: (bike, note) => oddBikes(note).includes(bike) },
  { text: "มีตำหนิ", tone: "bad", of: (bike) => !!bike.condition_note },
  { text: "มีช่องที่อ่านจากรูปไม่ชัด", tone: "look", of: (bike) => otherDoubts(bike).length > 0 },
  { text: "ไม่ระบุสี", tone: "look", of: (bike) => !bike.color },
];

function BikeSection({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h3 className="text-base font-semibold text-gray-900">{title}</h3>
      {hint}
      <ul className="mt-2 grid gap-3 md:grid-cols-2">{children}</ul>
    </section>
  );
}

function Approval({
  note,
  canApprove,
  canEdit,
  busy,
  change,
  photos,
  onCancel,
}: {
  note: BikeNoteApi;
  canApprove: boolean;
  canEdit: boolean;
  busy: boolean;
  change: Change;
  photos: PhotoQueue;
  onCancel?: () => void;
}) {
  const { hasAction } = useAuth();
  const canInvoice = hasAction("receiving", "purchase_invoice");
  const canEditCards = hasAction("inventory", "edit_card");
  const canPrice = hasAction("inventory", "set_selling_price");
  const received = note.bikes.filter((b) => b.received_at);
  const missing = note.bikes.filter((b) => !b.received_at);
  const byPaper = received.filter((b) => !compared(b));
  /** On the paper, without a number on the list */
  const unlisted = Math.max(0, note.counts.missing - missing.length);
  const waiting = note.stage === "submitted";
  const editable = waiting && canApprove;

  const groups = groupByCard(received);
  const [forms, setForms] = useState<Record<string, Partial<CardForm>>>({});
  const formOf = (group: (typeof groups)[number]): CardForm => {
    const model = group.rows.find((b) => b.model)?.model ?? "";
    return { code: group.rows[0]!.model_version ?? "", model, ...forms[group.key] };
  };
  const edit = (key: string, patch: Partial<CardForm>) =>
    setForms((all) => ({ ...all, [key]: { ...all[key], ...patch } }));

  async function approve() {
    const bikes: Array<Record<string, unknown>> = [];
    const cards: Array<Record<string, unknown>> = [];
    for (const group of groups.filter((g) => !g.known)) {
      const form = formOf(group);
      // Someone may type the whole product code; the colour code is not the same for all of them
      const { model_version } = splitCode(form.code);
      const model = form.model.trim();
      for (const bike of group.rows) bikes.push({ id: bike.id, model: model || null, model_version });
      if (canEditCards && model_version && model) cards.push({ model_version, brand: group.rows[0]!.brand, model });
    }
    const unclear = (field: string) => received.filter((b) => b.doubtful.includes(field)).length;
    const [frames, engines] = [unclear("chassis_number"), unclear("engine_number")];
    const ok = await confirm({
      title: `อนุมัติรถ ${received.length} คันเข้าสต็อก?`,
      text: [
        frames > 0 && `เลขตัวถัง ${frames} คันอ่านไม่ชัดและยังไม่มีใครดู`,
        engines > 0 && `เลขเครื่อง ${engines} คันอ่านไม่ชัด จะเว้นว่างไว้ รอใบกำกับหรือใส่จากตัวรถ`,
        "ขายได้เมื่อเจ้าของร้านตั้งราคาขายแล้ว ส่วนต้นทุนมาจากใบกำกับภาษีซื้อ หลังอนุมัติจะแก้ใบรับไม่ได้",
      ]
        .filter(Boolean)
        .join(" · "),
      confirmText: "อนุมัติเข้าสต็อก",
      icon: frames > 0 ? "warning" : "question",
    });
    if (!ok) return;
    const body = { expected_updated_at: note.updated_at, ...(bikes.length > 0 && { bikes }), ...(cards.length > 0 && { cards }) };
    if (await change("POST", `/${note.id}/approve`, body, "อนุมัติไม่สำเร็จ")) {
      toastSuccess(`รถ ${received.length} คันเข้าสต็อกแล้ว`);
    }
  }

  const saveBikes = (changes: Array<Record<string, unknown>>) => change("PATCH", `/${note.id}/bikes`, { bikes: changes });
  const setMissing = (bike: BikeApi, value: boolean) => change("PUT", `/${note.id}/bikes/${bike.id}/missing`, { missing: value });

  const [returning, setReturning] = useState(false);
  const [reason, setReason] = useState("");
  async function sendBack(e: FormEvent) {
    e.preventDefault();
    if (await change("POST", `/${note.id}/return`, { reason: reason.trim() })) toastSuccess("ส่งกลับให้ตรวจใหม่แล้ว");
  }

  const invoiced = received.filter((b) => b.invoice?.status === "confirmed").length;

  // One model after another, and its colours together, as someone counts them
  const inOrder = groups.flatMap((g) => [...g.rows].sort((a, b) => (a.color ?? "").localeCompare(b.color ?? "", "th")));
  // Until it is decided, the bikes that need a look come first, by what presses most
  const rank = (bike: BikeApi) => REASONS.findIndex((r) => r.of(bike, note));
  const look = waiting ? inOrder.filter((b) => rank(b) >= 0).sort((a, b) => rank(a) - rank(b)) : [];
  const fine = inOrder.filter((b) => !look.includes(b));
  const typed = new Map(groups.flatMap((g) => g.rows.map((b) => [b.id, g.known ? null : formOf(g)] as const)));

  const card = (bike: BikeApi) => {
    const marks: Mark[] = REASONS.filter((r) => r.of(bike, note));
    marks.push(
      compared(bike)
        ? { text: bike.scan_method === "manual" ? "เทียบด้วยตาแล้ว" : "สแกนแล้ว", tone: "good" }
        : { text: "ไม่ได้เทียบกับตัวรถ", tone: "plain" }
    );
    if (note.stage === "approved") {
      marks.push(
        !bike.invoice
          ? { text: "รอใบกำกับ", tone: "plain" }
          : bike.invoice.status === "confirmed"
            ? { text: `ใบกำกับ ${bike.invoice.invoice_number}`, tone: "good" }
            : { text: `ใบกำกับ ${bike.invoice.invoice_number} (ร่าง)`, tone: "look" }
      );
    }
    // As it will be once approved
    const form = typed.get(bike.id);
    const shown = form ? { ...bike, model: form.model.trim() || null, model_version: bike.model_version ?? (splitCode(form.code).model_version || null) } : bike;
    const save = (b: BikeApi, changes: Record<string, unknown>) => saveBikes([{ id: b.id, ...changes }]);
    const showFrame = editable && (frameUnsure(bike) || !compared(bike));
    const doubts = editable ? otherDoubts(bike) : [];
    const askColor = editable && !bike.color && !doubts.some((d) => d.cell === "color");
    return (
      <ReceivedBike
        key={bike.id}
        bike={shown}
        marks={marks}
        tone={look.includes(bike) ? "look" : "plain"}
        photo={
          <BikePhotos
            note={note}
            bike={bike}
            photos={photos}
            canAdd={canEdit && waiting && bike.label_photos.length === 0}
            onDelete={
              canEdit && editable
                ? (id) => change("DELETE", `/${note.id}/bikes/${bike.id}/photos/${id}`, undefined, "ลบรูปไม่สำเร็จ")
                : undefined
            }
          />
        }
      >
        {(showFrame || askColor || doubts.length > 0) && (
          <div className="mt-3 space-y-3 border-t border-gray-100 pt-3">
            {showFrame && (
              <FrameFromPaper
                noteId={note.id}
                bike={bike}
                busy={busy}
                save={save}
                onMissing={compared(bike) ? undefined : () => void setMissing(bike, true)}
              />
            )}
            {doubts.map((doubt) => (
              <DoubtField key={doubt.cell} noteId={note.id} bike={bike} doubt={doubt} busy={busy} save={save} />
            ))}
            {askColor && <Cell bike={bike} field="color" label="สี (เติมทีหลังได้)" disabled={busy} save={save} />}
          </div>
        )}
      </ReceivedBike>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="text-sm text-gray-600">
          <Badge tone={STAGE_TONES[note.stage]}>{STAGE_LABELS[note.stage]}</Badge>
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
        <Stat dense label="รับแล้ว" value={`${received.length} คัน`} tone="green" />
        <Stat
          dense
          label="ขาดจากใบส่งของ"
          value={`${note.counts.missing} คัน`}
          tone={note.counts.missing > 0 ? "red" : "gray"}
        />
        <Stat dense label="เกินจากใบส่งของ" value={`${note.counts.extra} คัน`} tone={note.counts.extra > 0 ? "amber" : "gray"} />
        {note.stage === "approved" ? (
          <Stat
            dense
            label="มีใบกำกับแล้ว"
            value={`${invoiced} / ${received.length}`}
            tone={invoiced < received.length ? "amber" : "green"}
          />
        ) : (
          <Stat
            dense
            label="เทียบกับตัวรถแล้ว"
            value={`${note.counts.compared} / ${received.length}`}
            tone={byPaper.length > 0 ? "amber" : "green"}
          />
        )}
      </div>

      {editable && byPaper.length > 0 && (
        <Notice tone="plain">
          <p className="font-semibold">
            {byPaper.length === received.length ? `ทั้ง ${received.length} คัน` : `${byPaper.length} จาก ${received.length} คัน`}
            ยังไม่ได้เทียบกับตัวรถ
          </p>
          <p className="mt-0.5">รับตามใบส่งของ ดูเลขตัวถังบนการ์ดกับภาพจากใบ ถ้าตรงกันอนุมัติได้เลย</p>
        </Notice>
      )}
      {waiting && <Elsewhere note={note} />}
      {waiting && unlisted > 0 && (
        <Notice tone="warning">
          บนใบมีอีก {unlisted} คันที่ไม่มีในรายการ จะไม่เข้าสต็อก ถ้ารถมาแล้วให้ส่งกลับไปเพิ่มเลขตัวถัง
        </Notice>
      )}
      {look.length > 0 && <BikeSection title={`รถที่ควรดูก่อน ${look.length} คัน`}>{look.map(card)}</BikeSection>}
      {missing.length > 0 && (
        <BikeSection
          title={`ขาดจากใบส่งของ ${missing.length} คัน`}
          hint={<p className="text-sm text-gray-600">อยู่ในใบแต่ไม่ได้มากับรถส่งของ จะไม่เข้าสต็อก</p>}
        >
          {missing.map((b) => (
            <ReceivedBike key={b.id} bike={b} marks={[]} tone="bad">
              {editable && (
                <Button variant="link" size="md" disabled={busy} onClick={() => setMissing(b, false)} className="mt-3 self-start">
                  คันนี้มาแล้ว รับเข้าด้วย
                </Button>
              )}
            </ReceivedBike>
          ))}
        </BikeSection>
      )}

      <section>
        <h3 className="text-base font-semibold text-gray-900">แบบรถที่รับ {groups.length} แบบ {received.length} คัน</h3>
        <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-200">
          {groups.map((group) => {
            const form = formOf(group);
            const head = group.rows[0]!;
            const near = head.near_card;
            return (
              <li key={group.key} className="space-y-3 px-4 py-3">
                <div className="flex items-start justify-between gap-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-semibold text-gray-900">
                      {head.brand} {form.model || (group.known ? "" : "ยังไม่ทราบรุ่น")}
                      <span className="ml-2 whitespace-nowrap font-mono text-xs font-normal text-gray-500">
                        {head.model_version ?? `เลขตัวถัง ${head.chassis_number.slice(0, 8)}…`}
                      </span>
                    </p>
                    <p className="text-gray-600">{countColors(group.rows.map((b) => b.color))}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <p className="font-semibold tabular-nums text-gray-900">{group.rows.length} คัน</p>
                    {editable && (
                      <p className={`text-xs font-medium ${group.known ? "text-green-700" : "text-amber-700"}`}>
                        {group.known ? "✓ ตรงกับรหัสรุ่นรถในระบบ" : "ยังไม่อยู่ในรายการรหัสรุ่นรถ"}
                      </p>
                    )}
                  </div>
                </div>
                {editable && !group.known && near && (
                  <Notice tone="warning" className="flex flex-wrap items-center justify-between gap-2">
                    <p>
                      รหัสใกล้กับ <span className="font-mono">{near.model_version}</span> {near.model} อาจอ่านจากรูปผิด
                    </p>
                    <Button
                      disabled={busy}
                      onClick={() => saveBikes(group.rows.map((b) => ({ id: b.id, model_version: near.model_version })))}
                    >
                      ใช้รหัส {near.model_version}
                    </Button>
                  </Notice>
                )}
                {editable && !group.known && (
                  <div>
                    <div className="grid gap-3 sm:grid-cols-5">
                      {!head.model_version && (
                        <div className="sm:col-span-2">
                          <Field label="แบบ (SKU)">
                            <Input
                              type="text"
                              value={form.code}
                              placeholder="ถ้ามีบนใบ เติมทีหลังได้"
                              onChange={(e) => edit(group.key, { code: e.target.value.toUpperCase() })}
                              className="font-mono placeholder:font-sans"
                            />
                          </Field>
                        </div>
                      )}
                      <div className={head.model_version ? "sm:col-span-5" : "sm:col-span-3"}>
                        <Field label="รุ่น">
                          <Input
                            type="text"
                            value={form.model}
                            placeholder="เติมทีหลังได้"
                            onChange={(e) => edit(group.key, { model: e.target.value })}
                          />
                        </Field>
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs text-gray-600">
                      {canEditCards
                        ? "ใส่รุ่นครั้งเดียว ระบบเพิ่มรหัสรุ่นรถให้ คันต่อไปเติมเอง"
                        : "อนุมัติได้เลย ผู้มีสิทธิ์จัดการรหัสรุ่นรถจะเติมให้ทีหลัง"}
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {fine.length > 0 && (
        <BikeSection title={look.length > 0 ? `รถคันอื่น ${fine.length} คัน` : `รถที่รับ ${fine.length} คัน`}>{fine.map(card)}</BikeSection>
      )}

      {note.stage === "approved" && (
        <div className="flex flex-wrap gap-3">
          {canInvoice && received.some((b) => !b.invoice) && (
            <Link href={`/purchase-invoices?note=${note.id}`} className={buttonClass({ variant: "primary", size: "lg" })}>
              ทำใบกำกับภาษีซื้อจากใบรับนี้
            </Link>
          )}
          {canPrice && received.some((b) => b.motorcycle_status !== "sold") && (
            <Link href="/inventory?prices=1" className={buttonClass({ size: "lg" })}>
              ตั้งราคาขาย
            </Link>
          )}
        </div>
      )}

      {waiting && !canApprove && (
        <Notice tone="warning">รอผู้จัดการตรวจและอนุมัติ รถจะเข้าสต็อกหลังจากนั้น</Notice>
      )}
      {editable &&
        (returning ? (
          <form onSubmit={sendBack} className="space-y-2 rounded-xl border border-gray-200 p-4">
            <Field label="บอกพนักงานว่าต้องตรวจอะไรใหม่">
              <Input type="text" autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
            </Field>
            <div className="flex gap-2">
              <Button type="submit" disabled={busy || !reason.trim()} variant="primary" size="lg">
                ส่งกลับ
              </Button>
              <Button onClick={() => setReturning(false)} size="lg">
                ไม่ส่งกลับ
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-4">
            <div className="flex flex-wrap items-center gap-4">
              <Button size="lg" onClick={() => setReturning(true)} disabled={busy}>
                ส่งกลับให้ตรวจใหม่
              </Button>
              {onCancel && (
                <Button variant="dangerLink" size="md" onClick={onCancel} disabled={busy}>
                  ยกเลิกใบรับ
                </Button>
              )}
            </div>
            <Button onClick={approve} disabled={busy || received.length === 0} variant="success" size="lg">
              อนุมัติเข้าสต็อก {received.length} คัน
            </Button>
            <p className="w-full text-right text-xs text-gray-500">ไม่ต้องใส่ราคา เจ้าของร้านตั้งราคาขายทีละคันในคลังสินค้า</p>
          </div>
        ))}
    </div>
  );
}
