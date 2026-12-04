// src/lib/sharedTranslation.ts
//
// One translation per caption, per language, per meeting. Everyone in a
// meeting receives the same captions (one captions worker transcribes the
// room), and each listener asked /api/translate for every one of them: ten
// people listening in French paid DeepL ten times for each sentence, and
// would have spent Neo Translate's 100,000 characters a month within one
// meeting. Now the first listener's request translates it; the others are
// answered with that translation.
//
//   - Within one server instance, listeners asking at the same moment wait
//     on the same request (`local`).
//   - Across instances, the answer is kept in KV for SHARED_TTL_S, and a
//     short lock (SET NX) makes the others wait for it, up to WAIT_MS, rather
//     than all asking the provider at once. If it has not come by then, they
//     ask themselves: a listener is never left without a caption because
//     another request stalled.
//   - A failure is shared too, briefly (FAILURE_TTL_S): when the provider
//     says "slow down", every listener hearing it at once is what it meant.
//
// Kept by meeting, language, engine and the caption's text: never shared
// between meetings. The caption's text is not kept in the key (a hash).

import { createHash } from "node:crypto";
import { kv } from "@/lib/kv";
import { dayKey } from "@/lib/ops/util";

export const SHARED_TTL_S = 10 * 60;
export const FAILURE_TTL_S = 5;
const LOCK_MS = 8000;
const WAIT_MS = 4000;
const POLL_MS = 150;

/** One translation's answer, as the route sends it. */
export interface TranslationAnswer {
  status: number;
  body: Record<string, unknown>;
  retryAfter?: number | null;
}

export function sharedKey(q: { room: string; target: string; text: string; engine: string }): string {
  const h = createHash("sha256")
    .update([q.room.trim().toLowerCase(), q.target.trim().toLowerCase(), q.engine, q.text].join("\n"))
    .digest("base64url")
    .slice(0, 32);
  return `neo:tr:${h}`;
}

type Local = { promise: Promise<TranslationAnswer>; until: number };
const local = new Map<string, Local>();

/** Test hook: forget what this instance holds. */
export function __clearSharedTranslations(): void {
  local.clear();
}

function isAnswer(v: unknown): v is TranslationAnswer {
  return !!v && typeof v === "object" && typeof (v as TranslationAnswer).status === "number" && !!(v as TranslationAnswer).body;
}

async function stored(key: string): Promise<TranslationAnswer | null> {
  try {
    const v = await kv.get(key);
    const a = typeof v === "string" ? (JSON.parse(v) as unknown) : v;
    return isAnswer(a) ? a : null;
  } catch {
    return null;
  }
}

const ttlS = (a: TranslationAnswer) => (a.status === 200 ? SHARED_TTL_S : FAILURE_TTL_S);

/**
 * The caption's translation: kept, or being made by another listener's
 * request, or made now by `produce`. `shared` says it came from another
 * listener's request.
 */
export async function sharedTranslation(
  q: { room: string; target: string; text: string; engine: string },
  produce: () => Promise<TranslationAnswer>,
): Promise<TranslationAnswer & { shared: boolean }> {
  const key = sharedKey(q);
  const now = Date.now();
  const held = local.get(key);
  if (held && now < held.until) {
    const a = await held.promise;
    count(q.engine, true);
    return { ...a, shared: true };
  }

  let fromProvider = false;
  const promise = (async (): Promise<TranslationAnswer> => {
    const kept = await stored(key);
    if (kept) return kept;
    let mine = true;
    try {
      mine = (await kv.set(`${key}:lock`, "1", { nx: true, px: LOCK_MS })) === "OK";
    } catch {
      // No store: translate here.
    }
    if (!mine) {
      for (const until = Date.now() + WAIT_MS; Date.now() < until; ) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const ready = await stored(key);
        if (ready) return ready;
      }
    }
    fromProvider = true;
    const a = await produce();
    try {
      await kv.set(key, a, { ex: ttlS(a) });
    } catch {
      // The listeners after this one translate it again; nothing is lost.
    }
    return a;
  })();

  // While it is being made, others here wait on it; once made, it is kept
  // here as long as in the store.
  local.set(key, { promise, until: now + LOCK_MS });
  if (local.size > 5000) {
    for (const [k, v] of local) if (Date.now() >= v.until) local.delete(k);
  }
  let a: TranslationAnswer;
  try {
    a = await promise;
  } catch (e) {
    local.delete(key);
    throw e;
  }
  local.set(key, { promise, until: Date.now() + ttlS(a) * 1000 });
  count(q.engine, !fromProvider);
  return { ...a, shared: !fromProvider };
}

// How many captions were translated, and how many were answered from
// another listener's translation, per engine per day:
//   neo:ops:translate:n:<YYYY-MM-DD>  hash "<engine>:asked" | "<engine>:shared"
// Counted here and written now and then, not one Redis command per caption.
const pending = new Map<string, number>();
let lastFlush = Date.now();

function count(engine: string, shared: boolean): void {
  const f = `${engine}:${shared ? "shared" : "asked"}`;
  pending.set(f, (pending.get(f) ?? 0) + 1);
  let n = 0;
  for (const v of pending.values()) n += v;
  if (n >= 100 || Date.now() - lastFlush > 60_000) void flushTranslationCounts();
}

/** Write the counts kept so far. Never throws. */
export async function flushTranslationCounts(): Promise<void> {
  if (!pending.size) return;
  const batch = [...pending];
  pending.clear();
  lastFlush = Date.now();
  try {
    const key = `neo:ops:translate:n:${dayKey(Date.now())}`;
    for (const [f, n] of batch) await kv.hincrby(key, f, n);
    await kv.expire(key, 40 * 24 * 60 * 60);
  } catch (e) {
    console.warn("[translate] count failed", e instanceof Error ? e.message : e);
  }
}
