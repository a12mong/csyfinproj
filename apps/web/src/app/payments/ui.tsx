import type { ReactNode } from "react";
import { BikeText } from "@/components/Bike";
import { Button, Input } from "@/components/ui";
import type { Bike } from "./types";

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
      <Input
        id={id}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          onSearch();
        }}
      />
      <Button onClick={onSearch} disabled={loading || !value.trim()} className="shrink-0">
        {loading ? "กำลังค้นหา…" : "ค้นหา"}
      </Button>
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
