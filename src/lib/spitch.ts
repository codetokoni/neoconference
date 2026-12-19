// src/lib/spitch.ts
//
// Spitch (https://developers.spitch.app): natural voices for Nigerian
// languages, which Cartesia (src/lib/cartesia.ts) does not speak. Used for
// falf.tv's live captions read aloud in Igbo (src/lib/videoVoice.ts).
// POST https://api.spitch.app/v1/speech { text, voice, language, format }
// with `Authorization: Bearer <SPITCH_API_KEY>` (server only: Spitch's keys
// are not safe in a browser). Priced by the second of audio made.

const BASE = "https://api.spitch.app";

/** Spitch's own Igbo voices are Obinna, Ngozi, Amara and Ebuka. */
const DEFAULT_VOICES: Record<string, string> = { ig: "ngozi" };

export function spitchConfigured(): boolean {
  return Boolean(process.env.SPITCH_API_KEY?.trim());
}

/** SPITCH_VOICES="ig=obinna": an administrator's choice, else Spitch's Ngozi for Igbo. */
export function spitchVoiceFor(lang: string): string | null {
  for (const part of (process.env.SPITCH_VOICES ?? "").split(",")) {
    const [l, v] = part.split("=").map((x) => x.trim());
    if (l && v && l.toLowerCase() === lang) return v.toLowerCase();
  }
  return DEFAULT_VOICES[lang] ?? null;
}

export type SpitchResult = { ok: true; mp3: ArrayBuffer } | { ok: false; status: number; detail: string };

export async function spitchSpeak(text: string, voice: string, language: string): Promise<SpitchResult> {
  try {
    const res = await fetch(`${BASE}/v1/speech`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.SPITCH_API_KEY?.trim() ?? ""}`,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({ text, voice, language, format: "mp3", bitrate: "64k" }),
      // Never Next's Data Cache: every sentence is asked for once, on purpose.
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 300);
      return { ok: false, status: res.status, detail };
    }
    return { ok: true, mp3: await res.arrayBuffer() };
  } catch (e) {
    return { ok: false, status: 0, detail: e instanceof Error ? e.message : String(e) };
  }
}
