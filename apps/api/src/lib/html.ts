const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Text for use inside HTML (content or a quoted attribute). Null and undefined become "". */
export function esc(value: unknown): string {
  return value == null ? "" : String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]!);
}

/**
 * Served at /api/v1/static/print.js for the print pages: the content security
 * policy blocks inline handlers, so `<button data-print>` works through this.
 * `<body data-print-now>` opens the print dialog by itself.
 */
export const PRINT_SCRIPT = `document.addEventListener("click", (e) => { if (e.target.closest("[data-print]")) window.print(); });
if (document.body?.hasAttribute("data-print-now")) window.addEventListener("load", () => document.fonts.ready.then(() => window.print()));
`;
