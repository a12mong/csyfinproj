import type { HTMLAttributes, ReactNode, ThHTMLAttributes } from "react";

/**
 * A table in a white box. The box scrolls sideways when the screen is too narrow for it.
 * It is positioned, so that what is placed in a cell scrolls with it and doesn't widen the page.
 */
export function TableCard({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <div className={`overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm ${className}`.trimEnd()}>
      <div className="relative overflow-x-auto">
        <table className="w-full text-sm">{children}</table>
      </div>
    </div>
  );
}

export const HeadRow = (props: HTMLAttributes<HTMLTableRowElement>) => <tr {...props} className="border-b border-gray-100 bg-gray-50" />;

const ALIGN = { left: "text-left", right: "text-right", center: "text-center" } as const;

/** The name of a column. Its cells have the same padding: px-5 py-3 */
export function Th({ align = "left", className = "", ...props }: Omit<ThHTMLAttributes<HTMLTableCellElement>, "align"> & { align?: keyof typeof ALIGN }) {
  return <th {...props} className={`px-5 py-3 font-medium text-gray-500 ${ALIGN[align]} ${className}`.trimEnd()} />;
}

/** Instead of rows, when there are none */
export function EmptyRow({ columns, children }: { columns: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={columns} className="px-5 py-12 text-center text-sm text-gray-400">
        {children}
      </td>
    </tr>
  );
}

/** Grey bars in the shape of the table while its rows are on their way */
export function LoadingRows({ columns, rows = 5 }: { columns: number; rows?: number }) {
  return (
    <>
      {Array.from({ length: rows }, (_, row) => (
        <tr key={row} className="border-b border-gray-50">
          {Array.from({ length: columns }, (_, column) => (
            <td key={column} className="px-5 py-3">
              <Skeleton className="h-4" />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

/** A grey bar where something is still loading. `className` gives its size */
export const Skeleton = ({ className = "h-4" }: { className?: string }) => <div className={`animate-pulse rounded bg-gray-100 ${className}`} />;
