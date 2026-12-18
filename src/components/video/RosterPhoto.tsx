"use client";

import { useState } from "react";

/**
 * A person's roster photo (from a Word roster; src/lib/rosterPhotos.ts),
 * cropped to a square, or with `fill` covering the box it sits in (a
 * camera-board tile with no video). Nothing at all when they have none,
 * or it fails to load, so what is beside or behind it simply shows.
 */
export default function RosterPhoto({
  src,
  name,
  size = 0,
  fill = false,
  className = "",
}: {
  src?: string;
  name: string;
  /** Edge in pixels; ignored with `fill`. */
  size?: number;
  /** Cover the nearest positioned box instead of a square of `size`. */
  fill?: boolean;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) return null;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- an authenticated API image, not a static asset
    <img
      src={src}
      alt={`Photo of ${name}`}
      {...(fill ? {} : { width: size, height: size, style: { width: size, height: size } })}
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(src)}
      className={
        (fill
          ? "pointer-events-none absolute inset-0 h-full w-full object-cover "
          : "shrink-0 rounded-md border border-white/15 bg-white/[0.04] object-cover ") + className
      }
    />
  );
}
