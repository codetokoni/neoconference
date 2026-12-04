// src/lib/voiceProfiles.ts
//
// Cloned speaker voices for meeting translation: who has one, the consent
// behind it, and the shared, capped generation of translated sentences.
//
//   neo:voice:profile:<userId>      VoiceProfile (JSON)
//   neo:voice:profiles              set of userIds with a profile
//   neo:voice:clip:<sha256>         a generated sentence (base64 MP3), 15 min
//   neo:voice:usage:<room>:<day>    characters spoken in that meeting that day
//   neo:voice:usage:month:<yyyy-mm> characters spoken across all meetings
//   neo:voice:natural:<lang>        the ready-made voice used for a language
//   neo:voice:natural-langs         set of languages with one kept
//
// A listener asks for one translated sentence in the speaker's voice. Every
// listener of that sentence in that language gets the same clip: it is made
// once (a lock stops a crowd making it twice) and kept for 15 minutes. A
// meeting has a daily character cap; past it, and whenever anything fails,
// the listener's page falls back to its own computer voice.
//
// A speaker without a cloned voice is spoken in a natural one, when an
// administrator has turned "natural_voice" on for the meeting's owner
// (src/lib/translationGate.ts): one of Cartesia's ready-made voices for the
// language, picked once and kept, so a meeting hears the same voice all
// through. Shared, capped and counted exactly as a cloned voice's sentences.

import { createHash } from "node:crypto";
import { kv } from "@/lib/kv";
import { CARTESIA_LANGUAGES, cartesiaConfigured, readyMadeVoice, speakInVoice } from "@/lib/cartesia";
import { translationAllowedFor } from "@/lib/translationGate";

export interface VoiceConsent {
  /** Who gave consent, as they named themselves. */
  by: string;
  /** When they gave it (ms), as recorded by the admin. */
  at: number;
  /** The words they agreed to. */
  statement: string;
}

export interface VoiceProfile {
  userId: string;
  /** How the speaker is shown, e.g. "Pastor Chris". */
  name: string;
  voiceId: string;
  /** The language of the recording the voice was made from. */
  sampleLanguage: string;
  enabled: boolean;
  consent: VoiceConsent;
  createdAt: number;
  createdBy: string;
}

export const CLIP_TTL_SECONDS = 15 * 60;
export const MAX_SENTENCE_CHARS = 500;

const profileKey = (userId: string) => `neo:voice:profile:${userId}`;
const PROFILES = "neo:voice:profiles";
const clipKey = (hash: string) => `neo:voice:clip:${hash}`;
const lockKey = (hash: string) => `neo:voice:lock:${hash}`;
const dayKey = (room: string, day: string) => `neo:voice:usage:${room}:${day}`;
const monthKey = (month: string) => `neo:voice:usage:month:${month}`;
const naturalKey = (lang: string) => `neo:voice:natural:${lang}`;
const NATURAL_LANGS = "neo:voice:natural-langs";
/** How long a language's natural voice is kept before it is looked up again. */
export const NATURAL_KEEP_SECONDS = 30 * 24 * 60 * 60;

export function dailyCharCap(): number {
  const n = Number(process.env.VOICE_ROOM_DAILY_CHARS);
  return Number.isFinite(n) && n > 0 ? n : 600_000;
}

function parse<T>(raw: unknown): T | null {
  if (!raw) return null;
  return (typeof raw === "string" ? JSON.parse(raw) : raw) as T;
}

export async function getVoiceProfile(userId: string): Promise<VoiceProfile | null> {
  return parse<VoiceProfile>(await kv.get(profileKey(userId)));
}

export async function listVoiceProfiles(): Promise<VoiceProfile[]> {
  const ids = ((await kv.smembers(PROFILES)) ?? []) as string[];
  const all = await Promise.all(ids.map(getVoiceProfile));
  return all.filter((p): p is VoiceProfile => Boolean(p)).sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveVoiceProfile(p: VoiceProfile): Promise<void> {
  await kv.set(profileKey(p.userId), JSON.stringify(p));
  await kv.sadd(PROFILES, p.userId);
}

export async function removeVoiceProfile(userId: string): Promise<void> {
  await kv.del(profileKey(userId));
  await kv.srem(PROFILES, userId);
}

/** The NeoConference user behind a LiveKit identity ("<clerkUserId>#<nonce>"). */
export function userIdOfIdentity(identity: string): string {
  return String(identity ?? "").split("#")[0].trim();
}

/** Whose voice a clip is in: the speaker's own (cloned), or a natural one. */
export type VoiceKind = "own" | "natural";

export type SpeakResult =
  | { status: "ok"; mp3: Buffer; cached: boolean; kind: VoiceKind }
  | { status: "no_voice" | "language" | "capped" | "not_configured" | "busy" | "failed" };

function today(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * One translated sentence in the speaker's cloned voice. The clip is shared
 * by everyone asking for the same voice, language and words.
 */
export async function voiceClip(input: {
  room: string;
  identity: string;
  lang: string;
  text: string;
  now?: number;
}): Promise<SpeakResult> {
  const now = input.now ?? Date.now();
  const text = input.text.replace(/\s+/g, " ").trim().slice(0, MAX_SENTENCE_CHARS);
  const lang = input.lang.toLowerCase();
  if (!text) return { status: "failed" };
  if (!CARTESIA_LANGUAGES.has(lang)) return { status: "language" };

  const profile = await getVoiceProfile(userIdOfIdentity(input.identity));
  let voiceId: string;
  let kind: VoiceKind;
  if (profile && profile.enabled) {
    if (!cartesiaConfigured()) return { status: "not_configured" };
    voiceId = profile.voiceId;
    kind = "own";
  } else {
    // No voice of their own: a natural one, where the meeting's owner has it.
    if (!(await translationAllowedFor(input.room, now)).naturalVoice) return { status: "no_voice" };
    if (!cartesiaConfigured()) return { status: "not_configured" };
    const natural = await naturalVoiceFor(lang, now);
    // None for this language: this speaker's sentences go to the computer
    // voice, while a speaker with a voice of their own is still heard in it.
    if (natural.status !== "ok") return { status: natural.status === "language" ? "no_voice" : "failed" };
    voiceId = natural.voice.id;
    kind = "natural";
  }

  const hash = createHash("sha256").update(`${voiceId}\n${lang}\n${text}`).digest("hex");
  const hit = await kv.get<string>(clipKey(hash));
  if (hit) return { status: "ok", mp3: Buffer.from(hit, "base64"), cached: true, kind };

  // Someone else is making this very clip: wait for it rather than pay twice.
  const won = await kv.set(lockKey(hash), 1, { nx: true, ex: 20 });
  if (!won) {
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const later = await kv.get<string>(clipKey(hash));
      if (later) return { status: "ok", mp3: Buffer.from(later, "base64"), cached: true, kind };
    }
    return { status: "busy" };
  }

  try {
    const used = Number((await kv.get(dayKey(input.room, today(now)))) ?? 0);
    if (used + text.length > dailyCharCap()) return { status: "capped" };

    const r = await speakInVoice(text, voiceId, lang);
    if (!r.ok) {
      console.warn("[voice] cartesia speak failed", kind, r.status, r.detail);
      return { status: "failed" };
    }
    const mp3 = Buffer.from(r.value);
    await kv.set(clipKey(hash), mp3.toString("base64"), { ex: CLIP_TTL_SECONDS });
    await kv.incrby(dayKey(input.room, today(now)), text.length);
    await kv.expire(dayKey(input.room, today(now)), 3 * 24 * 60 * 60);
    await kv.incrby(monthKey(today(now).slice(0, 7)), text.length);
    return { status: "ok", mp3, cached: false, kind };
  } finally {
    await kv.del(lockKey(hash)).catch(() => {});
  }
}

export async function monthlyChars(month: string): Promise<number> {
  return Number((await kv.get(monthKey(month))) ?? 0);
}

export type NaturalVoice = { id: string; name: string };

// Kept here too, so a meeting does not ask the store for every sentence; a
// failure to look one up is kept a minute, so Cartesia is not asked again for
// every sentence while it is down.
const naturalHere = new Map<string, { voice: NaturalVoice | null; failed: boolean; until: number }>();

/** Test hook: forget the natural voices this instance holds. */
export function __clearNaturalVoices(): void {
  naturalHere.clear();
}

/** CARTESIA_NATURAL_VOICES="fr=<voice id>,es=<voice id>": an administrator's own choice. */
function chosenNaturalVoice(lang: string): NaturalVoice | null {
  for (const part of (process.env.CARTESIA_NATURAL_VOICES ?? "").split(",")) {
    const [l, id] = part.split("=").map((x) => x.trim());
    if (l && id && l.toLowerCase() === lang) return { id, name: "CARTESIA_NATURAL_VOICES" };
  }
  return null;
}

/**
 * The natural voice for a language: the administrator's choice, else the one
 * picked before (kept NATURAL_KEEP_SECONDS), else one picked from Cartesia's
 * ready-made voices now. "language" when Cartesia has none for it.
 */
export async function naturalVoiceFor(
  lang: string,
  now: number = Date.now(),
): Promise<{ status: "ok"; voice: NaturalVoice } | { status: "language" | "failed" }> {
  const chosen = chosenNaturalVoice(lang);
  if (chosen) return { status: "ok", voice: chosen };

  const here = naturalHere.get(lang);
  if (here && now < here.until) {
    if (here.failed) return { status: "failed" };
    return here.voice ? { status: "ok", voice: here.voice } : { status: "language" };
  }

  const read = async () => parse<{ voice: NaturalVoice | null }>(await kv.get(naturalKey(lang)));
  let kept = await read().catch(() => null);
  if (!kept) {
    const r = await readyMadeVoice(lang);
    if (!r.ok) {
      console.warn("[voice] cartesia voices failed", lang, r.status, r.detail);
      naturalHere.set(lang, { voice: null, failed: true, until: now + 60_000 });
      return { status: "failed" };
    }
    // Two instances picking at once agree on the first one kept.
    await kv.set(naturalKey(lang), JSON.stringify({ voice: r.value }), { nx: true, ex: NATURAL_KEEP_SECONDS }).catch(() => null);
    await kv.sadd(NATURAL_LANGS, lang).catch(() => null);
    kept = (await read().catch(() => null)) ?? { voice: r.value };
  }
  naturalHere.set(lang, { voice: kept.voice, failed: false, until: now + 10 * 60_000 });
  return kept.voice ? { status: "ok", voice: kept.voice } : { status: "language" };
}

/** The natural voices in use, by language, for the admin page. */
export async function naturalVoicesInUse(): Promise<Record<string, NaturalVoice | null>> {
  const langs = ((await kv.smembers(NATURAL_LANGS)) ?? []) as string[];
  const out: Record<string, NaturalVoice | null> = {};
  for (const lang of langs.sort()) {
    const v = parse<{ voice: NaturalVoice | null }>(await kv.get(naturalKey(lang)));
    if (v) out[lang] = v.voice;
  }
  return out;
}
