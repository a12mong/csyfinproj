"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { codeFits, parseBikeCode, type BikeNumbers } from "@/lib/bike-code";
import { smallPhoto, toJpeg } from "@/lib/labelPhotos";

/**
 * Reads the barcode on a motorcycle's label with the phone's camera. Decoding
 * happens on the phone, with a file served from our own site: nothing is sent
 * anywhere, and it works in Safari, which has no barcode reader of its own.
 */

type ReadBarcodes = (typeof import("zxing-wasm/reader"))["readBarcodes"];
let reader: Promise<ReadBarcodes> | null = null;

function loadReader(): Promise<ReadBarcodes> {
  reader ??= import("zxing-wasm/reader")
    .then(({ prepareZXingModule, readBarcodes }) => {
      const wasm = new URL("zxing-wasm/reader/zxing_reader.wasm", import.meta.url).href;
      prepareZXingModule({
        overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasm : prefix + path) },
      });
      return readBarcodes;
    })
    .catch((err) => {
      reader = null; // try again next time, e.g. after the connection dropped
      throw err;
    });
  return reader;
}

/**
 * The barcode in a picture that says most about the bike: a frame number first,
 * then one that belongs to a bike on the list, then other short numbers. `other`:
 * a barcode of something else, when there is nothing better.
 */
async function findCode(picture: ImageData | Blob, bikes: BikeNumbers[]): Promise<{ text: string; other: boolean } | null> {
  const read = await loadReader();
  const found = await read(picture, { formats: ["Code39", "Code128", "QRCode", "DataMatrix"], tryHarder: true, maxNumberOfSymbols: 4 });
  const worth = (text: string) => {
    const code = parseBikeCode(text);
    if (code?.kind === "frame") return 3;
    if (bikes.some((bike) => codeFits(text, bike))) return 2;
    return code ? 1 : 0;
  };
  const [best] = found
    .filter((f) => f.text.trim())
    .map((f) => ({ text: f.text, worth: worth(f.text) }))
    .sort((a, b) => b.worth - a.worth);
  return best ? { text: best.text, other: best.worth === 0 } : null;
}

// ─── Sound ────────────────────────────────────────────────────────────────────

let audio: AudioContext | null = null;

/** Phones only allow sound that starts from a tap: call this in one. */
function unlockSound() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
  } catch {
    /* no sound on this device; the screen and vibration say the same */
  }
}

const TONES = { ok: [[880, 0.12]], warn: [[440, 0.15], [440, 0.15]], error: [[220, 0.4]] } as const;

/** Tell the person holding the phone what became of a scan without them having to look. */
export function signal(kind: keyof typeof TONES) {
  navigator.vibrate?.(kind === "ok" ? 80 : [120, 80, 120]);
  if (!audio || audio.state !== "running") return;
  let at = audio.currentTime;
  for (const [frequency, seconds] of TONES[kind]) {
    const tone = audio.createOscillator();
    const volume = audio.createGain();
    tone.frequency.value = frequency;
    volume.gain.value = 0.2;
    tone.connect(volume).connect(audio.destination);
    tone.start(at);
    tone.stop(at + seconds);
    at += seconds + 0.08;
  }
}

// ─── Camera ───────────────────────────────────────────────────────────────────

const READ_EVERY_MS = 120;
/** Someone holding the camera on a barcode for this long means that one */
const MEANT_MS = 2500;

function cameraProblem(err: unknown): string {
  const name = err instanceof Error ? err.name : "";
  if (name === "NotAllowedError") return "ยังไม่ได้อนุญาตให้ใช้กล้อง เปิดสิทธิ์กล้องของเว็บนี้ในตั้งค่าเบราว์เซอร์ แล้วลองใหม่";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "ไม่พบกล้องบนเครื่องนี้";
  if (name === "NotReadableError") return "กล้องถูกแอปอื่นใช้อยู่ ปิดแอปนั้นแล้วลองใหม่";
  return "เปิดกล้องไม่สำเร็จ ลองใหม่ หรือใช้ปุ่มถ่ายรูปป้าย";
}

export type TakePicture = () => Promise<Blob | null>;

interface Props {
  /** Bikes on the note, whose barcodes are looked for */
  bikes: BikeNumbers[];
  /**
   * Called once per code that was read. The next one is read after it resolves.
   * `picture` makes the picture it was read from; ask for it before resolving.
   */
  onCode: (text: string, picture: TakePicture) => Promise<void>;
  /** A barcode that says nothing about any bike */
  onOther: (text: string) => void;
}

export default function BikeScanner({ bikes, onCode, onOther }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [state, setState] = useState<"off" | "starting" | "on">("off");
  const [problem, setProblem] = useState<string | null>(null);
  const [torch, setTorch] = useState<boolean | null>(null); // null: this camera has none
  const [readingPhoto, setReadingPhoto] = useState(false);

  // The reading loop always uses the newest one without starting over
  const latest = useRef({ bikes, onCode, onOther });
  latest.current = { bikes, onCode, onOther };

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    setTorch(null);
    setState("off");
  }, []);
  useEffect(() => stop, [stop]);

  async function start() {
    unlockSound();
    setProblem(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setProblem("เบราว์เซอร์นี้เปิดกล้องในหน้าเว็บไม่ได้ เปิดหน้านี้ใน Safari หรือ Chrome หรือใช้ปุ่มถ่ายรูปป้าย");
      return;
    }
    setState("starting");
    try {
      const [opened] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        }),
        loadReader(),
      ]);
      stream.current = opened;
      const track = opened.getVideoTracks()[0];
      const abilities = (track?.getCapabilities?.() ?? {}) as { torch?: boolean };
      setTorch(abilities.torch ? false : null);
      setState("on");
    } catch (err) {
      stop();
      setProblem(cameraProblem(err));
    }
  }

  async function switchTorch() {
    const on = !torch;
    try {
      await stream.current?.getVideoTracks()[0]?.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      setTorch(on);
    } catch {
      setTorch(null);
    }
  }

  // Read what is on the screen over and over
  useEffect(() => {
    const player = video.current;
    if (state !== "on" || !player || !stream.current) return;
    player.srcObject = stream.current;
    void player.play().catch(() => undefined);

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d", { willReadFrequently: true });
    let ended = false;
    let before = "";
    /** A barcode of something else that stays in view; told once */
    let other = { text: "", since: 0, told: false };
    let timer: ReturnType<typeof setTimeout>;

    async function readOnce() {
      if (ended) return;
      if (context && player && player.videoWidth > 0 && !document.hidden) {
        // The box shows only the middle of the camera's picture. A label outside
        // it belongs to another bike.
        const { videoWidth, videoHeight, clientWidth, clientHeight } = player;
        const zoom = Math.max(clientWidth / videoWidth, clientHeight / videoHeight) || 1;
        const width = Math.min(videoWidth, clientWidth / zoom || videoWidth);
        const height = Math.min(videoHeight, clientHeight / zoom || videoHeight);
        const scale = Math.min(1, 1280 / width);
        canvas.width = Math.round(width * scale);
        canvas.height = Math.round(height * scale);
        context.drawImage(
          player,
          (videoWidth - width) / 2, (videoHeight - height) / 2, width, height,
          0, 0, canvas.width, canvas.height
        );
        const picture = context.getImageData(0, 0, canvas.width, canvas.height);
        const found = await findCode(picture, latest.current.bikes).catch(() => null);
        const text = found && !found.other ? found.text : "";
        // Code 39 has no check of its own: a code counts when two pictures agree on it
        if (text && text === before && !ended) {
          before = "";
          await latest.current.onCode(text, () => toJpeg(canvas));
        } else {
          before = text;
        }
        if (text) other = { text: "", since: 0, told: false };
        else if (found && found.text !== other.text) other = { text: found.text, since: Date.now(), told: false };
        else if (found && !other.told && Date.now() - other.since > MEANT_MS && !ended) {
          other.told = true;
          latest.current.onOther(found.text);
        }
      }
      if (!ended) timer = setTimeout(readOnce, READ_EVERY_MS);
    }
    timer = setTimeout(readOnce, READ_EVERY_MS);
    return () => {
      ended = true;
      clearTimeout(timer);
    };
  }, [state]);

  async function readPhoto(file: File) {
    unlockSound();
    setProblem(null);
    setReadingPhoto(true);
    try {
      const found = await findCode(file, latest.current.bikes);
      if (found?.other) latest.current.onOther(found.text);
      else if (found) await latest.current.onCode(found.text, () => smallPhoto(file));
      else {
        signal("error");
        setProblem("ไม่พบบาร์โค้ดในรูป ถ่ายป้ายให้ชัดและเต็มกรอบ แล้วลองใหม่");
      }
    } catch {
      setProblem("อ่านรูปไม่สำเร็จ ลองใหม่อีกครั้ง");
    } finally {
      setReadingPhoto(false);
    }
  }

  return (
    <div>
      {state === "on" ? (
        <div className="relative overflow-hidden rounded-xl bg-black">
          <video ref={video} muted playsInline autoPlay className="block h-56 w-full object-cover sm:h-64" />
          <div className="pointer-events-none absolute inset-x-6 inset-y-10 rounded-lg border-2 border-white/80" />
          <p className="absolute inset-x-0 bottom-2 text-center text-xs font-medium text-white">
            เล็งบาร์โค้ดบนป้ายรถให้อยู่ในกรอบ เลขตัวถังหรือเลขเครื่องก็ได้
          </p>
          <div className="absolute right-2 top-2 flex gap-2">
            {torch !== null && (
              <button
                type="button"
                onClick={switchTorch}
                className="rounded-lg bg-black/60 px-3 py-1.5 text-xs font-medium text-white"
              >
                {torch ? "ปิดไฟ" : "เปิดไฟ"}
              </button>
            )}
            <button type="button" onClick={stop} className="rounded-lg bg-black/60 px-3 py-1.5 text-xs font-medium text-white">
              ปิดกล้อง
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={start}
          disabled={state === "starting"}
          className="flex h-28 w-full flex-col items-center justify-center gap-1 rounded-xl bg-primary-600 text-white transition-colors hover:bg-primary-700 disabled:opacity-60"
        >
          <span className="text-base font-semibold">{state === "starting" ? "กำลังเปิดกล้อง…" : "เปิดกล้องสแกน"}</span>
          <span className="text-xs text-white/80">สแกนบาร์โค้ดบนป้ายของรถทีละคัน</span>
        </button>
      )}
      <label
        className={`mt-2 inline-block text-sm font-medium text-primary-600 ${
          readingPhoto ? "opacity-60" : "cursor-pointer hover:text-primary-700"
        }`}
      >
        {readingPhoto ? "กำลังอ่านรูป…" : "กล้องไม่ติด? ถ่ายรูปป้ายแทน"}
        <input
          type="file"
          accept="image/jpeg,image/png"
          capture="environment"
          className="hidden"
          disabled={readingPhoto}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void readPhoto(file);
          }}
        />
      </label>
      {problem && (
        <p role="alert" className="mt-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
          {problem}
        </p>
      )}
    </div>
  );
}
