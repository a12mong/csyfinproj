import { useEffect, useState } from "react";

/**
 * True once the summary step has been on screen for a moment.
 *
 * On the last step the confirm button takes the exact place of "ถัดไป", so the
 * second tap of a double tap used to land on it and open the confirm dialog on
 * top of a summary nobody had seen yet. Keep the button disabled until this
 * turns true.
 */
export function useSummaryShown(onSummary: boolean, delayMs = 800): boolean {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!onSummary) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [onSummary, delayMs]);

  return onSummary && shown;
}
