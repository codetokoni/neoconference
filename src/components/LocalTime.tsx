"use client";

// src/components/LocalTime.tsx
//
// A time on a page, always with its zone: UTC as the server draws it, the
// reader's own zone once it is in their browser (src/lib/localTime.ts).
// The first paint is the same on server and browser, so nothing mismatches.

import { useEffect, useState } from "react";
import { formatInZone, viewerZone, type TimeStyle } from "@/lib/localTime";

export default function LocalTime({ at, style = "datetime", fallback = "—" }: { at?: string | number | null; style?: TimeStyle; fallback?: string }) {
  const [zone, setZone] = useState("UTC");
  useEffect(() => setZone(viewerZone()), []);
  if (at === undefined || at === null || at === "") return <>{fallback}</>;
  const text = formatInZone(at, zone, style);
  if (!text) return <>{fallback}</>;
  return (
    <time dateTime={new Date(at).toISOString()} title={zone === "UTC" ? undefined : formatInZone(at, "UTC", style)}>
      {text}
    </time>
  );
}
