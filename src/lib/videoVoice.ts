// src/lib/videoVoice.ts
//
// Live captions read aloud in a natural voice, for pages with no sign-in:
// falf.tv's language menu (public/falf-tv/languages.js) asks
// /api/video/speak for each Igbo sentence it shows. Spitch makes the audio
// (src/lib/spitch.ts); everything else is here.
//
// Every viewer hears the same sentences, so each is made once and kept
// (KV, CLIP_TTL_SECONDS), and the route lets the CDN keep it too: a
// thousand viewers cost what one does. While one request makes a clip the
// others wait for it rather than pay again. Nobody signs in, so what may be
// spent is capped instead: VIDEO_VOICE_DAILY_CHARS a UTC day across all
// rooms (default 150,000 characters, about three hours of speech), and
// only the languages in VIDEO_VOICE_LANGS (default "ig"). Past the cap, or
// with no SPITCH_API_KEY, the page reads the sentence with the browser's
// own voice, as before.

import { createHash } from "node:crypto";
import { kv } from "@/lib/kv";
import { spitchConfigured, spitchSpeak, spitchVoiceFor } from "@/lib/spitch";

export const MAX_SENTENCE_CHARS = 400;
const CLIP_TTL_SECONDS = 24 * 60 * 60;
const DEFAULT_DAILY_CHARS = 150_000;

export type VideoVoiceStatus = "language" | "not_configured" | "capped" | "busy" | "failed";
export type VideoVoiceResult =
  | { status: "ok"; mp3: Buffer; cached: boolean; voice: string }
  | { status: VideoVoiceStatus };

const clipKey = (hash: string) => `videovoice:clip:${hash}`;
const lockKey = (hash: string) => `videovoice:lock:${hash}`;
const dayKey = (day: string) => `videovoice:chars:${day}`;
const today = (now: number) => new Date(now).toISOString().slice(0, 10);

export function videoVoiceLanguages(): Set<string> {
  const raw = process.env.VIDEO_VOICE_LANGS?.trim() || "ig";
  return new Set(raw.split(",").map((x) => x.trim().toLowerCase()).filter(Boolean));
}

function dailyCharCap(): number {
  const n = Number(process.env.VIDEO_VOICE_DAILY_CHARS);
  return Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_CHARS;
}

/** The sentence as it is spoken and kept: one line, at most MAX_SENTENCE_CHARS. */
export function cleanSentence(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_SENTENCE_CHARS);
}

export async function videoVoiceClip(input: { lang: string; text: string; now?: number }): Promise<VideoVoiceResult> {
  const now = input.now ?? Date.now();
  const lang = input.lang.toLowerCase();
  const text = cleanSentence(input.text);
  if (!text) return { status: "failed" };
  const voice = spitchVoiceFor(lang);
  if (!videoVoiceLanguages().has(lang) || !voice) return { status: "language" };
  if (!spitchConfigured()) return { status: "not_configured" };

  const hash = createHash("sha256").update(`spitch\n${voice}\n${lang}\n${text}`).digest("hex");
  const hit = await kv.get<string>(clipKey(hash));
  if (hit) return { status: "ok", mp3: Buffer.from(hit, "base64"), cached: true, voice };

  // Another viewer's request is making this very clip: wait for it.
  const won = await kv.set(lockKey(hash), 1, { nx: true, ex: 20 });
  if (!won) {
    for (let i = 0; i < 24; i++) {
      await new Promise((r) => setTimeout(r, 250));
      const later = await kv.get<string>(clipKey(hash));
      if (later) return { status: "ok", mp3: Buffer.from(later, "base64"), cached: true, voice };
    }
    return { status: "busy" };
  }

  try {
    const day = dayKey(today(now));
    const used = Number((await kv.get(day)) ?? 0);
    if (used + text.length > dailyCharCap()) return { status: "capped" };

    const r = await spitchSpeak(text, voice, lang);
    if (!r.ok) {
      console.warn("[videovoice] spitch speak failed", lang, r.status, r.detail);
      return { status: "failed" };
    }
    const mp3 = Buffer.from(r.mp3);
    await kv.set(clipKey(hash), mp3.toString("base64"), { ex: CLIP_TTL_SECONDS });
    await kv.incrby(day, text.length);
    await kv.expire(day, 3 * 24 * 60 * 60);
    return { status: "ok", mp3, cached: false, voice };
  } finally {
    await kv.del(lockKey(hash)).catch(() => {});
  }
}

/** Characters spoken on a UTC day ("2026-12-19"), for the record. */
export async function videoVoiceCharsOn(day: string): Promise<number> {
  return Number((await kv.get(dayKey(day))) ?? 0);
}
