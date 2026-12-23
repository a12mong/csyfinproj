"use client";

import { useEffect, useState } from "react";
import QRCode from "qrcode";

/** A QR code drawn in the browser: the text holds a link code and must not go to another website. */
export default function QrImage({ text, alt }: { text: string; alt: string }) {
  const [svg, setSvg] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    QRCode.toString(text, { type: "svg", margin: 1 })
      .then((result) => current && setSvg(result))
      .catch(() => current && setSvg(null));
    return () => {
      current = false;
    };
  }, [text]);

  if (!svg) return <div className="w-[150px] h-[150px] bg-white rounded-lg border border-gray-100" />;
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`}
      alt={alt}
      className="w-[150px] h-[150px] bg-white rounded-lg shadow-sm border border-gray-100"
    />
  );
}
