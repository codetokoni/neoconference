// src/lib/webConnReports.ts
//
// The meeting page's reports of each LiveKit reconnect (from 2026-12-15;
// src/lib/connectionReport.ts builds them), kept to work out why browsers in
// big meetings keep restarting their connection.
//
//   neo:web-conn-report:<YYYY-MM-DD>   list of JSON reports, newest first
//
// Kept 14 days, at most 8000 a day; a page sends at most 10. Holds the
// account id (like the attendance journal it is read against), the
// browser's user agent and what it says about its network — nothing else
// about the person.

import { kv } from "@/lib/kv";
import { utcDayOf } from "@/lib/appVersionCounts";

export const WEB_CONN_MAX_PER_DAY = 8000;
const TTL_S = 14 * 24 * 60 * 60;
export const webConnKey = (day: string) => `neo:web-conn-report:${day}`;

const num = (v: unknown, max = 86_400_000): number | null =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, Math.round(v * 100) / 100)) : null;
const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

function lines(v: unknown, max: number): Array<[number, string, string]> {
  if (!Array.isArray(v)) return [];
  const out: Array<[number, string, string]> = [];
  for (const item of v.slice(-max)) {
    if (!Array.isArray(item)) continue;
    const at = num(item[0]);
    const level = str(item[1], 8);
    const text = str(item[2], 240);
    if (at !== null && level && text) out.push([at, level, text]);
  }
  return out;
}

/** The report as it will be kept, or null when it is not one. */
export function cleanWebConnReport(body: unknown, userId: string, now = Date.now()) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  const slug = str(b.slug, 100);
  const outcome = str(b.outcome, 80);
  if (!slug || !outcome) return null;
  const kind = b.kind === "restart" || b.kind === "resume" ? b.kind : "unknown";
  const e = (b.env && typeof b.env === "object" ? b.env : {}) as Record<string, unknown>;
  const r = (b.room && typeof b.room === "object" ? b.room : {}) as Record<string, unknown>;
  return {
    ts: now,
    userId,
    slug,
    outcome,
    kind,
    sinceJoinMs: num(b.sinceJoinMs) ?? 0,
    episodeMs: num(b.episodeMs) ?? 0,
    reportsBefore: num(b.reportsBefore, 100) ?? 0,
    hidden: b.hidden === true,
    wentHidden: b.wentHidden === true,
    online: b.online !== false,
    maxLagBeforeMs: num(b.maxLagBeforeMs) ?? 0,
    maxLagMs: num(b.maxLagMs) ?? 0,
    longTasksBefore: num(b.longTasksBefore, 100_000) ?? 0,
    longTaskMsBefore: num(b.longTaskMsBefore) ?? 0,
    env: {
      ua: str(e.ua, 200),
      memoryGb: num(e.memoryGb, 1024),
      cores: num(e.cores, 1024),
      net: str(e.net, 40),
      downlinkMbps: num(e.downlinkMbps, 100_000),
      rttMs: num(e.rttMs, 100_000),
      saveData: e.saveData === true,
      screen: str(e.screen, 20),
    },
    room: {
      people: num(r.people, 100_000),
      tracks: num(r.tracks, 100_000),
      quality: str(r.quality, 20),
      selective: r.selective === true,
    },
    logs: lines(b.logs, 30),
    warns: lines(b.warns, 10),
  };
}

/** Keep a report under today's day. Never throws. */
export async function recordWebConnReport(report: NonNullable<ReturnType<typeof cleanWebConnReport>>): Promise<boolean> {
  const key = webConnKey(utcDayOf(report.ts));
  try {
    await kv.lpush(key, JSON.stringify(report));
    await kv.ltrim(key, 0, WEB_CONN_MAX_PER_DAY - 1);
    await kv.expire(key, TTL_S);
    return true;
  } catch (err) {
    console.error("[conn-report] could not keep it:", err);
    return false;
  }
}
