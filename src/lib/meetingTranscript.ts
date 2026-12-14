import { kv } from "@/lib/kv";
import type { TranscriptLine } from "@/lib/catchUp";

/**
 * The running transcript of a meeting, for "What did I miss?".
 *
 * A meeting's captions reach each browser straight from the LiveKit captions
 * agent; nothing on the server kept them. Participants' pages now send the
 * finished sentences here. Several pages send the same sentence, so each is
 * stored once under its caption segment id (first writer wins).
 *
 *   neo:meeting:tx:<room>   hash  segmentId → { s: speaker, t: text, ts }
 *                                 "__cut" → 1 once older sentences were dropped
 *
 * A meeting keeps up to MAX_SEGMENTS sentences, about a day of continuous
 * speaking (a 24-hour prayer chain). When a meeting reaches it, the oldest
 * PRUNE_SEGMENTS are dropped to make room, so a chain that never stops keeps
 * its latest day. The key lasts a day after the last new sentence.
 *
 * A hash that big is over what one Upstash reply may carry, so it is always
 * read in pieces (HSCAN), never with HGETALL.
 */

export const MAX_SEGMENTS = 25_000;
export const PRUNE_SEGMENTS = 2_500;
const SCAN_COUNT = 1_000;
const CUT_FIELD = "__cut";
const TTL_SECONDS = 24 * 60 * 60;

const txKey = (room: string) => `neo:meeting:tx:${room}`;

export interface IncomingSegment {
  id: string;
  speaker: string;
  text: string;
}

interface Stored {
  s: string;
  t: string;
  ts: number;
}

export function cleanRoom(raw: string | null | undefined): string {
  return String(raw ?? "").trim().replace(/[^a-zA-Z0-9._#:-]/g, "").slice(0, 128);
}

/** Store finished caption sentences; returns how many were new. */
export async function addSegments(room: string, segs: IncomingSegment[], now = Date.now()): Promise<number> {
  if (!room || !segs.length) return 0;
  const key = txKey(room);
  if ((await kv.hlen(key)) >= MAX_SEGMENTS) await dropOldest(room);
  let added = 0;
  for (const seg of segs.slice(0, 50)) {
    const id = String(seg.id ?? "").slice(0, 120);
    if (id.startsWith("__")) continue;
    const text = String(seg.text ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (!id || !text) continue;
    const value: Stored = { s: String(seg.speaker ?? "").trim().slice(0, 60), t: text, ts: now };
    added += Number(await kv.hsetnx(key, id, JSON.stringify(value)));
  }
  if (added) await kv.expire(key, TTL_SECONDS);
  return added;
}

/** Every stored sentence, oldest first, read in pieces; and whether older ones were dropped. */
async function readAll(room: string): Promise<{ rows: TranscriptRow[]; trimmed: boolean }> {
  const key = txKey(room);
  const rows: TranscriptRow[] = [];
  let trimmed = false;
  let cursor: string | number = 0;
  // Bounded, in case a cursor never comes back to 0.
  for (let pass = 0; pass < 1000; pass++) {
    const [next, flat] = (await kv.hscan(key, cursor, { count: SCAN_COUNT })) as [string | number, unknown[]];
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const id = String(flat[i]);
      if (id === CUT_FIELD) {
        trimmed = true;
        continue;
      }
      try {
        const v = flat[i + 1];
        const r = typeof v === "string" ? (JSON.parse(v) as Stored) : (v as Stored);
        if (r && typeof r.t === "string") rows.push({ id, speaker: r.s ?? "", text: r.t, ts: Number(r.ts) || 0 });
      } catch {
        /* a damaged entry is skipped, not the whole transcript */
      }
    }
    cursor = next;
    if (String(next) === "0") break;
  }
  rows.sort((a, b) => a.ts - b.ts);
  return { rows, trimmed };
}

/** Make room in a meeting at the cap: drop its oldest sentences. */
async function dropOldest(room: string): Promise<void> {
  const key = txKey(room);
  const { rows } = await readAll(room);
  const excess = rows.length - (MAX_SEGMENTS - PRUNE_SEGMENTS);
  if (excess <= 0) return;
  const ids = rows.slice(0, excess).map((r) => r.id);
  for (let i = 0; i < ids.length; i += 1000) await kv.hdel(key, ...ids.slice(i, i + 1000));
  await kv.hset(key, { [CUT_FIELD]: 1 });
}

/** The meeting's transcript as catch-up lines, oldest first. */
export async function meetingLines(room: string): Promise<TranscriptLine[]> {
  const { rows } = await readAll(room);
  return rows.map((r, i) => ({ seq: i + 1, ts: r.ts, text: r.speaker ? `${r.speaker}: ${r.text}` : r.text }));
}

/** One sentence of the transcript, for reading or copying it whole. */
export interface TranscriptRow {
  id: string;
  speaker: string;
  text: string;
  ts: number;
}

/**
 * The whole transcript, oldest first, with each sentence's id so a page can
 * add what it heard itself without repeating it; with `since`, only the
 * sentences stored after that time. `trimmed` once a long meeting has had its
 * oldest sentences dropped to make room.
 */
export async function meetingTranscript(room: string, since = 0): Promise<{ rows: TranscriptRow[]; trimmed: boolean }> {
  const { rows, trimmed } = await readAll(room);
  return { rows: since > 0 ? rows.filter((r) => r.ts > since) : rows, trimmed };
}
