const REJECTED = "[Rejected] ";
// Written by the system when the sale was made; the item already says this
const SYSTEM_NOTE = /^(Pending |Cash payment for )[^\n]*/;

/**
 * Splits the stored notes of a payment for the screen: what staff wrote, and
 * the reason for a rejection, which the API keeps as the last part.
 */
export function paymentNoteParts(notes: string | null | undefined): { note: string; reason: string } {
  const text = notes ?? "";
  const at = text.lastIndexOf(REJECTED);
  return {
    note: (at < 0 ? text : text.slice(0, at)).replace(SYSTEM_NOTE, "").trim(),
    reason: at < 0 ? "" : text.slice(at + REJECTED.length).trim(),
  };
}
