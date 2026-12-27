import { Button } from "./Button";

/** Below a list: which page it is, and the way to the others. Nothing when one page is all */
export function Pager({
  page,
  pageSize,
  total,
  unit = "รายการ",
  disabled = false,
  inCard = false,
  onChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  /** What the list counts */
  unit?: string;
  disabled?: boolean;
  /** At the foot of the box that holds the list */
  inCard?: boolean;
  onChange: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (pages <= 1) return null;
  return (
    <div className={`flex items-center justify-between text-xs text-gray-500 ${inCard ? "border-t border-gray-100 bg-gray-50 px-5 py-3" : "mt-4"}`}>
      <span>
        หน้า {page} จาก {pages} · {total} {unit}
      </span>
      <div className="flex gap-2">
        <Button size="sm" disabled={disabled || page <= 1} onClick={() => onChange(page - 1)}>
          ก่อนหน้า
        </Button>
        <Button size="sm" disabled={disabled || page >= pages} onClick={() => onChange(page + 1)}>
          ถัดไป
        </Button>
      </div>
    </div>
  );
}
