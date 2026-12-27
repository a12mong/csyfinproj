"use client";

import {
  Children,
  isValidElement,
  useId,
  useRef,
  useState,
  type ChangeEventHandler,
  type ComponentProps,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import SelectList from "@/components/SelectList";
import { inputClass } from "@/components/ui";
import type { Option } from "@/lib/options";

/** The <option>s among the children, as a native select finds them. */
function optionsOf(children: ReactNode): Option[] {
  return Children.toArray(children).flatMap((child) => {
    if (!isValidElement<ComponentProps<"option">>(child)) return [];
    const { value, disabled, children: inside } = child.props;
    if (child.type !== "option") return optionsOf(inside);
    const text = Children.toArray(inside).join("");
    return [{ value: String(value ?? text), text, disabled: !!disabled }];
  });
}

interface SelectProps {
  id?: string;
  "aria-label"?: string;
  value: string | number;
  onChange: ChangeEventHandler<HTMLSelectElement>;
  required?: boolean;
  disabled?: boolean;
  /** Look of the field itself, when not that of every other box */
  className?: string;
  /** <option>s, as in a native select */
  children: ReactNode;
}

/**
 * A select box whose list can be searched by typing, the same on every device. It is
 * written like a native select. That one is still there, out of sight behind the field:
 * it gives the field its size, checks `required` and sends the change to the page.
 */
export default function Select({ id, "aria-label": label, className = inputClass, children, ...rest }: SelectProps) {
  const ownId = useId();
  const fieldId = id ?? ownId;
  const listId = `${fieldId}-list`;
  // Where the field stood when the list was opened, and the letter that opened it
  const [opened, setOpened] = useState<{ field: DOMRect; typed: string } | null>(null);
  const field = useRef<HTMLButtonElement>(null);
  const native = useRef<HTMLSelectElement>(null);

  const options = optionsOf(children);
  const value = String(rest.value);

  function open(typed = "") {
    setOpened({ field: field.current!.getBoundingClientRect(), typed });
  }

  function close() {
    setOpened(null);
    field.current?.focus({ preventScroll: true });
  }

  function choose(next: string) {
    close();
    if (next === value) return;
    native.current!.value = next;
    native.current!.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function handleKeyDown(e: KeyboardEvent) {
    const arrow = e.key === "ArrowDown" || e.key === "ArrowUp";
    const letter = e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!arrow && !letter) return;
    e.preventDefault();
    open(letter ? e.key : "");
  }

  return (
    <span className="grid min-w-0 grid-cols-[minmax(0,1fr)]">
      <button
        ref={field}
        id={fieldId}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={!!opened}
        aria-controls={opened ? listId : undefined}
        aria-required={rest.required}
        disabled={rest.disabled}
        onClick={() => open()}
        onKeyDown={handleKeyDown}
        className={`${className} relative col-start-1 row-start-1 truncate pr-8 text-left disabled:cursor-not-allowed disabled:bg-gray-50 disabled:text-gray-600`}
      >
        {options.find((o) => o.value === value)?.text ?? "เลือก…"}
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.75}
          className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400"
          aria-hidden="true"
        >
          <path d="m5.5 8 4.5 4.5L14.5 8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <select
        {...rest}
        ref={native}
        tabIndex={-1}
        aria-hidden="true"
        onFocus={() => field.current?.focus()}
        className={`${className} pointer-events-none col-start-1 row-start-1 pr-8 opacity-0`}
      >
        {children}
      </select>
      {opened && (
        <SelectList
          id={listId}
          labelledBy={fieldId}
          options={options}
          value={value}
          field={opened.field}
          typed={opened.typed}
          onChoose={choose}
          onClose={close}
        />
      )}
    </span>
  );
}
