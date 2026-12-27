import Link from "next/link";
import type { ReactNode } from "react";

/** The top of a page: where it is, its name, a line about it, and its buttons on the right */
export function PageHeader({
  title,
  badge,
  note,
  trail = [],
  here = title,
  className = "mb-6",
  children,
}: {
  title: ReactNode;
  /** Its status, right after the title */
  badge?: ReactNode;
  note?: ReactNode;
  /** The pages above this one, the first being the highest */
  trail?: Array<{ href: string; label: string }>;
  /** What this page is called after them, when not its title */
  here?: ReactNode;
  className?: string;
  /** Buttons */
  children?: ReactNode;
}) {
  return (
    <div className={`flex flex-wrap items-start justify-between gap-3 ${className}`}>
      <div className="min-w-0">
        {trail.length > 0 && (
          <nav aria-label="ตำแหน่งของหน้านี้" className="mb-1 flex flex-wrap items-center gap-2 text-sm text-gray-500">
            {trail.map((page) => (
              <span key={page.href} className="flex items-center gap-2">
                <Link href={page.href} className="transition-colors hover:text-primary-600">
                  {page.label}
                </Link>
                <span aria-hidden>/</span>
              </span>
            ))}
            <span className="font-medium text-gray-700">{here}</span>
          </nav>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold text-gray-900">{title}</h1>
          {badge}
        </div>
        {note && <p className="mt-1 text-sm text-gray-500">{note}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}

/** A white box. `title` gives it a grey head, with `action` at its right end */
export function Card({
  as: Tag = "section",
  title,
  action,
  className = "",
  children,
}: {
  /** "article" for one of many things that each stand alone, such as a bill */
  as?: "section" | "article";
  title?: ReactNode;
  action?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Tag className={`rounded-xl border border-gray-200 bg-white shadow-sm ${title ? "overflow-hidden" : ""} ${className}`.trimEnd()}>
      {title && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-100 bg-gray-50 px-5 py-3">
          <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
          {action}
        </div>
      )}
      {children}
    </Tag>
  );
}

/** Instead of a list, when there is nothing in it */
export function Empty({ children }: { children: ReactNode }) {
  return <Card className="px-5 py-12 text-center text-sm text-gray-400">{children}</Card>;
}
