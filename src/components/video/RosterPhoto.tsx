"use client";

import { useState } from "react";

/**
 * A person's roster photo (from a Word roster; src/lib/rosterPhotos.ts),
 * cropped to a square. Nothing at all when they have none, or it fails
 * to load, so the name beside it simply takes the room.
 */
export default function RosterPhoto({
  src,
  name,
  size,
  className = "",
}: {
  src?: string;
  name: string;
  /** Edge in pixels. */
  size: number;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- an authenticated API image, not a static asset
    <img
      src={src}
      alt={`Photo of ${name}`}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(src)}
      style={{ width: size, height: size }}
      className={"shrink-0 rounded-md border border-white/15 bg-white/[0.04] object-cover " + className}
    />
  );
}
