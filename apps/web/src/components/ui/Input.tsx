import { forwardRef, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from "react";

const LOOK =
  "rounded-lg border text-sm placeholder-gray-400 focus:border-primary-500 focus:outline-none focus:ring-1 focus:ring-primary-500";
const PLAIN = "border-gray-300 bg-white";
const DISABLED = "disabled:bg-gray-50 disabled:text-gray-600";

/** As wide as its form. Select and DateInput look like this by themselves */
export const inputClass = `w-full px-3 py-2 ${LOOK} ${PLAIN} ${DISABLED}`;
/** Only as wide as it needs: for a Select, a date or a search box in a row of filters */
export const filterClass = `px-3 py-2 ${LOOK} ${PLAIN} ${DISABLED}`;

interface Look {
  /** Read from a photo and not sure, or still missing: look at this one */
  marked?: boolean;
  /** Doesn't agree with the rest */
  wrong?: boolean;
  /** Less air, for a form with many boxes in a row */
  dense?: boolean;
  /** Reads like text once it is disabled, for a form that also shows what was saved */
  textWhenDisabled?: boolean;
  /** Adds to the look: "font-mono", "text-right tabular-nums", "!w-28" */
  className?: string;
}

export function inputLook({ marked, wrong, dense, textWhenDisabled, className = "" }: Look): string {
  const colours = wrong ? "border-red-400 bg-red-50" : marked ? "border-amber-400 bg-amber-50" : PLAIN;
  const disabled = textWhenDisabled ? "disabled:border-transparent disabled:bg-transparent disabled:px-0 disabled:text-gray-900" : DISABLED;
  return `w-full ${dense ? "px-2.5 py-1.5" : "px-3 py-2"} ${LOOK} ${colours} ${disabled} ${className}`.trimEnd();
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & Look>(function Input(
  { marked, wrong, dense, textWhenDisabled, className, ...props },
  ref
) {
  return <input ref={ref} {...props} className={inputLook({ marked, wrong, dense, textWhenDisabled, className })} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & Look>(function Textarea(
  { marked, wrong, dense, textWhenDisabled, className, ...props },
  ref
) {
  return <textarea ref={ref} {...props} className={inputLook({ marked, wrong, dense, textWhenDisabled, className })} />;
});

/** The name above a box. `required` marks it with a star */
export function Label({ children, required, htmlFor, className = "" }: { children: ReactNode; required?: boolean; htmlFor?: string; className?: string }) {
  return (
    <label htmlFor={htmlFor} className={`mb-1 block text-sm font-medium text-gray-700 ${className}`.trimEnd()}>
      {children}
      {required && <span className="text-red-500"> *</span>}
    </label>
  );
}

/** A box together with its name, and a hint or what is wrong with it below */
export function Field({
  label,
  required,
  hint,
  error,
  className = "",
  children,
}: {
  label: ReactNode;
  required?: boolean;
  hint?: ReactNode;
  error?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <label className={`block ${className}`.trimEnd()}>
      <span className="mb-1 block text-xs font-medium text-gray-600">
        {label}
        {required && <span className="text-red-500"> *</span>}
      </span>
      {children}
      {error ? (
        <span className="mt-1 block text-xs text-red-600">{error}</span>
      ) : (
        hint && <span className="mt-1 block text-xs text-gray-500">{hint}</span>
      )}
    </label>
  );
}
