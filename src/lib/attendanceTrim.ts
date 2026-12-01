// src/lib/attendanceTrim.ts
//
// Attendance rows are kept 90 days (src/lib/attendance.ts). The list's own
// expiry only says that for a meeting that stops: it is renewed on every
// append, so a meeting that meets every week never expires and keeps every
// row it ever had. saregionalmeeting grows about 17,000 rows a week, twice
// a week, and was already past Upstash's 10 MB reply limit by 30 Nov 2026.
//
// Once a day this removes, from the front of each meeting's list, the rows
// older than ATTENDANCE_KEEP_DAYS. Rows are appended in time order, so the
// old ones are all at the front; it stops at the first row young enough to
// keep, so a row slightly out of order (a beacon racing a webhook) is kept
// rather than a newer one lost. Only the front is cut (LTRIM from an index
// counted from the head), so rows appended while it runs are not touched.

import { kv } from "@/lib/kv";
import { LIST_CHUNK } from "@/lib/kvList";

export const ATTENDANCE_KEEP_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;
const MATCH = "neo:attendance:*:events";
/** Lists whose first row is looked at together. */
const HEADS = 100;

/** A row's time, whether the client handed back the JSON or the object. */
function rowTs(row: unknown): number | null {
  try {
    const r = typeof row === "string" ? JSON.parse(row) : row;
    const ts = Number((r as { ts?: unknown } | null)?.ts);
    return Number.isFinite(ts) ? ts : null;
  } catch {
    return null;
  }
}

const isOld = (row: unknown, cutoff: number) => {
  const ts = rowTs(row);
  return ts !== null && ts < cutoff;
};

/**
 * Remove the rows before `cutoff` from the front of one list. Returns how
 * many went. A row without a readable time ends the run, like a young one.
 */
export async function trimAttendanceList(key: string, cutoff: number, chunk = LIST_CHUNK): Promise<number> {
  let old = 0;
  for (;;) {
    const part = ((await kv.lrange(key, old, old + chunk - 1)) ?? []) as unknown[];
    let i = 0;
    while (i < part.length && isOld(part[i], cutoff)) i++;
    old += i;
    if (i < part.length || part.length < chunk) break;
  }
  if (old === 0) return 0;
  // Still the last old row? If the list was rewritten meanwhile (a person's
  // erasure, src/lib/dataGov/util.ts), the count no longer fits: leave it
  // for tomorrow rather than cut a row that should stay.
  const [last] = ((await kv.lrange(key, old - 1, old - 1)) ?? []) as unknown[];
  if (!isOld(last, cutoff)) return 0;
  await kv.ltrim(key, old, -1);
  return old;
}

export interface TrimResult {
  lists: number;
  trimmed: number;
  rows: number;
  done: boolean;
}

/** Trim every meeting's attendance list, for up to `budgetMs`. */
export async function trimAttendance(opts: { now?: number; budgetMs?: number; clock?: () => number } = {}): Promise<TrimResult> {
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const budget = opts.budgetMs ?? 240_000;
  const cutoff = (opts.now ?? Date.now()) - ATTENDANCE_KEEP_DAYS * DAY_MS;
  const out: TrimResult = { lists: 0, trimmed: 0, rows: 0, done: false };
  let cursor = "0";
  do {
    if (clock() - started > budget) return out;
    const [next, keys] = (await kv.scan(cursor, { match: MATCH, count: 2000 })) as [string | number, string[]];
    cursor = String(next);
    out.lists += keys.length;
    for (let i = 0; i < keys.length; i += HEADS) {
      const batch = keys.slice(i, i + HEADS);
      const heads = await Promise.all(batch.map((k) => kv.lindex(k, 0)));
      for (let j = 0; j < batch.length; j++) {
        if (!isOld(heads[j], cutoff)) continue;
        const n = await trimAttendanceList(batch[j], cutoff);
        if (n > 0) {
          out.trimmed++;
          out.rows += n;
        }
      }
    }
  } while (cursor !== "0");
  out.done = true;
  console.log(`[attendance-trim] ${out.rows} rows older than ${ATTENDANCE_KEEP_DAYS} days removed from ${out.trimmed} of ${out.lists} lists`);
  return out;
}
