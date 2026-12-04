// src/lib/neoTranslate.ts
//
// Neo Translate (developers.neotranslate.org), tried in place of DeepL for
// the meetings of accounts an administrator has switched "neo_translate" on
// for (src/lib/translationGate.ts). Text only:
//
//   POST https://api.neotranslate.org/v1/translate   { text, to, from? }
//     -> { translation, from, to, early }
//   GET  https://api.neotranslate.org/v1/languages
//     -> { languages: [{ code, name, nativeName, rtl, early }] }
//   errors: { error: { status, message } }, Retry-After on 429 and 503
//
// The key (nt_live_…) is NEO_TRANSLATE_KEY and never leaves the server.
// Allowance: 100,000 characters per 30 days, 60 requests a minute and 4 at
// a time per key; so while it is tried, every call and every failure is
// counted (neo:ops:neotranslate:*) to see what a meeting costs.
//
// When it cannot translate a caption, DeepL does (src/app/api/translate/
// route.ts), and after "slow down", "down" or "wrong key" it is not asked
// again for a while (pauseNeo): every server instance goes straight to DeepL
// until the pause ends, rather than asking it once more for every caption.

import { kv } from "@/lib/kv";
import { dayKey, pushCapped, redact } from "@/lib/ops/util";

export const NEO_TRANSLATE_BASE = "https://api.neotranslate.org/v1";
const LANGUAGES_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 8000;

export type NeoResult =
  | { ok: true; translated: string; from: string | null; early: boolean }
  | { ok: false; status: number; message: string; retryAfter: number | null };

let offered: { at: number; codes: Set<string> } | null = null;

/** Test hook: forget the language list. */
export function __clearNeoLanguages(): void {
  offered = null;
}

/** The codes Neo Translate offers, fetched at most once a day. Null when it could not be read. */
export async function neoLanguages(key: string, now = Date.now()): Promise<Set<string> | null> {
  if (offered && now - offered.at < LANGUAGES_MS) return offered.codes;
  try {
    const res = await fetch(`${NEO_TRANSLATE_BASE}/languages`, {
      headers: { Authorization: `Bearer ${key}` },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { languages?: Array<{ code?: unknown }> };
    const codes = new Set(
      (json.languages ?? []).map((l) => (typeof l.code === "string" ? l.code.toLowerCase() : "")).filter(Boolean),
    );
    if (!codes.size) return null;
    offered = { at: now, codes };
    return codes;
  } catch {
    return null;
  }
}

/**
 * Our language code as Neo Translate names it: the same code, or its base
 * language ("pt-br" -> "pt") when only that is offered. Null when Neo
 * Translate does not offer it. Without the list, our code is sent as it is
 * and Neo Translate says if it is wrong.
 */
export function neoCode(ours: string, codes: Set<string> | null): string | null {
  const code = ours.trim().toLowerCase();
  if (!code) return null;
  if (!codes) return code;
  if (codes.has(code)) return code;
  const base = code.split("-")[0];
  return codes.has(base) ? base : null;
}

export async function neoTranslate(input: { key: string; text: string; to: string; from?: string }): Promise<NeoResult> {
  const from = input.from?.trim().toLowerCase().split("-")[0];
  let res: Response;
  try {
    res = await fetch(`${NEO_TRANSLATE_BASE}/translate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${input.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: input.text, to: input.to, ...(from && /^[a-z]{2,3}$/.test(from) ? { from } : {}) }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (e) {
    const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, status: timedOut ? 504 : 502, message: timedOut ? "Neo Translate did not answer in time." : "Neo Translate could not be reached.", retryAfter: null };
  }
  let json: Record<string, unknown> | null = null;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    // handled below
  }
  const retry = Number(res.headers.get("retry-after"));
  const retryAfter = Number.isFinite(retry) && retry > 0 ? retry : null;
  if (!res.ok) {
    const err = (json?.error ?? {}) as { message?: unknown };
    return {
      ok: false,
      status: res.status,
      message: typeof err.message === "string" && err.message ? err.message.slice(0, 300) : `Neo Translate answered ${res.status}.`,
      retryAfter,
    };
  }
  const translated = typeof json?.translation === "string" ? json.translation : "";
  if (!translated) return { ok: false, status: 502, message: "Neo Translate sent no translation.", retryAfter: null };
  return {
    ok: true,
    translated,
    from: typeof json?.from === "string" ? json.from : null,
    early: json?.early === true,
  };
}

const dayHash = (d: string) => `neo:ops:neotranslate:n:${d}`;
export const NEO_FAIL_KEY = "neo:ops:neotranslate:fail";

/**
 * Count one Neo Translate call: "ok", "failed:<status>" and "chars" (what it
 * charged, on success) per day, kept 40 days; and the last 50 failures.
 * Never throws: it runs inside the caption's request.
 */
export async function recordNeoCall(r: NeoResult, info: { room: string; to: string; chars: number }): Promise<void> {
  try {
    const now = Date.now();
    const key = dayHash(dayKey(now));
    if (r.ok) {
      await kv.hincrby(key, "ok", 1);
      await kv.hincrby(key, "chars", info.chars);
    } else {
      await kv.hincrby(key, `failed:${r.status}`, 1);
      await pushCapped(NEO_FAIL_KEY, { at: now, room: info.room.slice(0, 64), to: info.to, status: r.status, detail: redact(r.message) }, 50);
    }
    await kv.expire(key, 40 * 24 * 60 * 60);
  } catch (e) {
    console.warn("[neo-translate] count failed", e instanceof Error ? e.message : e);
  }
}

// How long Neo Translate is left alone after a failure that will not mend
// by the next caption: its own Retry-After for "slow down" (within limits),
// longer for a key it refuses, briefly when it is down.
const PAUSE_KEY = "neo:neotranslate:pause";
const PAUSE_MIN_MS = 5_000;
const PAUSE_MAX_MS = 60 * 60_000;
const PAUSE_READ_MS = 10_000;
let pausedUntil = 0;
let pauseReadAt = 0;

/** Test hook: forget the pause this instance knows of. */
export function __clearNeoPause(): void {
  pausedUntil = 0;
  pauseReadAt = 0;
}

/** How long a failure pauses Neo Translate, in ms; 0 for one that is about this caption only. */
export function pauseFor(status: number, retryAfter: number | null): number {
  if (status === 429) return Math.min(PAUSE_MAX_MS, Math.max(PAUSE_MIN_MS, (retryAfter ?? 60) * 1000));
  if (status === 401 || status === 403) return 10 * 60_000;
  if (status >= 500) return Math.min(PAUSE_MAX_MS, Math.max(PAUSE_MIN_MS, (retryAfter ?? 30) * 1000));
  return 0;
}

/** Leave Neo Translate alone for `ms`, on every instance. Never throws. */
export async function pauseNeo(ms: number, now = Date.now()): Promise<void> {
  if (ms <= 0) return;
  pausedUntil = Math.max(pausedUntil, now + ms);
  try {
    await kv.set(PAUSE_KEY, String(now + ms), { px: ms });
  } catch {
    // This instance still pauses.
  }
}

/** Whether Neo Translate is being left alone now (asks the store at most every 10 s). */
export async function neoPaused(now = Date.now()): Promise<boolean> {
  if (now < pausedUntil) return true;
  if (now - pauseReadAt < PAUSE_READ_MS) return false;
  pauseReadAt = now;
  try {
    const until = Number(await kv.get(PAUSE_KEY));
    if (Number.isFinite(until) && until > now) pausedUntil = until;
  } catch {
    // No store: ask Neo Translate.
  }
  return now < pausedUntil;
}

/** Count DeepL stepping in for Neo Translate, by what Neo Translate answered. Never throws. */
export async function recordNeoFallback(neoStatus: number): Promise<void> {
  try {
    const key = dayHash(dayKey(Date.now()));
    await kv.hincrby(key, `fallback:${neoStatus}`, 1);
    await kv.expire(key, 40 * 24 * 60 * 60);
  } catch (e) {
    console.warn("[neo-translate] count failed", e instanceof Error ? e.message : e);
  }
}
