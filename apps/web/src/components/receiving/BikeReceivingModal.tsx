"use client";

import { FormEvent, KeyboardEvent, ReactNode, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import DateInput from "@/components/DateInput";
import FormModal from "@/components/FormModal";
import Select from "@/components/Select";
import { Button } from "@/components/ui";
import { useAuth } from "@/contexts/AuthContext";
import { ApiError, apiFetch, API_BASE_URL } from "@/lib/api";
import { codeFits, parseBikeCode } from "@/lib/bike-code";
import { productCode, splitCode } from "@/lib/bikeCards";
import {
  BikeApi,
  BikeNoteApi,
  countColors,
  DOCUMENT_TYPES,
  DocumentReadApi,
  doubtsOf,
  frameUnsure,
  fromThaiKeys,
  groupBySku,
  messageOf,
  ScanOutcome,
  ScanQuestion,
  STAGE_LABELS,
  STAGE_STYLES,
  uploadFile,
} from "@/lib/bikeReceiving";
import { formatDate, formatDateTime, formatPrice, todayLocalISO, toNum } from "@/lib/format";
import { MAX_LABEL_PHOTOS, useLabelPhotos, type LabelPhotos as PhotoQueue } from "@/lib/labelPhotos";
import type { SupplierDefaultsApi } from "@/lib/receiving";
import { alertError, confirm, toastSuccess } from "@/lib/swal";
import BikeFacts, { describe, Engine, Frame, ModelColor } from "./BikeFacts";
import BikeScanner, { signal, type TakePicture } from "./BikeScanner";
import LabelPhotos, { TakePhoto } from "./LabelPhotos";
import { DoubtField, PaperCell, PaperDoubts, UnreadLine } from "./PaperCheck";
import ReceivedBike, { type Mark } from "./ReceivedBike";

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

/** The pictures of a bike's label, and a button for the first one or another */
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
  return (
    <div className="flex w-16 shrink-0 flex-col items-center gap-1">
      <LabelPhotos
        bike={bike}
        photos={bike.label_photos}
        urlOf={(photo) => `${API_BASE_URL}/bike-receivings/${note.id}/files/${photo.id}`}
        unsent={unsent}
        onDelete={onDelete}
      />
      {canAdd && count < MAX_LABEL_PHOTOS ? (
        <TakePhoto
          onPhoto={(picture) => photos.add(bike.id, picture, true)}
          aria-label={`ถ่ายรูปป้าย คัน ${bike.chassis_number.slice(-6)}`}
          className={
            count > 0
              ? "rounded py-1 text-xs font-medium text-primary-600"
              : "flex h-16 w-16 items-center justify-center rounded-lg border border-dashed border-gray-400 px-1 text-center text-xs font-medium text-primary-600 hover:border-primary-500"
          }
        >
          {count > 0 ? "ถ่ายเพิ่ม" : "ถ่ายรูปป้าย"}
        </TakePhoto>
      ) : (
        count === 0 && (
          <span className="flex h-16 w-16 items-center justify-center rounded-lg bg-gray-50 px-1 text-center text-xs text-gray-500">
            ไม่มีรูปป้าย
          </span>
        )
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

/** Received bikes whose frame number is still only what was read from the photo */
const uncheckedFrames = (note: BikeNoteApi) => note.bikes.filter((b) => b.received_at && frameUnsure(b));

/** Received bikes with other cells of the paper that were not read clearly */
const unclear = (note: BikeNoteApi) => note.bikes.filter((b) => b.received_at && !frameUnsure(b) && doubtsOf(b).length > 0);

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
    const { received: got, missing } = asked.counts;
    if (comparing || oddBikes(asked).length > 0 || uncheckedFrames(asked).length > 0 || unclear(asked).length > 0) {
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
          : "ผู้จัดการจะตรวจ แล้วอนุมัติเข้าสต็อก",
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
  const comparison = note && comparing ? compare(note, answers) : null;
  const stage = note?.stage ?? "receiving";
  const editable = canEdit && stage === "receiving";

  const footer =
    note && editable ? (
      <div className="flex flex-wrap items-center justify-between gap-2">
        {comparison ? (
          <button type="button" onClick={() => setComparing(false)} className={SECONDARY}>
            กลับไปสแกน
          </button>
        ) : step === 1 ? (
          <button type="button" onClick={() => setStep(0)} className={SECONDARY}>
            ← แก้ใบส่งของ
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
            {received > 0
              ? `สแกนต่อ (รับแล้ว ${received} คัน)`
              : `ไปสแกนรถ${note.bikes.length > 0 ? ` (${note.bikes.length} คัน)` : ""}`}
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
              canEdit={canEdit}
              busy={busy}
              change={change}
              photos={photos}
              onCancel={canEdit && stage === "submitted" ? cancel : undefined}
            />
          ) : comparison ? (
            <Compare note={note} comparison={comparison} busy={busy} change={change} photos={photos} onAnswer={setAnswers} />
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

function OpenNote({ onOpened, onStep }: { onOpened: (note: BikeNoteApi) => void; onStep: (step: number) => void }) {
  /** null until staff type one: the last supplier is a guess, which the paper may correct */
  const [typed, setTyped] = useState<string | null>(null);
  const [date, setDate] = useState(todayLocalISO());
  const [working, setWorking] = useState<"photo" | "blank" | null>(null);
  const { names, latest } = useSuppliers();
  const supplier = typed ?? latest ?? "";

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
        const printed = result.read.supplier_name;
        if (typed === null && printed && printed !== opened.supplier_name) {
          opened = (
            await apiFetch<{ data: BikeNoteApi }>(`/bike-receivings/${opened.id}`, {
              method: "PATCH",
              body: JSON.stringify({ supplier_name: printed }),
            })
          ).data;
        }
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
            onChange={(e) => setTyped(e.target.value)}
            className={`${INPUT} ${PLAIN}`}
          />
          <SupplierNames names={names} />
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
    <input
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
      className={`${INPUT} ${unsure ? MARKED : PLAIN} disabled:bg-gray-50 ${className}`}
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

  const [showAll, setShowAll] = useState(false);
  const listed = note.bikes.filter((b) => b.on_document);
  const asked = listed.filter((b) => doubtsOf(b).length > 0);
  const questions = asked.reduce((sum, b) => sum + doubtsOf(b).length, 0) + note.unread.length;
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
        <Label text="จำนวนคันบนใบส่งของ" hint={note.expected_count ? undefined : "ใส่เพื่อเช็คว่าครบ"}>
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
        <div className="col-span-2">
          <Label text="ผู้จำหน่าย" hint={`รับวันที่ ${formatDate(note.received_date)} โดย ${note.received_by?.name ?? "—"}`}>
            <input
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
              className={`${INPUT} ${PLAIN}`}
            />
            <SupplierNames names={names} />
          </Label>
          {editable && printed && printed !== note.supplier_name && (
            <button
              type="button"
              onClick={() => saveHeader({ supplier_name: printed })}
              className="mt-1 text-left text-xs font-medium text-amber-700 hover:underline"
            >
              บนใบเป็น {printed} แตะเพื่อใช้ชื่อนี้
            </button>
          )}
        </div>
      </div>
    </section>
  );

  return (
    <div className="space-y-5">
      {listed.length === 0 && paper}
      {listed.length > 0 && <PaperCount listed={listed.length} expected={note.expected_count} questions={questions} fromPhoto={note.files.length > 0} />}

      {editable && questions > 0 && (
        <section className="space-y-3">
          <div>
            <h3 className="text-base font-semibold text-gray-900">ช่วยดู {questions} ช่อง</h3>
            <p className="text-sm text-gray-600">
              ข้ามไปสแกนก่อนได้ ป้ายรถจะยืนยันเลขให้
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
                  <p className="shrink-0 font-semibold tabular-nums text-gray-900">{group.rows.length} คัน</p>
                </li>
              ))}
            </ul>
            <Button variant="link" size="md" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll} className="mt-2">
              {showAll ? "ซ่อนรายการทุกคัน" : editable ? "ดูหรือแก้ทุกคัน" : "ดูทุกคัน"}
            </Button>
          </>
        )}
        {(showAll || listed.length === 0) &&
          (note.bikes.length === 0 ? (
            <p className="rounded-xl border border-gray-200 px-4 py-8 text-center text-sm text-gray-500">
              ยังไม่มีรายการ ถ่ายรูปใบส่งของ หรือไปสแกนรถได้เลย ระบบจะเพิ่มคันที่สแกนให้เอง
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
                />
              ))}
            </ul>
          ))}
        {editable && (showAll || listed.length === 0 || (note.expected_count ?? 0) > listed.length) && (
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
      {listed.length > 0 && <div className="border-t border-gray-100 pt-4">{paper}</div>}
    </div>
  );
}

/** Whether the list has as many bikes as the paper says */
function PaperCount({ listed, expected, questions, fromPhoto }: { listed: number; expected: number | null; questions: number; fromPhoto: boolean }) {
  const full = expected === listed;
  const read = fromPhoto ? "อ่านได้" : "ในรายการมี";
  const [title, hint] = full
    ? [
        `✓ ${read}ครบ ${listed} คัน ตรงกับจำนวนบนใบ`,
        !fromPhoto ? "" : questions > 0 ? "ช่องอื่นอ่านชัดแล้ว ไม่ต้องตรวจ" : "อ่านชัดทุกช่อง ไปสแกนรถได้เลย",
      ]
    : expected === null
      ? [`${read} ${listed} คัน`, "ดูว่าครบตามใบไหม หรือใส่จำนวนคันบนใบไว้ด้านล่าง ระบบเช็คให้"]
      : expected > listed
        ? [`${read} ${listed} จาก ${expected} คัน ขาดอีก ${expected - listed} คัน`, "เพิ่มคันที่ขาดได้ด้านล่าง หรือไปสแกนเลย ระบบเพิ่มคันที่สแกนให้เอง"]
        : [`ในรายการมี ${listed} คัน แต่บนใบมี ${expected} คัน`, "ดูว่ามีคันที่เกินมาไหม หรือแก้จำนวนคันบนใบด้านล่าง"];
  const tone = full ? "border-green-200 bg-green-50 text-green-900" : "border-amber-200 bg-amber-50 text-amber-900";
  return (
    <div role="status" className={`rounded-xl border px-4 py-3 ${expected === null ? "border-gray-200 bg-gray-50 text-gray-900" : tone}`}>
      <p className="font-semibold">{title}</p>
      {hint && <p className="mt-0.5 text-sm opacity-90">{hint}</p>}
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
      title: "รับคันนี้โดยไม่สแกน?",
      text: `${describe(bike)} เทียบบนตัวรถแล้วว่าเลขตัวถังเป็น ${bike.chassis_number}${bike.engine_number ? ` เลขเครื่อง ${bike.engine_number}` : ""}`,
      confirmText: "ตรงกัน รับคันนี้",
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
        title: "ยกเลิกการรับคันนี้?",
        text: "รูปป้ายของคันนี้จะถูกลบด้วย",
        confirmText: "ยกเลิกการรับ",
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
            <BikeScanner bikes={note.bikes} onCode={(text, picture) => send(text, "camera", undefined, picture)} onOther={tellOther} />
            <form onSubmit={submitTyped} className="flex gap-2">
              <input
                ref={field}
                type="text"
                value={typed}
                onChange={(e) => setTyped(e.target.value)}
                aria-label="ยิงบาร์โค้ดหรือพิมพ์เลขท้าย"
                placeholder="ยิงบาร์โค้ด หรือพิมพ์เลขท้ายตัวถัง/เครื่อง"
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
          </div>
        )}
        {photos.unsent.some((p) => p.failed) && (
          <p role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-800">
            <span>รูปป้าย {photos.unsent.filter((p) => p.failed).length} รูปยังส่งไม่ได้ สแกนต่อได้เลย</span>
            <button type="button" onClick={photos.retry} className="shrink-0 rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-medium text-amber-900">
              ส่งอีกครั้ง
            </button>
          </p>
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
                noteId={note.id}
                bike={bike}
                differs={listed && !bike.on_document}
                open={opened === bike.id}
                editable={editable}
                onToggle={() => setOpened(opened === bike.id ? null : bike.id)}
                onReceive={() => receiveByHand(bike)}
                onUndo={() => undo(bike)}
                photos={
                  bike.received_at && (
                    <BikePhotos
                      note={note}
                      bike={bike}
                      photos={photos}
                      canAdd={editable && (opened === bike.id || !photos.has(bike))}
                      onDelete={onDelete(bike)}
                    />
                  )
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
    <div role="alert" className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-base font-semibold text-amber-900">
            {exact ? "บาร์โค้ดนี้ตรงกับรถมากกว่าหนึ่งคัน" : likely.length > 0 ? "ไม่ตรงกับคันไหนพอดี ใช่คันนี้ไหม" : "ไม่พบคันนี้ในใบส่งของ"}
          </p>
          <p className="text-sm text-gray-700">
            ป้ายรถ: {engine ? "เลขเครื่อง" : "เลขตัวถัง"} <span className="font-mono font-semibold">{number}</span>
          </p>
        </div>
        <button type="button" onClick={onClose} aria-label="ปิดคำถาม" className="-mr-1 shrink-0 px-1 text-gray-500 hover:text-gray-700">
          ✕
        </button>
      </div>
      {likely.length > 0 && <ul className="space-y-2">{likely.map(choice)}</ul>}
      {rest.length > 0 &&
        (others ? (
          <ul className="max-h-60 space-y-2 overflow-y-auto">{rest.map(choice)}</ul>
        ) : (
          <button type="button" onClick={() => setOthers(true)} className="text-sm font-medium text-primary-600 hover:text-primary-700">
            เลือกจากคันอื่นในใบ {rest.length} คัน
          </button>
        ))}
      {whole ? (
        <button type="button" onClick={() => onNew(number)} className={`${SECONDARY} w-full`}>
          เป็นอีกคัน รับเพิ่ม
        </button>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (chassis.trim()) onNew(chassis.trim());
          }}
        >
          <Label text={`ไม่มีในใบ ${question.chassis_number ? "ดูว่าเลขตัวถังตรงกับบนป้าย" : "พิมพ์เลขตัวถังจากป้าย"} แล้วเพิ่มรถ`}>
            <span className="flex gap-2">
              <input
                type="text"
                value={chassis}
                placeholder="เลขตัวถัง 17 หลัก"
                autoCapitalize="characters"
                autoComplete="off"
                onChange={(e) => setChassis(e.target.value)}
                className={`${INPUT} ${PLAIN} font-mono uppercase placeholder:font-sans placeholder:normal-case`}
              />
              <button type="submit" disabled={!chassis.trim()} className={`${SECONDARY} whitespace-nowrap`}>
                เพิ่มรถ
              </button>
            </span>
          </Label>
        </form>
      )}
    </div>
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

/** The same on a bike's card, which shows the number already: a field only for one that is wrong */
function FrameQuestion({
  noteId,
  bike,
  busy,
  save,
}: {
  noteId: string;
  bike: BikeApi;
  busy: boolean;
  save: (bike: BikeApi, changes: Record<string, unknown>) => Promise<BikeNoteApi | null>;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="space-y-2">
      <p className="text-sm text-amber-900">เลขตัวถังอ่านจากรูปใบส่งของ ตรงกับใบจริงหรือบนป้ายไหม</p>
      {!editing && <PaperCell noteId={noteId} printed={bike.printed} cell="chassis_number" />}
      {editing ? (
        <FrameCheck noteId={noteId} bike={bike} save={save} />
      ) : (
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => setEditing(true)} className="flex-1">
            แก้เลข
          </Button>
          <Button
            variant="successPlain"
            disabled={busy}
            onClick={() => save(bike, { chassis_number: bike.chassis_number })}
            className="flex-1"
          >
            ตรงกัน
          </Button>
        </div>
      )}
    </div>
  );
}

/** Says of several bikes at once that their frame numbers are right. One that was not read clearly is compared by itself. */
function AllFramesRight({
  note,
  bikes,
  busy,
  change,
}: {
  note: BikeNoteApi;
  bikes: BikeApi[];
  busy: boolean;
  change: Change;
}) {
  const clear = bikes.filter((b) => !b.doubtful.includes("chassis_number"));
  if (clear.length < 2) return null;
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() =>
        change("PATCH", `/${note.id}/bikes`, { bikes: clear.map((b) => ({ id: b.id, chassis_number: b.chassis_number })) })
      }
      className="text-sm font-medium text-primary-600 hover:text-primary-700 disabled:opacity-50"
    >
      ตรงกันทั้ง {clear.length} คัน{clear.length < bikes.length && "ที่อ่านชัด"}
    </button>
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
  onSave,
}: {
  noteId: string;
  bike: BikeApi;
  /** Its number was not found on the paper */
  differs: boolean;
  open: boolean;
  editable: boolean;
  /** Of its label */
  photos: ReactNode;
  onToggle: () => void;
  onReceive: () => void;
  onUndo: () => void;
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
              {differs && <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">ไม่ตรงกับรูป</span>}
              {bike.scan_method === "manual" && (
                <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">รับด้วยมือ</span>
              )}
              {bike.received_at && bike.doubtful.includes("chassis_number") && (
                <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">เทียบเลขตัวถัง</span>
              )}
            </span>
          </span>
        </button>
        {photos}
      </div>
      {open && editable && (
        <div className="space-y-2 bg-gray-50 px-3 py-3">
          {bike.received_at && frameUnsure(bike) && (
            <Label text="เลขตัวถังจากรูปใบส่งของ เทียบกับบนป้าย">
              <FrameCheck noteId={noteId} bike={bike} save={(_, changes) => onSave(changes)} />
            </Label>
          )}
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
  busy,
  change,
  photos,
  onAnswer,
}: {
  note: BikeNoteApi;
  comparison: Comparison;
  busy: boolean;
  change: Change;
  photos: PhotoQueue;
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
  // Those that were not read clearly first
  const unchecked = [...uncheckedFrames(note)].sort((a, b) => Number(b.doubtful.includes("chassis_number")) - Number(a.doubtful.includes("chassis_number")));
  const doubted = unclear(note).filter((bike) => !rows.some((row) => row.bike.id === bike.id));
  const toLook = rows.length + unchecked.length + doubted.length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold text-gray-900">
            {toLook > 0 ? `ดูใบส่งของอีกครั้ง ${toLook} คัน` : "✓ ตรงกับใบส่งของทุกคันแล้ว"}
          </h3>
          <p className="mt-1 text-sm text-gray-600">
            {agreeing - unchecked.length - doubted.length > 0 && `อีก ${agreeing - unchecked.length - doubted.length} คันตรงกับใบแล้ว `}
            {rows.length > 0 && "ระบบใช้เลขที่สแกนจากป้ายรถ ถ้าจับคู่ให้ถูกแล้วกดส่งได้เลย"}
          </p>
        </div>
        <Files note={note} />
      </div>

      {unchecked.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50/50 px-4 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="text-sm font-semibold text-gray-900">เลขตัวถังที่อ่านจากรูป {unchecked.length} คัน</h4>
            <AllFramesRight note={note} bikes={unchecked} busy={busy} change={change} />
          </div>
          <p className="mb-2 text-xs text-gray-600">
            บาร์โค้ดบนป้ายไม่มีเลขตัวถังเต็ม เทียบกับตัวรถ รูปป้าย หรือใบส่งของ คันที่ยังไม่ได้เทียบ ผู้จัดการจะเห็นตอนอนุมัติ
          </p>
          <ul className="space-y-3">
            {unchecked.map((bike) => (
              <li key={bike.id} className="flex items-start gap-3">
                <div className="grid min-w-0 flex-1 gap-x-6 gap-y-1 sm:grid-cols-[1fr_2fr_1fr] sm:items-center">
                  <ModelColor bike={bike} />
                  <FrameCheck noteId={note.id} bike={bike} save={(b, changes) => change("PATCH", `/${note.id}/bikes`, { bikes: [{ id: b.id, ...changes }] })} />
                  <Engine number={bike.engine_number} />
                </div>
                <BikePhotos note={note} bike={bike} photos={photos} canAdd />
              </li>
            ))}
          </ul>
        </section>
      )}

      {doubted.length > 0 && (
        <section className="space-y-2">
          <div>
            <h4 className="text-sm font-semibold text-gray-900">ช่องที่อ่านจากรูปไม่ชัด</h4>
            <p className="text-xs text-gray-600">ข้ามได้ เลขเครื่องที่ยังไม่มีใครดู จะไม่เข้าสต็อก รอใบกำกับหรือคนใส่จากตัวรถ</p>
          </div>
          <PaperDoubts
            note={note}
            bikes={doubted}
            busy={busy}
            save={(b, changes) => change("PATCH", `/${note.id}/bikes`, { bikes: [{ id: b.id, ...changes }] })}
          />
        </section>
      )}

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
                className={`${INPUT} ${value === NOT_ON_PAPER ? MARKED : PLAIN}`}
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
                <BikeFacts bike={b} />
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

/** Why a bike is worth a look before it is approved, the most pressing first. Only the first one has to be settled. */
const REASONS: Array<Mark & { of: (bike: BikeApi, note: BikeNoteApi) => boolean }> = [
  { text: "ยังไม่ได้เทียบเลขตัวถัง", tone: "look", of: frameUnsure },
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
  const damaged = received.filter((b) => b.condition_note);
  const waiting = note.stage === "submitted";
  const editable = waiting && canApprove;
  const unchecked = uncheckedFrames(note);

  const groups = groupByCard(received);
  const [forms, setForms] = useState<Record<string, Partial<CardForm>>>({});
  const formOf = (group: (typeof groups)[number]): CardForm => {
    const model = group.rows.find((b) => b.model)?.model ?? "";
    return { code: group.rows[0]!.model_version ?? "", model, ...forms[group.key] };
  };
  const edit = (key: string, patch: Partial<CardForm>) =>
    setForms((all) => ({ ...all, [key]: { ...all[key], ...patch } }));

  async function approve() {
    if (unchecked.length > 0) return alertError(`เทียบเลขตัวถังอีก ${unchecked.length} คันกับใบส่งของก่อน (ปุ่ม ตรงกัน ในการ์ดของรถ)`);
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
    const ok = await confirm({
      title: `อนุมัติรถ ${received.length} คันเข้าสต็อก?`,
      text: "ขายได้เมื่อเจ้าของร้านตั้งราคาขายแล้ว ส่วนต้นทุนมาจากใบกำกับภาษีซื้อ หลังอนุมัติจะแก้ใบรับไม่ได้",
      confirmText: "อนุมัติเข้าสต็อก",
    });
    if (!ok) return;
    const body = { expected_updated_at: note.updated_at, ...(bikes.length > 0 && { bikes }), ...(cards.length > 0 && { cards }) };
    if (await change("POST", `/${note.id}/approve`, body, "อนุมัติไม่สำเร็จ")) {
      toastSuccess(`รถ ${received.length} คันเข้าสต็อกแล้ว`);
    }
  }

  const saveBikes = (changes: Array<Record<string, unknown>>) => change("PATCH", `/${note.id}/bikes`, { bikes: changes });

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
    if (bike.scan_method === "manual") marks.push({ text: "รับด้วยมือ", tone: "plain" });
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
    const askFrame = editable && frameUnsure(bike);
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
        {(askFrame || askColor || doubts.length > 0) && (
          <div className="mt-3 space-y-3 border-t border-gray-100 pt-3">
            {askFrame && <FrameQuestion noteId={note.id} bike={bike} busy={busy} save={save} />}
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

      {look.length > 0 && (
        <BikeSection
          title={`รถที่ควรดูก่อน ${look.length} คัน`}
          hint={
            editable &&
            unchecked.length > 0 && (
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
                <p>เลขตัวถัง {unchecked.length} คันอ่านจากรูป ยังไม่มีใครเทียบ ต้องเทียบก่อนจึงอนุมัติได้</p>
                <AllFramesRight note={note} bikes={unchecked} busy={busy} change={change} />
              </div>
            )
          }
        >
          {look.map(card)}
        </BikeSection>
      )}
      {missing.length > 0 && (
        <BikeSection
          title={`ขาดจากใบส่งของ ${missing.length} คัน`}
          hint={<p className="text-sm text-gray-600">อยู่ในใบแต่ไม่ได้สแกน จะไม่เข้าสต็อก</p>}
        >
          {missing.map((b) => (
            <ReceivedBike key={b.id} bike={b} marks={[]} tone="bad" />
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
                        {group.known ? "✓ ตรงกับ item card" : "ยังไม่มี item card"}
                      </p>
                    )}
                  </div>
                </div>
                {editable && !group.known && near && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    <p>
                      รหัสใกล้กับ <span className="font-mono">{near.model_version}</span> {near.model} อาจอ่านจากรูปผิด
                    </p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => saveBikes(group.rows.map((b) => ({ id: b.id, model_version: near.model_version })))}
                      className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-medium text-amber-900"
                    >
                      ใช้การ์ดนี้
                    </button>
                  </div>
                )}
                {editable && !group.known && (
                  <div>
                    <div className="grid gap-3 sm:grid-cols-5">
                      {!head.model_version && (
                        <div className="sm:col-span-2">
                          <Label text="แบบ (SKU)">
                            <input
                              type="text"
                              value={form.code}
                              placeholder="ถ้ามีบนใบ เติมทีหลังได้"
                              onChange={(e) => edit(group.key, { code: e.target.value.toUpperCase() })}
                              className={`${INPUT} ${PLAIN} font-mono placeholder:font-sans`}
                            />
                          </Label>
                        </div>
                      )}
                      <div className={head.model_version ? "sm:col-span-5" : "sm:col-span-3"}>
                        <Label text="รุ่น">
                          <input
                            type="text"
                            value={form.model}
                            placeholder="เติมทีหลังได้"
                            onChange={(e) => edit(group.key, { model: e.target.value })}
                            className={`${INPUT} ${PLAIN}`}
                          />
                        </Label>
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs text-gray-600">
                      {canEditCards
                        ? "ใส่รุ่นครั้งเดียว ระบบเก็บเป็น item card ให้ คันต่อไปเติมเอง"
                        : "อนุมัติได้เลย ผู้ที่ทำ item card ได้จะเติมให้ทีหลัง"}
                    </p>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      {fine.length > 0 && (
        <BikeSection title={look.length > 0 ? `รถที่เรียบร้อยแล้ว ${fine.length} คัน` : `รถที่รับ ${fine.length} คัน`}>{fine.map(card)}</BikeSection>
      )}

      {note.stage === "approved" && (
        <div className="flex flex-wrap gap-3">
          {canInvoice && received.some((b) => !b.invoice) && (
            <Link href={`/purchase-invoices?note=${note.id}`} className={`${PRIMARY} inline-block`}>
              ทำใบกำกับภาษีซื้อจากใบรับนี้
            </Link>
          )}
          {canPrice && received.some((b) => b.motorcycle_status !== "sold") && (
            <Link href="/inventory?prices=1" className={`${SECONDARY} inline-block`}>
              ตั้งราคาขาย
            </Link>
          )}
        </div>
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
            <p className="w-full text-right text-xs text-gray-500">ไม่ต้องใส่ราคา เจ้าของร้านตั้งราคาขายทีละคันในคลังสินค้า</p>
          </div>
        ))}
    </div>
  );
}
