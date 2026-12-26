"use client";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { searchOptions, type Option } from "@/lib/options";

/** px */
const MIN_WIDTH = 240;
const MAX_HEIGHT = 340;
const GAP = 4;
const EDGE = 8;

/** Beside the field, on the side with room for the list. */
function placeBy(field: DOMRect): CSSProperties {
  const { clientWidth, clientHeight } = document.documentElement;
  const width = Math.max(field.width, MIN_WIDTH);
  const below = clientHeight - field.bottom - GAP - EDGE;
  const above = field.top - GAP - EDGE;
  const under = below >= Math.min(MAX_HEIGHT, above);
  return {
    position: "absolute",
    left: Math.max(EDGE, Math.min(field.left, clientWidth - width - EDGE)),
    width,
    maxHeight: Math.min(MAX_HEIGHT, under ? below : above),
    ...(under ? { top: field.bottom + GAP } : { bottom: clientHeight - field.top + GAP }),
  };
}

interface SelectListProps {
  id: string;
  /** Id of the field, which has the name */
  labelledBy: string;
  options: Option[];
  value: string;
  /** Where the field is on the screen */
  field: DOMRect;
  /** What to search for from the start */
  typed: string;
  onChoose: (value: string) => void;
  onClose: () => void;
}

/** The open list of a Select. Beside the field with a mouse, in the middle of the screen with a finger. */
export default function SelectList({ id, labelledBy, options, value, field, typed, onChoose, onClose }: SelectListProps) {
  const [beside] = useState(() => window.matchMedia("(min-width: 640px) and (pointer: fine)").matches);
  const [query, setQuery] = useState("");
  const found = searchOptions(options, query);
  // The one Enter takes, by its place in `found`
  const [active, setActive] = useState(() => options.findIndex((o) => o.value === value));
  const screen = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  function find(text: string) {
    list.current!.scrollTop = 0;
    setQuery(text);
    setActive(searchOptions(options, text).findIndex((o) => !o.disabled));
  }

  function show(index: number) {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" });
  }

  // As tall as with every option, so that nothing moves while typing
  useLayoutEffect(() => {
    panel.current!.style.height = "";
    panel.current!.style.height = `${panel.current!.offsetHeight}px`;
  }, [options.length]);

  useEffect(() => {
    // With a finger the keyboard waits until the search line is touched: a short list needs none
    (beside || typed ? input : panel).current?.focus({ preventScroll: true });
    show(active);
    if (typed) find(typed);
    // Once, when it opens
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Beside its field it would stay behind when the page moves
  useEffect(() => {
    if (!beside) return;
    window.addEventListener("scroll", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("scroll", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [beside, onClose]);

  // A phone's keyboard lies over the page: keep to the part that is still in sight
  useEffect(() => {
    const sight = window.visualViewport;
    if (beside || !sight) return;
    const fit = () => {
      screen.current!.style.top = `${sight.offsetTop}px`;
      screen.current!.style.height = `${sight.height}px`;
    };
    fit();
    sight.addEventListener("resize", fit);
    sight.addEventListener("scroll", fit);
    return () => {
      sight.removeEventListener("resize", fit);
      sight.removeEventListener("scroll", fit);
    };
  }, [beside]);

  function move(step: 1 | -1) {
    let next = active + step;
    while (found[next]?.disabled) next += step;
    if (!found[next]) return;
    setActive(next);
    show(next);
  }

  function take(option: Option | undefined) {
    if (option && !option.disabled) onChoose(option.value);
  }

  function handleKeyDown(e: KeyboardEvent) {
    // The form around the field closes on Escape and moves on at Enter: not while this is open
    e.stopPropagation();
    if (e.nativeEvent.isComposing) return;
    // Tab goes on from the field, which has the focus again by then
    if (e.key === "Tab") return found[active] ? take(found[active]) : onClose();
    if (!["ArrowDown", "ArrowUp", "Enter", "Escape"].includes(e.key)) return;
    e.preventDefault();
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter") take(found[active]);
    else move(e.key === "ArrowDown" ? 1 : -1);
  }

  return createPortal(
    <div
      ref={screen}
      className={`fixed z-[60] ${
        beside ? "inset-0" : "inset-x-0 top-0 flex h-[100dvh] items-center justify-center bg-black/30 p-4"
      }`}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panel}
        id={id}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onKeyDown={handleKeyDown}
        style={beside ? placeBy(field) : undefined}
        className={`flex flex-col overflow-hidden rounded-xl border border-gray-200 bg-white text-sm text-gray-900 shadow-xl focus:outline-none ${
          beside ? "" : "max-h-full w-full max-w-sm"
        }`}
      >
        <div className="shrink-0 border-b border-gray-100 p-2">
          <input
            ref={input}
            type="search"
            role="combobox"
            aria-label="ค้นหาในรายการ"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={`${id}-options`}
            aria-activedescendant={found[active] && `${id}-${active}`}
            autoComplete="off"
            spellCheck={false}
            placeholder="พิมพ์เพื่อค้นหา"
            value={query}
            onChange={(e) => find(e.target.value)}
            // An iPhone enlarges the page for a field with smaller letters than text-base
            className={`w-full rounded-lg border border-gray-300 px-3 placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500 ${
              beside ? "py-1.5" : "py-2 text-base"
            }`}
          />
        </div>
        <p role="status" className={found.length > 0 ? "sr-only" : "px-3 pt-3 text-gray-500"}>
          {found.length > 0 ? query && `พบ ${found.length} รายการ` : "ไม่พบรายการที่ตรงกับคำค้น"}
        </p>
        <ul
          ref={list}
          id={`${id}-options`}
          role="listbox"
          aria-labelledby={labelledBy}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-1"
        >
          {found.map((option, i) => (
            <li
              key={option.value}
              id={`${id}-${i}`}
              role="option"
              aria-selected={option.value === value}
              aria-disabled={option.disabled}
              // The search line keeps the focus
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => !option.disabled && setActive(i)}
              onClick={() => take(option)}
              className={`flex items-center justify-between gap-3 px-3 ${beside ? "py-2" : "py-3"} ${
                option.disabled ? "cursor-not-allowed text-gray-400" : "cursor-pointer"
              } ${i === active ? "bg-primary-50" : ""} ${option.value === value ? "font-semibold text-primary-700" : ""}`}
            >
              <span className="min-w-0 break-words">{option.text}</span>
              {option.value === value && (
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={2} className="h-4 w-4 shrink-0" aria-hidden="true">
                  <path d="m4.5 10.5 3.5 3.5 7.5-8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>,
    document.body
  );
}
