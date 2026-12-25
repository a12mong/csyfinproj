/** Days covered, both inclusive, YYYY-MM-DD */
export interface Period {
  from: string;
  to: string;
}

export interface ReportInfo {
  key: string;
  name: string;
  description: string;
  /** What days are picked for it on its own */
  period: "range" | "until" | "month" | "day";
}

export interface ReportSet {
  id: string;
  name: string;
  period: "day" | "month";
  /** Report keys in printing order */
  reports: string[];
}

export interface ReportColumn {
  label: string;
  align?: "left" | "right" | "center";
  group?: string;
}

/** Every figure arrives as text, exactly as it prints. */
export type ReportRow =
  | { kind: "line"; cells: string[] }
  | { kind: "group"; text: string }
  | { kind: "total"; label: string; cells: string[] };

export interface ReportSheet {
  title: string;
  /** Its short name among the sheets of the same report */
  tab?: string;
  period: string;
  heading?: string[];
  columns: ReportColumn[];
  rows: ReportRow[];
  empty: string;
  summary?: Array<{ label: string; value: string }>;
  footnotes?: string[];
}

export interface Report {
  key: string;
  title: string;
  sheets: ReportSheet[];
  checks: string[];
}
