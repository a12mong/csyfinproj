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

/**
 * A stylesheet that works only inside `scope`, e.g. ".papers": for two kinds of
 * printed pages on one, whose rules would mix otherwise. Its rules for `body` go to
 * the scope itself. Page sizes and fonts can't be scoped and stay as they are.
 */
export function scopeCss(css: string, scope: string): string {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  let out = "";
  for (let at = 0; ; ) {
    const open = text.indexOf("{", at);
    if (open < 0) return out;
    let close = open;
    for (let depth = 1; depth > 0; ) {
      close += 1;
      if (close >= text.length) throw new Error("A rule of the stylesheet is not closed");
      if (text[close] === "{") depth += 1;
      if (text[close] === "}") depth -= 1;
    }
    const head = text.slice(at, open).trim();
    const body = text.slice(open + 1, close);
    if (/^@(media|supports)/.test(head)) out += `${head}{${scopeCss(body, scope)}}`;
    else if (head.startsWith("@")) out += `${head}{${body}}`;
    else out += `${head.split(",").map((s) => (s.trim() === "body" ? scope : `${scope} ${s.trim()}`)).join(",")}{${body}}`;
    at = close + 1;
  }
}
