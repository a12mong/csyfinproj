import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "@/lib/api";
import { BikeApi, FileApi, messageOf, uploadFile } from "@/lib/bikeReceiving";
import { alertError } from "@/lib/swal";

// The pictures of a bike: its label, kept beside the number that was read from it,
// or the bike itself. They are sent behind the scanning, which never waits for them.

/** As many as the API keeps of one bike */
export const MAX_LABEL_PHOTOS = 4;

const MAX_SIDE = 1600;

const toJpeg = (canvas: HTMLCanvasElement) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.8));

/** On a canvas of its own: the camera's is drawn over all the time. Null when the phone can't: the scan counts without it. */
export async function pictureToJpeg(picture: ImageData): Promise<Blob | null> {
  try {
    const canvas = document.createElement("canvas");
    canvas.width = picture.width;
    canvas.height = picture.height;
    canvas.getContext("2d")!.putImageData(picture, 0, 0);
    return await toJpeg(canvas);
  } catch {
    return null;
  }
}

/** A photo from the phone's camera is several MB, too much for a weak connection. If it can't be made smaller it goes as it is. */
export async function smallPhoto(file: Blob): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
    return (await toJpeg(canvas)) ?? file;
  } catch {
    return file;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** A picture that the server doesn't have yet */
export interface UnsentPhoto {
  key: number;
  bikeId: string;
  /** Shows it from this phone's memory */
  url: string;
  failed: boolean;
}

export interface LabelPhotos {
  unsent: UnsentPhoto[];
  /** Whether there is a picture of it, sent or not */
  has: (bike: BikeApi) => boolean;
  /** `byHand`: someone pressed a button for it and wants to know when it can't be kept */
  add: (bikeId: string, picture: Promise<Blob | null>, byHand?: boolean) => void;
  /** Send the ones that failed again */
  retry: () => void;
  /** Forget the ones of a bike that was not received after all */
  drop: (bikeId: string) => void;
}

/** Waits before trying again, for a connection that comes and goes */
const RETRY_AFTER_MS = [2000, 8000];
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `onSent`: the note has a new picture */
export function useLabelPhotos(noteId: string | null, onSent: (noteId: string) => Promise<unknown>): LabelPhotos {
  const [unsent, setUnsent] = useState<UnsentPhoto[]>([]);
  // The same, for work that goes on between two renders and after the modal is closed
  const waiting = useRef<Array<UnsentPhoto & { picture: Blob; noteId: string; byHand: boolean }>>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const lastKey = useRef(0);
  const latest = useRef({ noteId, onSent });
  latest.current = { noteId, onSent };

  const show = useCallback(() => setUnsent(waiting.current.map(({ key, bikeId, url, failed }) => ({ key, bikeId, url, failed }))), []);

  const remove = useCallback(
    (gone: (photo: UnsentPhoto) => boolean) => {
      waiting.current.filter(gone).forEach((photo) => URL.revokeObjectURL(photo.url));
      waiting.current = waiting.current.filter((photo) => !gone(photo));
      show();
    },
    [show]
  );

  const send = useCallback(
    async (key: number) => {
      for (let attempt = 0; ; attempt++) {
        const photo = waiting.current.find((p) => p.key === key);
        if (!photo) return;
        try {
          await uploadFile<FileApi>(`/bike-receivings/${photo.noteId}/bikes/${photo.bikeId}/photos`, photo.picture);
          await latest.current.onSent(photo.noteId).catch(() => undefined);
          return remove((p) => p.key === key);
        } catch (err) {
          const status = err instanceof ApiError ? err.status : 0;
          // Its bike was taken off the list meanwhile, or the picture can't be opened: trying again won't help
          if (status === 400 || status === 404 || status === 409) {
            if (photo.byHand) alertError(messageOf(err, "เก็บรูปไม่สำเร็จ"));
            return remove((p) => p.key === key);
          }
          const pause = RETRY_AFTER_MS[attempt];
          if (pause === undefined) {
            photo.failed = true;
            return show();
          }
          await wait(pause);
        }
      }
    },
    [remove, show]
  );

  // One after another, so that a truckload of them leaves room for the scans
  const enqueue = useCallback(
    (key: number) => {
      queue.current = queue.current.then(() => send(key));
    },
    [send]
  );

  const add = useCallback(
    async (bikeId: string, taken: Promise<Blob | null>, byHand = false) => {
      const target = latest.current.noteId;
      const picture = await taken.catch(() => null);
      if (!picture || !target) return;
      const key = ++lastKey.current;
      waiting.current.push({ key, bikeId, url: URL.createObjectURL(picture), failed: false, picture, noteId: target, byHand });
      show();
      enqueue(key);
    },
    [enqueue, show]
  );

  const retry = useCallback(() => {
    for (const photo of waiting.current.filter((p) => p.failed)) {
      photo.failed = false;
      enqueue(photo.key);
    }
    show();
  }, [enqueue, show]);

  const drop = useCallback((bikeId: string) => remove((p) => p.bikeId === bikeId), [remove]);
  const has = useCallback(
    (bike: BikeApi) => bike.label_photos.length > 0 || waiting.current.some((p) => p.bikeId === bike.id),
    []
  );

  // Closing the note doesn't stop the ones on their way
  useEffect(() => () => waiting.current.filter((p) => p.failed).forEach((p) => URL.revokeObjectURL(p.url)), []);

  return { unsent, has, add, retry, drop };
}
