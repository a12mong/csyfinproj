import { Button, Field, Input, Notice } from "@/components/ui";
import { formatPrice } from "@/lib/format";

/**
 * Tax that a finance company kept back from what it pays. Less money than agreed usually
 * means just that, so the difference can be put in with one press.
 */
export function WithheldTax({
  label,
  value,
  onChange,
  missing,
  than,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** How much less came in, when that can be the tax. 0 = nothing to say */
  missing: number;
  /** Less than what */
  than: string;
}) {
  return (
    <div className="space-y-2">
      <Field label={label}>
        <Input
          type="number"
          inputMode="decimal"
          min={0}
          step="0.01"
          value={value}
          placeholder="0"
          onChange={(e) => onChange(e.target.value)}
          className="text-right font-semibold tabular-nums"
        />
      </Field>
      {missing > 0 && (
        <Notice tone="warning" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <span>
            เข้าบัญชีน้อยกว่า{than} {formatPrice(missing)}
          </span>
          <Button variant="link" onClick={() => onChange(String(missing))}>
            ใส่เป็นภาษีหัก ณ ที่จ่าย
          </Button>
        </Notice>
      )}
    </div>
  );
}
