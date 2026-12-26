"use client";

import { ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { BikeLike } from "@/lib/bike";
import type { FileApi } from "@/lib/bikeReceiving";
import { smallPhoto, type UnsentPhoto } from "@/lib/labelPhotos";
import { confirm } from "@/lib/swal";
import { BikeFields } from "./BikeFacts";

/** Opens the phone's camera and hands over the photo, made small. On a computer it asks for a file. */
export function TakePhoto({
  onPhoto,
  className,
  children,
  ...rest
}: {
  onPhoto: (picture: Promise<Blob>) => void;
  className: string;
  children: ReactNode;
  "aria-label"?: string;
}) {
  return (
    <label className={`relative cursor-pointer focus-within:ring-2 focus-within:ring-primary-500 ${className}`}>
      {children}
      <input
        type="file"
        accept="image/jpeg,image/png"
        capture="environment"
        className="sr-only"
        aria-label={rest["aria-label"]}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onPhoto(smallPhoto(file));
        }}
      />
    </label>
  );
}

interface Picture {
  key: string;
  url: string;
  /** Null: not on the server yet */
  id: string | null;
}

interface Props {
  bike: BikeLike;
  /** Kept with the bike */
  photos: FileApi[];
  /** Where the API sends a kept one from */
  urlOf: (photo: FileApi) => string;
  /** On their way */
  unsent?: UnsentPhoto[];
  /** Left out where they can't be deleted */
  onDelete?: (id: string) => Promise<unknown>;
  size?: string;
}

/** The label of a bike as a small picture, which opens large beside the bike's numbers. Nothing when there is none. */
export default function LabelPhotos({ bike, photos, urlOf, unsent = [], onDelete, size = "h-16 w-16" }: Props) {
  const [open, setOpen] = useState(false);
  const pictures: Picture[] = [
    ...photos.map((p) => ({ key: p.id, url: urlOf(p), id: p.id })),
    ...unsent.map((p) => ({ key: `unsent-${p.key}`, url: p.url, id: null })),
  ];
  const [first] = pictures;
  if (!first) return null;
  const failed = unsent.some((p) => p.failed);
  const frame = "chassisNumber" in bike ? bike.chassisNumber : bike.chassis_number;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={`ดูรูปป้าย คัน ${frame.slice(-6)}`}
        className={`relative block shrink-0 overflow-hidden rounded-lg border border-gray-200 bg-gray-100 ${size}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={first.url} alt="" loading="lazy" className="h-full w-full object-cover" />
        {(pictures.length > 1 || unsent.length > 0) && (
          <span
            className={`absolute inset-x-0 bottom-0 truncate px-1 text-center text-xs font-medium text-white ${
              failed ? "bg-red-600" : "bg-black/60"
            }`}
          >
            {failed ? "ยังไม่ส่ง" : unsent.length > 0 ? "กำลังส่ง" : `${pictures.length} รูป`}
          </span>
        )}
      </button>
      {open && <Viewer bike={bike} pictures={pictures} onDelete={onDelete} onClose={() => setOpen(false)} />}
    </>
  );
}

function Viewer({
  bike,
  pictures,
  onDelete,
  onClose,
}: {
  bike: BikeLike;
  pictures: Picture[];
  onDelete?: (id: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [at, setAt] = useState(0);
  const shown = pictures[Math.min(at, pictures.length - 1)]!;

  useEffect(() => {
    // Before the form below hears of it: Escape closes the picture and not the form
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector('.swal2-popup[aria-modal="true"]')) return;
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  async function remove(id: string) {
    const ok = await confirm({ title: "ลบรูปป้ายนี้?", text: "ลบแล้วเอากลับมาไม่ได้", confirmText: "ลบรูป", icon: "warning" });
    if (!ok) return;
    const last = pictures.length === 1;
    if ((await onDelete!(id)) && last) onClose();
  }

  const button = "rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50";
  // On the page itself: inside the form it could not cover the whole screen
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="รูปป้ายรถ"
      onClick={onClose}
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 sm:p-6"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex h-full w-full flex-col bg-white sm:h-auto sm:max-h-full sm:max-w-3xl sm:overflow-hidden sm:rounded-2xl"
      >
        <div className="flex min-h-0 flex-1 items-center justify-center bg-gray-900">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={shown.url} alt="ป้ายบาร์โค้ดของรถ" className="max-h-full max-w-full object-contain sm:max-h-[60vh]" />
        </div>
        <div className="space-y-3 px-4 py-4 sm:px-6">
          <BikeFields bike={bike} />
          <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
            {pictures.length > 1 && (
              <button type="button" onClick={() => setAt((at + 1) % pictures.length)} className={button}>
                รูปถัดไป ({Math.min(at, pictures.length - 1) + 1}/{pictures.length})
              </button>
            )}
            {onDelete && shown.id && (
              <button type="button" onClick={() => remove(shown.id!)} className="px-2 py-2 text-sm font-medium text-red-600 hover:text-red-700">
                ลบรูปนี้
              </button>
            )}
            <button type="button" autoFocus onClick={onClose} className={`${button} ml-auto`}>
              ปิด
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
