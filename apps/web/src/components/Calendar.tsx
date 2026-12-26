"use client";

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import Select from "@/components/Select";
import { daysOf, shiftDay, shiftMonth } from "@/lib/calendar";
import { MONTHS, formatDate, todayLocalISO } from "@/lib/format";

const WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];
const FIRST_YEAR = 2000;
const YEARS_AHEAD = 5;
const STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** Room the calendar takes beside its field, px. Wide enough for "พฤศจิกายน" in the box of months. */
export const CALENDAR = { width: 320, height: 364 };

const ARROW = "rounded-lg px-3 py-1.5 text-lg leading-none text-gray-600 enabled:hover:bg-gray-100 disabled:opacity-30";
const LIST = "min-w-0 rounded-lg border border-gray-300 bg-white px-1.5 py-1.5 text-sm";
const LINK = "rounded-lg px-3 py-1.5 text-sm font-medium text-primary-600 hover:bg-primary-50 disabled:invisible";

interface CalendarProps {
  /** The chosen day, YYYY-MM-DD, or "" */
  value: string;
  min?: string;
  max?: string;
  /** Whether "no day" may be chosen */
  clearable: boolean;
  /** Where it stands on a wide screen. On a phone it is in the middle. */
  at: { left: number; top: number };
  onPick: (day: string) => void;
  onClose: () => void;
}

/** Our own calendar, so that every device shows the same months and CE years. */
export default function Calendar({ value, min, max, clearable, at, onPick, onClose }: CalendarProps) {
  const today = todayLocalISO();
  const inRange = (day: string) => (!min || day >= min) && (!max || day <= max);
  const nearest = (day: string) => (min && day < min ? min : max && day > max ? max : day);

  // The day the arrow keys start from
  const [active, setActive] = useState(() => ({ day: nearest(value || today) }));
  const [month, setMonth] = useState(active.day.slice(0, 7));
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panel.current?.querySelector<HTMLElement>(`[data-day="${active.day}"]`)?.focus({ preventScroll: true });
  }, [active]);

  // Beside its field it would stay behind when the page moves
  useEffect(() => {
    if (!window.matchMedia("(min-width: 640px)").matches) return;
    window.addEventListener("scroll", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("scroll", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const { before, days } = daysOf(month);
  const [year, number] = month.split("-") as [string, string];
  const firstYear = Math.min(Number(year), min ? Number(min.slice(0, 4)) : FIRST_YEAR);
  const lastYear = Math.max(Number(year), Number((max ?? today).slice(0, 4)) + (max ? 0 : YEARS_AHEAD));
  const tabStop = days.includes(active.day) ? active.day : days.find(inRange);

  function handleKeyDown(e: KeyboardEvent) {
    // The form around the field closes on Escape and moves on at Enter: not while this is open
    e.stopPropagation();
    if (e.key === "Escape") return onClose();
    if (e.key === "Tab") {
      const stops = [
        ...panel.current!.querySelectorAll<HTMLElement>("button:not(:disabled):not([tabindex='-1'])"),
      ];
      const [last, next] = e.shiftKey ? [stops[0], stops.at(-1)] : [stops.at(-1), stops[0]];
      if (document.activeElement !== last) return;
      e.preventDefault();
      return next?.focus();
    }
    const { day: from } = (e.target as HTMLElement).dataset;
    const step = STEPS[e.key];
    if (!step || !from) return;
    e.preventDefault();
    const day = nearest(shiftDay(from, step));
    setMonth(day.slice(0, 7));
    setActive({ day });
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/30 p-4 sm:block sm:bg-transparent sm:p-0"
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="เลือกวันที่"
        onKeyDown={handleKeyDown}
        style={{ "--left": `${at.left}px`, "--top": `${at.top}px`, width: CALENDAR.width } as CSSProperties}
        className="rounded-xl border border-gray-200 bg-white p-3 text-sm text-gray-900 shadow-xl sm:absolute sm:left-[var(--left)] sm:top-[var(--top)]"
      >
        <div className="mb-2 flex items-center justify-between gap-1">
          <button
            type="button"
            aria-label="เดือนก่อน"
            disabled={!!min && month <= min.slice(0, 7)}
            onClick={() => setMonth(shiftMonth(month, -1))}
            className={ARROW}
          >
            ‹
          </button>
          <Select aria-label="เดือน" value={number} onChange={(e) => setMonth(`${year}-${e.target.value}`)} className={LIST}>
            {MONTHS.map((name, i) => (
              <option key={name} value={String(i + 1).padStart(2, "0")}>
                {name}
              </option>
            ))}
          </Select>
          <Select aria-label="ปี ค.ศ." value={year} onChange={(e) => setMonth(`${e.target.value}-${number}`)} className={LIST}>
            {Array.from({ length: lastYear - firstYear + 1 }, (_, i) => String(lastYear - i)).map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </Select>
          <button
            type="button"
            aria-label="เดือนถัดไป"
            disabled={!!max && month >= max.slice(0, 7)}
            onClick={() => setMonth(shiftMonth(month, 1))}
            className={ARROW}
          >
            ›
          </button>
        </div>
        {/* As tall as six weeks, so that the buttons below stay where they are */}
        <div className="grid min-h-[15.75rem] auto-rows-[2.25rem] grid-cols-7 text-center">
          {WEEKDAYS.map((name) => (
            <span key={name} className="self-center text-xs text-gray-500">
              {name}
            </span>
          ))}
          {days.map((day, i) => (
            <button
              key={day}
              type="button"
              data-day={day}
              aria-label={formatDate(day)}
              aria-current={day === today ? "date" : undefined}
              aria-pressed={day === value}
              tabIndex={day === tabStop ? 0 : -1}
              disabled={!inRange(day)}
              onClick={() => onPick(day)}
              style={i === 0 ? { gridColumnStart: before + 1 } : undefined}
              className={`rounded-lg tabular-nums disabled:text-gray-300 ${
                day === value
                  ? "bg-primary-600 font-semibold text-white"
                  : day === today
                    ? "font-semibold text-primary-700 ring-1 ring-inset ring-primary-500 enabled:hover:bg-primary-50"
                    : "enabled:hover:bg-gray-100"
              }`}
            >
              {Number(day.slice(8))}
            </button>
          ))}
        </div>
        <div className="mt-1 flex justify-between border-t border-gray-100 pt-2">
          <button type="button" disabled={!inRange(today)} onClick={() => onPick(today)} className={LINK}>
            วันนี้
          </button>
          <button type="button" disabled={!clearable || !value} onClick={() => onPick("")} className={LINK}>
            ล้างวันที่
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
