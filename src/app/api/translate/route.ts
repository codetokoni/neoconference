// src/app/api/translate/route.ts
//
// POST /api/translate
// Body: { text: string, targetLang: string, sourceLang?: string, room?: string }
// Response when the meeting's plan has no translation: 402 { error: "translation_needs_pro" }
// Response on success: 200 { translated: string, sourceLang?: string }
// Response on missing key: 503 { error: "translation_not_configured" }
// Response on bad input: 400 { error: string }
//
// Thin proxy to DeepL. Kept out of the browser so DEEPL_API_KEY never
// leaves the server. For a meeting whose owner an administrator has
// switched "neo_translate" on for, Neo Translate answers instead
// (src/lib/neoTranslate.ts, NEO_TRANSLATE_KEY); the response says which
// in `engine` ("deepl" | "neo"). When Neo Translate cannot (out of its
// allowance, down, a language it does not offer…), DeepL translates the
// caption instead: `engine: "deepl"` with `fallback: { from: "neo", status }`.
//
// Each caption is translated once per language per meeting, and shared by
// every listener of that meeting in that language (src/lib/sharedTranslation.ts);
// a response answered so carries `shared: true`. Called per-final-caption by the LiveTranslation
// client component (see src/components/LiveTranslation.tsx).
//
// Language codes come from src/lib/translationLanguages.ts (lower-case
// short tags — "en", "sw", "pt-br"). DeepL wants its own target codes
// ("EN-US", "SW", "PT-BR"). See toDeeplCode().
//
// No streaming — DeepL returns fast enough on short caption strings
// (~150-400ms) and streaming would add complexity without user-
// visible benefit for one-sentence utterances.

import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { deeplTarget } from "@/lib/translationLanguages";
import { activity } from "@/lib/activity";
import { translationAllowedFor, type TranslationEngine } from "@/lib/translationGate";
import { neoCode, neoLanguages, neoPaused, neoTranslate, pauseFor, pauseNeo, recordNeoCall, recordNeoFallback } from "@/lib/neoTranslate";
import { sharedTranslation, type TranslationAnswer } from "@/lib/sharedTranslation";
import { BRAND } from "@/lib/brand";
import { embedCaller } from "@/lib/partners/embedCaller";
import { hitRateLimit } from "@/lib/support/tickets";

// Who has translated without saying which meeting, logged once each per
// instance: an app sends one request per caption.
const noRoomLogged = new Set<string>();

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Every target DeepL has, one per language (src/lib/translationLanguages.ts).
// It used to be thirteen of them, and Hindi and Arabic were refused as
// unsupported long after DeepL added both.
function toDeeplCode(code: string): string | null {
  return deeplTarget(code);
}

interface Body {
  text?: unknown;
  targetLang?: unknown;
  sourceLang?: unknown;
  /** The meeting (its slug / LiveKit room): its owner's plan decides. */
  room?: unknown;
}

const bad = (code: string, status = 400) =>
  NextResponse.json({ error: code }, { status });

export async function POST(req: Request) {
  const { userId } = await auth();
  // A visitor in a partner's widget (/embed/zone) has no account: their
  // signed embed session stands in, for their own meeting only.
  const embed = userId ? null : await embedCaller(req);
  if (!userId && !embed) return bad("unauthenticated", 401);
  if (embed && !(await hitRateLimit(`translate:embed:${embed.identity}`, 120, 60)).ok) return bad("rate_limited", 429);

  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return bad("invalid_json");
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const targetShort = typeof body.targetLang === "string" ? body.targetLang : "";
  const sourceShort = typeof body.sourceLang === "string" ? body.sourceLang : "";
  if (!text) return bad("missing_text");

  // Hard cap per call — a single caption should never be longer than
  // this. Prevents abuse of the endpoint as a general translator.
  if (text.length > 2000) return bad("text_too_long");

  // Live translation is on the Pro plan and above, by the meeting owner's
  // plan (src/lib/translationGate.ts). The web room and app 1.2.5 say
  // which meeting; app 1.2.4 and older do not, and are let through (and
  // counted in the log) until they are replaced — refusing them would stop
  // translation in Pro meetings too.
  const room = typeof body.room === "string" ? body.room.trim().slice(0, 64) : "";
  if (embed && room !== embed.room) return bad("wrong_room", 403);
  let engine: TranslationEngine = "deepl";
  if (room) {
    const gate = await translationAllowedFor(room);
    engine = gate.engine;
    if (!gate.allowed) {
      return NextResponse.json(
        {
          error: "translation_needs_pro",
          message: `Live translation is on the Pro plan and above. The meeting's owner can upgrade at ${BRAND.domain}/pricing.`,
        },
        { status: 402 },
      );
    }
  } else if (userId && !noRoomLogged.has(userId)) {
    noRoomLogged.add(userId);
    console.info("[translate] no room given (older app)", JSON.stringify({ userId }));
  }

  // An administrator switched Neo Translate on for this meeting's owner: it
  // translates instead of DeepL. When it cannot, DeepL does, so listeners
  // keep their translation; only when neither can is Neo Translate's reason
  // shown.
  const translateNow = async (): Promise<TranslationAnswer> => {
    if (engine !== "neo") return answerOf(await viaDeepl({ text, targetShort, sourceShort }));
    const neo = await answerOf(await viaNeoTranslate({ text, targetShort, sourceShort, room }));
    if (neo.status === 200) return neo;
    const deepl = await answerOf(await viaDeepl({ text, targetShort, sourceShort }));
    if (deepl.status !== 200) return neo;
    const neoStatus = typeof neo.body.status === "number" ? neo.body.status : neo.status;
    await recordNeoFallback(neoStatus);
    return { ...deepl, body: { ...deepl.body, fallback: { from: "neo", status: neoStatus } } };
  };

  // Everyone in the meeting receives the same captions: the first listener
  // to ask has a caption translated, and the others in that language are
  // answered with it (src/lib/sharedTranslation.ts). An older app that names
  // no meeting is translated for itself.
  const answer = room
    ? await sharedTranslation({ room, target: targetShort, text, engine }, translateNow)
    : { ...(await translateNow()), shared: false };

  if (answer.status === 200) {
    await activity.record("translation.used", {
      userId,
      props: { target: targetShort.slice(0, 12), engine },
      oncePerHour: `${userId}|${targetShort}`,
    });
  }
  const res = NextResponse.json(answer.shared ? { ...answer.body, shared: true } : answer.body, { status: answer.status });
  if (answer.retryAfter) res.headers.set("Retry-After", String(answer.retryAfter));
  return res;
}

/** A provider's response, as kept and shared between listeners. */
async function answerOf(res: Response): Promise<TranslationAnswer> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // an empty body stays empty
  }
  const retry = Number(res.headers.get("retry-after"));
  return { status: res.status, body, retryAfter: Number.isFinite(retry) && retry > 0 ? retry : null };
}

async function viaDeepl({ text, targetShort, sourceShort }: { text: string; targetShort: string; sourceShort: string }) {
  const apiKey = process.env.DEEPL_API_KEY;
  if (!apiKey) return bad("translation_not_configured", 503);
  const target = toDeeplCode(targetShort);
  if (!target) return bad("target_not_supported");

  // DeepL's free tier uses api-free.deepl.com; paid tier uses api.deepl.com.
  // Free keys end in ":fx". Detect and route accordingly.
  const endpoint = apiKey.endsWith(":fx")
    ? "https://api-free.deepl.com/v2/translate"
    : "https://api.deepl.com/v2/translate";

  const params = new URLSearchParams();
  params.set("text", text);
  params.set("target_lang", target);
  if (sourceShort) {
    const src = sourceShort.trim().toLowerCase().split("-")[0].toUpperCase();
    // Only pass source_lang if it's a plausible 2-letter code — DeepL
    // rejects unknown codes, and auto-detection is fine when unsure.
    if (/^[A-Z]{2}$/.test(src)) params.set("source_lang", src);
  }

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `DeepL-Auth-Key ${apiKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: params.toString(),
      cache: "no-store",
    });
  } catch (e) {
    return NextResponse.json(
      { error: "network_error", detail: (e as Error).message },
      { status: 502 },
    );
  }

  if (!res.ok) {
    let detail = "";
    try {
      detail = await res.text();
    } catch {
      // ignore
    }
    return NextResponse.json(
      { error: "provider_error", status: res.status, detail: detail.slice(0, 500) },
      { status: 502 },
    );
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    return bad("provider_bad_response", 502);
  }
  const translations = (json as { translations?: Array<{ text?: string; detected_source_language?: string }> })
    ?.translations ?? [];
  const first = translations[0];
  const translated = typeof first?.text === "string" ? first.text : "";
  if (!translated) return bad("provider_empty_response", 502);

  return NextResponse.json({
    translated,
    sourceLang: first?.detected_source_language?.toLowerCase() || undefined,
    engine: "deepl",
  });
}

async function viaNeoTranslate(q: { text: string; targetShort: string; sourceShort: string; room: string }) {
  const key = process.env.NEO_TRANSLATE_KEY?.trim();
  if (!key) {
    return NextResponse.json(
      {
        error: "neo_translate_not_configured",
        engine: "neo",
        message: "Neo Translate is switched on for this meeting, but its key (NEO_TRANSLATE_KEY) is not set.",
      },
      { status: 503 },
    );
  }
  // Left alone for a while after "slow down", "down" or "wrong key": not
  // asked, and not counted as a call.
  if (await neoPaused()) {
    return NextResponse.json({ error: "neo_translate_paused", engine: "neo", status: 503, message: "Neo Translate is paused after a failure." }, { status: 503 });
  }
  const to = neoCode(q.targetShort, await neoLanguages(key));
  if (!to) return NextResponse.json({ error: "target_not_supported", engine: "neo", message: "Neo Translate does not offer this language." }, { status: 400 });

  const r = await neoTranslate({ key, text: q.text, to, from: q.sourceShort });
  await recordNeoCall(r, { room: q.room, to, chars: q.text.length });
  if (!r.ok) {
    console.warn("[translate] neo-translate failed", JSON.stringify({ room: q.room, to, status: r.status }));
    await pauseNeo(pauseFor(r.status, r.retryAfter));
    // 429 and 422 keep their meaning (slow down; that language is not
    // good enough yet); anything else is the provider failing, as DeepL's is.
    const res = NextResponse.json(
      { error: "neo_translate_failed", engine: "neo", status: r.status, message: `Neo Translate: ${r.message}` },
      { status: r.status === 429 || r.status === 422 ? r.status : 502 },
    );
    if (r.retryAfter) res.headers.set("Retry-After", String(r.retryAfter));
    return res;
  }
  return NextResponse.json({
    translated: r.translated,
    sourceLang: r.from ?? undefined,
    engine: "neo",
    ...(r.early ? { early: true } : {}),
  });
}
