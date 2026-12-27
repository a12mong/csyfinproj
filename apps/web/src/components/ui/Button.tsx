import { forwardRef, type ButtonHTMLAttributes } from "react";

const VARIANTS = {
  /** What the screen is for */
  primary: "border border-transparent bg-primary-600 text-white hover:bg-primary-700",
  /** Everything else */
  plain: "border border-gray-300 bg-white text-gray-700 hover:bg-gray-50",
  /** Approve: money or stock moves */
  success: "border border-transparent bg-green-600 text-white hover:bg-green-700",
  /** Says of something that it is right */
  successPlain: "border border-green-600 bg-white text-green-700 hover:bg-green-50",
  /** Can't be taken back */
  danger: "border border-transparent bg-red-600 text-white hover:bg-red-700",
  /** Asks first, then takes something back */
  dangerPlain: "border border-red-300 bg-white text-red-700 hover:bg-red-50",
  /** The next four read as a link in a text, a row or a card. Without a size they take that of the text around them */
  link: "text-primary-600 hover:text-primary-700 hover:underline",
  successLink: "text-green-700 hover:text-green-800 hover:underline",
  dangerLink: "text-red-600 hover:text-red-700 hover:underline",
  quietLink: "text-gray-500 hover:text-gray-700 hover:underline",
} as const;

const SIZES = {
  /** In a row, a card or a page's corner */
  sm: "px-3 py-1.5 text-xs",
  md: "px-4 py-2 text-sm",
  /** At the end of a form */
  lg: "px-5 py-2.5 text-sm",
} as const;

const LINK_SIZES = { sm: "text-xs", md: "text-sm", lg: "text-base" } as const;

export interface ButtonLook {
  variant?: keyof typeof VARIANTS;
  size?: keyof typeof SIZES;
  /** Where it stands: width, margins, order. Not how it looks */
  className?: string;
}

/** The look of a button for what isn't one: a Link, or the label of a file input. */
export function buttonClass({ variant = "plain", size, className = "" }: ButtonLook = {}): string {
  const box = /link$/i.test(variant) ? size && LINK_SIZES[size] : `justify-center rounded-lg ${SIZES[size ?? "md"]}`;
  return `inline-flex items-center gap-1.5 font-medium transition-colors disabled:opacity-50 ${box ?? ""} ${VARIANTS[variant]} ${className}`.trimEnd();
}

/** Every button of the app. Only type="submit" sends the form around it. */
export const Button = forwardRef<HTMLButtonElement, ButtonLook & ButtonHTMLAttributes<HTMLButtonElement>>(function Button(
  { variant, size, className, type = "button", ...props },
  ref
) {
  return <button ref={ref} type={type} {...props} className={buttonClass({ variant, size, className })} />;
});

/** A small square button with only a sign on it: ✕ ↑ ↓. `label` says what it does */
export function IconButton({ label, className = "", ...props }: { label: string } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label">) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      {...props}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 transition-colors hover:bg-gray-100 hover:text-gray-900 disabled:opacity-30 ${className}`.trimEnd()}
    />
  );
}
