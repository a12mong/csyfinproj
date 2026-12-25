import { useEffect, useState } from "react";
import { Segments } from "@/components/Tabs";

export type Channel = "cash" | "bank_transfer";

/** The slip counts only while the money is a transfer: it stays chosen when someone taps cash and back. */
export interface MoneyHow {
  channel: Channel;
  slip: File | null;
}
export const CASH: MoneyHow = { channel: "cash", slip: null };
export const slipOf = ({ channel, slip }: MoneyHow) => (channel === "bank_transfer" ? slip : null);
export const slipMissing = (how: MoneyHow) => how.channel === "bank_transfer" && !how.slip;

/** Cash or transfer, and the slip of a transfer. */
export function MoneyChannel({ label, value, onChange }: { label: string; value: MoneyHow; onChange: (value: MoneyHow) => void }) {
  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-gray-600">{label}</p>
      <Segments
        label={label}
        options={[
          { value: "cash", label: "เงินสด" },
          { value: "bank_transfer", label: "โอน" },
        ]}
        value={value.channel}
        onChange={(channel) => onChange({ ...value, channel })}
      />
      {value.channel === "bank_transfer" && (
        <SlipInput file={value.slip} onChange={(slip) => onChange({ ...value, slip })} />
      )}
    </div>
  );
}

export function SlipInput({
  file,
  onChange,
  label = "แนบสลิป",
}: {
  file: File | null;
  onChange: (file: File | null) => void;
  label?: string;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file?.type.startsWith("image/")) return setPreview(null);
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-dashed border-gray-300 bg-white px-3 py-2.5 text-sm hover:border-primary-400">
      {preview ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={preview} alt="ตัวอย่างสลิป" className="h-12 w-12 rounded border border-gray-200 object-cover" />
      ) : null}
      <span className="min-w-0 flex-1 truncate text-gray-600">{file ? file.name : label}</span>
      <span className="shrink-0 font-medium text-primary-600">{file ? "เปลี่ยน" : "เลือกรูป"}</span>
      <input
        type="file"
        accept="image/jpeg,image/png,application/pdf"
        aria-label={label}
        onChange={(e) => onChange(e.target.files?.[0] ?? file)}
        className="sr-only"
      />
    </label>
  );
}
