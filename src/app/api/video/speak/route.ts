import { NextResponse } from "next/server";
import { cleanSentence, videoVoiceClip } from "@/lib/videoVoice";
import { hitRateLimit } from "@/lib/support/tickets";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/video/speak?lang=ig&text=<sentence>
 *
 * One live-caption sentence in a natural voice, as MP3, for pages where
 * nobody signs in: falf.tv's language menu (public/falf-tv/languages.js)
 * reads its Igbo captions aloud with it. Open to any site (the audio is no
 * secret) and kept by the CDN, since every viewer asks for the same
 * sentences. 204, with X-Voice-Status saying why, when there is no clip to
 * give (a language not offered, no Spitch key, the day's cap reached, or
 * Spitch failed); the page then reads the sentence with the browser's own
 * voice. What may be spent is capped in src/lib/videoVoice.ts.
 */
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Expose-Headers": "X-Voice-Status",
};

function none(status: string, code = 204, extra: Record<string, string> = {}) {
  return new NextResponse(null, {
    status: code,
    headers: { ...CORS, "X-Voice-Status": status, "Cache-Control": "no-store", ...extra },
  });
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const lang = (url.searchParams.get("lang") ?? "").trim().toLowerCase().slice(0, 12);
  const text = cleanSentence(url.searchParams.get("text") ?? "");
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(lang) || !text) return none("bad_request", 400);

  // Only a request the CDN has not answered gets here: a new sentence.
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown";
  const rl = await hitRateLimit(`videospeak:${ip}`, 90, 60);
  if (!rl.ok) return none("rate_limited", 429, { "Retry-After": String(rl.retryAfter) });

  const r = await videoVoiceClip({ lang, text });
  if (r.status !== "ok") return none(r.status);
  return new NextResponse(new Uint8Array(r.mp3), {
    status: 200,
    headers: {
      ...CORS,
      "Content-Type": "audio/mpeg",
      // The same words always make the same clip: keep it a day.
      "Cache-Control": "public, max-age=86400, s-maxage=86400",
      "X-Voice-Status": r.cached ? "cached" : "made",
    },
  });
}
