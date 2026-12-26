// Days as YYYY-MM-DD and months as YYYY-MM: how the API takes them. What people type
// and read is day/month/year (lib/format.ts, components/DateInput.tsx).

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** A month as YYYY-MM; `offset` months away from the given one. */
export function shiftMonth(month: string, offset: number): string {
  const [year, number] = month.split("-").map(Number) as [number, number];
  return isoDay(Date.UTC(year, number - 1 + offset, 1)).slice(0, 7);
}

export const shiftDay = (day: string, offset: number): string => isoDay(Date.parse(day) + offset * 86_400_000);

/** Every day of a month, and how many days of the week (from Sunday) come before its first. */
export function daysOf(month: string): { before: number; days: string[] } {
  const first = `${month}-01`;
  const length = (Date.parse(`${shiftMonth(month, 1)}-01`) - Date.parse(first)) / 86_400_000;
  return {
    before: new Date(first).getUTCDay(),
    days: Array.from({ length }, (_, i) => shiftDay(first, i)),
  };
}

const LENGTHS = [2, 2, 4];

/**
 * What stands in the field while a date is typed. A phone's number pad has no
 * slash, so 26122026 becomes 26/12/2026; a date typed with slashes stays as typed.
 */
export function tidyDate(typed: string): string {
  const text = typed.replace(/[๐-๙]/g, (digit) => String(digit.charCodeAt(0) - 0x0e50));
  const pasted = /^\s*(\d{4})-(\d{2})-(\d{2})\s*$/.exec(text);
  if (pasted) return `${pasted[3]}/${pasted[2]}/${pasted[1]}`;

  const parts = [""];
  for (const char of text) {
    const last = parts.length - 1;
    const full = parts[last]!.length === LENGTHS[last];
    if (/\d/.test(char)) {
      if (!full) parts[last] += char;
      else if (last < 2) parts.push(char);
    } else if (parts[last] && last < 2) {
      parts.push("");
    }
  }
  return parts.join("/");
}

/**
 * A typed date as YYYY-MM-DD, or null while it is not one. Years of the Buddhist era,
 * as on the shop's papers, become CE. A year of two digits counts once the field is
 * left (`finished`): 69 is พ.ศ. 2569 and 26 is ค.ศ. 2026, as in the import from Excel.
 */
export function readDate(text: string, finished = false): string | null {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(text);
  if (!parts) return null;
  const [, day, month, typedYear] = parts as unknown as [string, string, string, string];
  let year = Number(typedYear);
  if (typedYear.length === 2) {
    if (!finished) return null;
    year += year >= 40 ? 2500 : 2000;
  }
  if (year >= 2400) year -= 543;
  if (year < 1900 || year > 2100) return null;
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  const time = Date.parse(iso);
  // 2026-02-30 is refused, or rolls over to March
  return !Number.isNaN(time) && isoDay(time) === iso ? iso : null;
}
