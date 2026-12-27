// Watches a camera for barcodes: looks at one picture after another and hands over
// each code with the very picture it was read from. By the time a code has been
// dealt with, the camera is usually on the next motorcycle, and a picture taken
// then would be kept with the wrong one.

const READ_EVERY_MS = 120;
/** Someone holding the camera on a barcode for this long means that one */
const MEANT_MS = 2500;

export interface Reading {
  text: string;
  /** A barcode of something else than a bike */
  other: boolean;
}

interface Watch<Picture> {
  /** What the camera sees now, as a copy that stays as it is. Null while there is nothing to see. */
  look: () => Picture | null;
  find: (picture: Picture) => Promise<Reading | null>;
  /** `picture`: the one the code was read from. The next picture is looked at after this resolves. */
  onCode: (text: string, picture: Picture) => Promise<void>;
  /** A barcode of something else that stays in view; told once */
  onOther: (text: string) => void;
}

/** Starts watching. Returns what stops it. */
export function watchLabels<Picture>({ look, find, onCode, onOther }: Watch<Picture>): () => void {
  let ended = false;
  let before = "";
  let other = { text: "", since: 0, told: false };
  let timer: ReturnType<typeof setTimeout>;

  async function readOnce() {
    if (ended) return;
    const picture = look();
    if (picture) {
      const found = await find(picture);
      const text = found && !found.other ? found.text : "";
      // Code 39 has no check of its own: a code counts when two pictures agree on it
      if (text && text === before && !ended) {
        before = "";
        await onCode(text, picture);
      } else {
        before = text;
      }
      if (text) other = { text: "", since: 0, told: false };
      else if (found && found.text !== other.text) other = { text: found.text, since: Date.now(), told: false };
      else if (found && !other.told && Date.now() - other.since > MEANT_MS && !ended) {
        other.told = true;
        onOther(found.text);
      }
    }
    if (!ended) timer = setTimeout(readOnce, READ_EVERY_MS);
  }
  timer = setTimeout(readOnce, READ_EVERY_MS);
  return () => {
    ended = true;
    clearTimeout(timer);
  };
}
