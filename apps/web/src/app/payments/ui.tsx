import type { ReactNode } from "react";
import { BikeText } from "@/components/Bike";
import type { Bike } from "./types";

export const inputClass =
  "w-full rounded-lg border border-gray-300 px-3 py-2 text-sm bg-white focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";

export function Label({ children, required, htmlFor }: { children: ReactNode; required?: boolean; htmlFor?: string }) {
  return (
    <label htmlFor={htmlFor} className="block text-sm font-medium text-gray-700 mb-1">
      {children} {required && <span className="text-red-500">*</span>}
    </label>
  );
}

const TONES = {
  info: "border-sky-200 bg-sky-50 text-sky-800",
  success: "border-green-200 bg-green-50 text-green-800",
  warning: "border-amber-200 bg-amber-50 text-amber-800",
  error: "border-red-200 bg-red-50 text-red-700",
} as const;

export function Notice({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <div role={tone === "error" ? "alert" : undefined} className={`rounded-lg border px-3 py-2 text-sm ${TONES[tone]}`}>
      {children}
    </div>
  );
}

/** Text box with a search button; Enter searches too, without submitting the form around it. */
export function SearchBox({
  id,
  value,
  placeholder,
  loading,
  onChange,
  onSearch,
}: {
  id: string;
  value: string;
  placeholder: string;
  loading: boolean;
  onChange: (value: string) => void;
  onSearch: () => void;
}) {
  return (
    <div className="flex gap-2">
      <input
        id={id}
        type="text"
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          onSearch();
        }}
        className={inputClass}
      />
      <button
        type="button"
        onClick={onSearch}
        disabled={loading || !value.trim()}
        className="shrink-0 px-3 py-2 text-sm font-medium rounded-lg bg-gray-100 hover:bg-gray-200 text-gray-700 disabled:opacity-50 transition-colors"
      >
        {loading ? "กำลังค้นหา…" : "ค้นหา"}
      </button>
    </div>
  );
}

/** One choice in a list of search results. */
export function ResultButton({
  selected,
  disabled,
  onClick,
  title,
  bikes = [],
  lines,
}: {
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
  title: ReactNode;
  /** Said below the title, before the lines */
  bikes?: Bike[];
  lines: ReactNode[];
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={selected}
      className={`w-full rounded-lg border px-3 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:bg-gray-50 disabled:opacity-70 ${
        selected
          ? "border-primary-500 bg-primary-50 ring-1 ring-primary-500"
          : "border-gray-200 bg-white enabled:hover:border-gray-400"
      }`}
    >
      <span className="block text-sm font-semibold text-gray-900">{title}</span>
      {bikes.map((bike) => (
        <BikeText key={bike.chassisNumber} bike={bike} />
      ))}
      {lines.filter(Boolean).map((line, i) => (
        <span key={i} className="block text-xs text-gray-600">
          {line}
        </span>
      ))}
    </button>
  );
}
