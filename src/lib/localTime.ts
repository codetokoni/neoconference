// src/lib/localTime.ts
//
// A time as someone reads it, with its time zone written out.
//
// Pages are drawn on the server, which runs on UTC, so a bare
// toLocaleString() there gave UTC with nothing to say so: FALA2026's guests
// saw "9:00 AM", which was 11:00 in South Africa. Every time people read off
// a meeting page now names its zone — UTC as drawn, then the reader's own
// zone once the page is in their browser (src/components/LocalTime.tsx).

export type TimeStyle = "datetime" | "date";

/** "Fri 4 Dec, 05:00 GMT+2" in `timeZone`; "Fri 4 Dec 2026" for a date alone. */
export function formatInZone(at: number | string | Date, timeZone: string, style: TimeStyle = "datetime"): string {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  let zone = timeZone;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: zone });
  } catch {
    zone = "UTC";
  }
  const date = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(style === "date" || yearOf(d, zone) !== yearOf(new Date(), zone) ? { year: "numeric" } : {}),
  }).format(d);
  if (style === "date") return date.replace(/,/g, "");
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${date.replace(/,/g, "")}, ${clock} ${zoneName(d, zone)}`;
}

/** "UTC", "GMT+2", "WAT"…: the zone's short name at that moment. */
export function zoneName(d: Date, timeZone: string): string {
  if (timeZone === "UTC" || timeZone === "Etc/UTC") return "UTC";
  const part = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "short" })
    .formatToParts(d)
    .find((p) => p.type === "timeZoneName")?.value;
  return part || timeZone;
}

function yearOf(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, year: "numeric" }).format(d);
}

/** The reader's own zone in a browser; UTC where none can be read. */
export function viewerZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}
