"use client";

import { useEffect, useRef, useState } from "react";
import Calendar, { CALENDAR } from "@/components/Calendar";
import { inputClass } from "@/components/ui";
import { readDate, tidyDate } from "@/lib/calendar";
import { formatDate } from "@/lib/format";

interface DateInputProps {
  id?: string;
  "aria-label"?: string;
  /** YYYY-MM-DD, or "" while there is no whole date, as with a native date input */
  value: string;
  onChange: (value: string) => void;
  min?: string;
  max?: string;
  required?: boolean;
  disabled?: boolean;
  /** Only as wide as a date, for a row of filters */
  compact?: boolean;
  /** Look of the field itself, when not that of every other box */
  className?: string;
}

/**
 * A date as day/month/year with the CE year, the same on every device. A native date
 * input follows the device: an iPhone in Thai shows the Buddhist year. With a mouse it
 * is typed, or picked behind the button; a finger opens the calendar from anywhere on it.
 */
export default function DateInput({ value, onChange, min, max, required, disabled, compact, className = inputClass, ...rest }: DateInputProps) {
  // What is being typed; null = the field shows `value`
  const [draft, setDraft] = useState<string | null>(null);
  const [typing, setTyping] = useState(false);
  const [calendarAt, setCalendarAt] = useState<{ left: number; top: number } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // A date set from outside, such as one read from a photo, takes the place of what was typed
  const [seen, setSeen] = useState(value);
  if (value !== seen) {
    setSeen(value);
    if (value && value !== readDate(draft ?? "")) setDraft(null);
  }

  const problem =
    draft && !readDate(draft)
      ? "วันที่ไม่ถูกต้อง พิมพ์แบบ 26/12/2026"
      : value && min && value < min
        ? `เลือกได้ตั้งแต่วันที่ ${formatDate(min)}`
        : value && max && value > max
          ? `เลือกได้ไม่เกินวันที่ ${formatDate(max)}`
          : "";
  // Not while the date is still half typed
  const shown = problem && !(typing && draft && !readDate(draft));

  // What the browser says when a form is sent with it
  const refusal = problem || (required && !value ? "กรุณาใส่วันที่" : "");
  useEffect(() => field.current?.setCustomValidity(refusal), [refusal]);

  function send(day: string) {
    if (day !== value) onChange(day);
  }

  function type(typed: string) {
    const text = tidyDate(typed);
    setDraft(text);
    send(readDate(text) ?? "");
  }

  /** Done typing: a date is shown in full, and a form that kept its date shows that one again. */
  function finish() {
    const day = readDate(draft ?? "", true);
    if (day) send(day);
    if (day || !draft || value) setDraft(null);
  }

  function open() {
    const box = field.current!.getBoundingClientRect();
    const below = box.bottom + 4;
    setCalendarAt({
      left: Math.max(8, Math.min(box.left, document.documentElement.clientWidth - CALENDAR.width - 8)),
      top: below + CALENDAR.height <= window.innerHeight ? below : Math.max(8, box.top - CALENDAR.height - 4),
    });
  }

  function close() {
    setCalendarAt(null);
    button.current?.focus({ preventScroll: true });
  }

  return (
    <span className={compact ? "inline-block w-[8.75rem]" : "block"}>
      <span className="relative block">
        <input
          {...rest}
          ref={field}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          placeholder="วว/ดด/ปปปป"
          maxLength={10}
          value={draft ?? (value && formatDate(value))}
          aria-required={required}
          disabled={disabled}
          aria-invalid={!!shown}
          onChange={(e) => type(e.target.value)}
          onFocus={() => setTyping(true)}
          onBlur={() => {
            setTyping(false);
            finish();
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") finish();
            if (e.key !== "ArrowDown") return;
            e.preventDefault();
            open();
          }}
          className={`${className} w-full pr-9 tabular-nums aria-[invalid=true]:border-red-400`}
        />
        <button
          ref={button}
          type="button"
          tabIndex={-1}
          aria-label="เปิดปฏิทิน"
          disabled={disabled}
          onClick={open}
          className="absolute inset-y-0 right-0 flex w-9 items-center justify-end pr-2.5 text-gray-400 enabled:hover:text-gray-600 disabled:opacity-50 [@media(pointer:coarse)]:w-full"
        >
          <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.5} className="h-4 w-4" aria-hidden="true">
            <rect x="2.75" y="4" width="14.5" height="13.25" rx="2" />
            <path d="M2.75 8.25h14.5M6.5 2v3.5M13.5 2v3.5" strokeLinecap="round" />
          </svg>
        </button>
      </span>
      {shown && (
        <span role="alert" className="mt-1 block text-xs text-red-600">
          {problem}
        </span>
      )}
      {calendarAt && (
        <Calendar
          value={value}
          min={min}
          max={max}
          clearable={!required}
          at={calendarAt}
          onPick={(day) => {
            setDraft(null);
            send(day);
            close();
          }}
          onClose={close}
        />
      )}
    </span>
  );
}
