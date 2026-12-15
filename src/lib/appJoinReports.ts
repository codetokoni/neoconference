// src/lib/appJoinReports.ts
//
// What the Android app saw while joining a meeting, one report per
// connection (app 1.2.27+). Asked for after 2026-12-14: in CE SA's meeting
// two in three app visits ended about 21 s after joining with the server's
// CONNECTION_TIMEOUT, on every phone and app version, and nothing on the
// server said why. The app now says: how long each step of the join took,
// whether its own event loop stalled (a stalled phone stops answering
// LiveKit's pings, and LiveKit gives up about 15 s later), its longest
// frames, what LiveKit told it (reconnecting, disconnected and why), and
// whether it went to the background.
//
//   neo:app-join-report:<YYYY-MM-DD>   list of JSON reports, newest first
//
// Kept 30 days, at most 5000 a day. Holds the account id, like the
// attendance journal it is read against, and nothing else about the person.

import { kv } from "@/lib/kv";
import { utcDayOf } from "@/lib/appVersionCounts";

export const JOIN_REPORT_MAX_PER_DAY = 5000;
const TTL_S = 30 * 24 * 60 * 60;
export const joinReportKey = (day: string) => `neo:app-join-report:${day}`;

export type AppJoinReport = {
  ts: number;
  userId: string;
  slug: string;
  client: string | null;
  outcome: string;
  rejoin: boolean;
  selective: boolean;
  /** Milliseconds from asking to join to each step. */
  steps: Record<string, number>;
  /** Milliseconds from asking to join to the report. */
  durationMs: number;
  peopleAtJoin: number | null;
  peopleAtEnd: number | null;
  tracksAtEnd: number | null;
  maxLagMs: number;
  maxLagAtMs: number | null;
  /** [at ms, stalled ms] for the first stalls of a second or more. */
  stalls: Array<[number, number]>;
  maxFrameMs: number;
  longFrames: number;
  /** [at ms, what] — LiveKit's and the app's own events, in order. */
  events: Array<[number, string]>;
};

const num = (v: unknown, max = 86_400_000): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v))) : null;
const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

function pairs<T>(v: unknown, max: number, second: (x: unknown) => T | null): Array<[number, T]> {
  if (!Array.isArray(v)) return [];
  const out: Array<[number, T]> = [];
  for (const item of v.slice(0, max)) {
    if (!Array.isArray(item)) continue;
    const at = num(item[0]);
    const what = second(item[1]);
    if (at !== null && what !== null) out.push([at, what]);
  }
  return out;
}

/**
 * The report as it will be kept, or null when it is not one. Everything
 * the phone sent is bounded: numbers clamped, strings and lists cut short,
 * unknown fields dropped.
 */
export function cleanJoinReport(body: unknown, userId: string, now = Date.now()): AppJoinReport | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const slug = str(b.slug, 100);
  const outcome = str(b.outcome, 80);
  if (!slug || !outcome) return null;
  const steps: Record<string, number> = {};
  if (b.steps && typeof b.steps === "object" && !Array.isArray(b.steps)) {
    for (const [k, v] of Object.entries(b.steps as Record<string, unknown>).slice(0, 12)) {
      const ms = num(v);
      if (/^[a-z]{1,20}$/.test(k) && ms !== null) steps[k] = ms;
    }
  }
  return {
    ts: now,
    userId,
    slug,
    client: str(b.client, 160),
    outcome,
    rejoin: b.rejoin === true,
    selective: b.selective === true,
    steps,
    durationMs: num(b.durationMs) ?? 0,
    peopleAtJoin: num(b.peopleAtJoin, 100_000),
    peopleAtEnd: num(b.peopleAtEnd, 100_000),
    tracksAtEnd: num(b.tracksAtEnd, 100_000),
    maxLagMs: num(b.maxLagMs) ?? 0,
    maxLagAtMs: num(b.maxLagAtMs),
    stalls: pairs(b.stalls, 8, (x) => num(x)),
    maxFrameMs: num(b.maxFrameMs) ?? 0,
    longFrames: num(b.longFrames, 100_000) ?? 0,
    events: pairs(b.events, 40, (x) => str(x, 60)),
  };
}

/** Keep a report under today's day. Never throws. */
export async function recordJoinReport(report: AppJoinReport): Promise<boolean> {
  const key = joinReportKey(utcDayOf(report.ts));
  try {
    await kv.lpush(key, JSON.stringify(report));
    await kv.ltrim(key, 0, JOIN_REPORT_MAX_PER_DAY - 1);
    await kv.expire(key, TTL_S);
    return true;
  } catch (e) {
    console.error("[join-report] could not keep it:", e);
    return false;
  }
}
