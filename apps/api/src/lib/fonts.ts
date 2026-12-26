import { createRequire } from "node:module";

// The print pages bring their own font, so that a paper looks the same and has the
// same lines on every computer and phone. text-lines.ts holds its widths.

const files = ["thai", "latin"].flatMap((script) =>
  [400, 700].map((weight) => ({ name: `sarabun-${script}-${weight}-normal.woff2`, script, weight }))
);
const RANGES: Record<string, string> = {
  thai: "U+E01-E3A, U+E3F-E5B",
  latin: "U+20-7E, U+A0-FF, U+2013-2014, U+2018-201A, U+201C-201E, U+2022, U+2026",
};

export const SARABUN_CSS = files
  .map(
    ({ name, script, weight }) =>
      `@font-face { font-family: 'Sarabun'; font-weight: ${weight}; font-display: block; src: url(/api/v1/static/fonts/${name}) format('woff2'); unicode-range: ${RANGES[script]}; }`
  )
  .join("\n  ");

/** Where the file of that name lies on the server, or null when there is none */
export function fontFile(name: string): string | null {
  if (!files.some((file) => file.name === name)) return null;
  return createRequire(import.meta.url).resolve(`@fontsource/sarabun/files/${name}`);
}
