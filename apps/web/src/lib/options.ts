/** One choice of a select box */
export interface Option {
  value: string;
  text: string;
  disabled: boolean;
}

/** For comparing: "ำ" in either of its two spellings, 2,500 as 2500 */
const plain = (text: string) => text.normalize("NFKC").toLowerCase().replace(/,/g, "");

/** The options with every word of the query in them, in any order. */
export function searchOptions(options: Option[], query: string): Option[] {
  const words = plain(query).split(/\s+/);
  return options.filter(({ text }) => words.every((word) => plain(text).includes(word)));
}
