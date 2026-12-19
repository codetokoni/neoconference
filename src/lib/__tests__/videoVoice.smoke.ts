// Run: npx tsx src/lib/__tests__/videoVoice.smoke.ts
//
// Live captions read aloud in a natural voice for falf.tv's viewers:
// GET /api/video/speak?lang=ig&text=…, driven through the real route with KV
// stood in for (./apiV1-stubs) and Spitch answered by a stubbed fetch that
// records what it was asked. What this holds:
// - only the offered languages (Igbo) and only with a Spitch key; otherwise
//   204 with the reason, so the page reads with the browser's voice;
// - each sentence is made once: again, or asked by many at once, it comes
//   from the store, and the CDN may keep it (public, a day);
// - the day's character cap, a failing Spitch, the voice chosen, the
//   per-address rate limit, and what a bad request gets.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

Object.assign(process.env, { VIDEO_VOICE_DAILY_CHARS: "200" });
delete process.env.SPITCH_API_KEY;
delete process.env.SPITCH_VOICES;
delete process.env.VIDEO_VOICE_LANGS;

const spoken: Array<{ text: string; voice: string; language: string; format: string }> = [];
let spitchFails = 0;
let spitchDelay = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.origin !== "https://api.spitch.app") return realFetch(input, init);
  assert.equal(url.pathname, "/v1/speech");
  assert.equal(init?.method, "POST");
  assert.equal(new Headers(init?.headers).get("authorization"), "Bearer sk_spitch_test");
  const body = JSON.parse(String(init?.body));
  if (spitchDelay) await new Promise((r) => setTimeout(r, spitchDelay));
  if (spitchFails > 0) {
    spitchFails--;
    return new Response(JSON.stringify({ error: "upstream" }), { status: 503 });
  }
  spoken.push({ text: body.text, voice: body.voice, language: body.language, format: body.format });
  return new Response(new Uint8Array([0x49, 0x44, 0x33, body.text.length]), { headers: { "content-type": "audio/mpeg" } });
}) as typeof fetch;

const realInfo = console.info;
console.info = () => {};
console.warn = () => {};

let finished = false;
process.on("exit", (code) => {
  if (code === 0 && !finished) {
    console.error("exited before the last check — something never answered");
    process.exitCode = 1;
  }
});

let n = 0;
const t = async (name: string, fn: () => Promise<void>) => {
  await fn();
  n++;
  realInfo("  ok  " + name);
};

async function main() {
  const R = await import("../../app/api/video/speak/route");
  const V = await import("../videoVoice");

  let ipSeq = 0;
  async function speak(text: string, opts: { lang?: string; ip?: string } = {}) {
    const q = new URLSearchParams({ lang: opts.lang ?? "ig", text });
    const res = await R.GET(
      new Request(`https://neolinguameet.com/api/video/speak?${q}`, {
        headers: { "x-forwarded-for": opts.ip ?? `10.0.0.${++ipSeq % 250}` },
      }),
    );
    const bytes = res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : null;
    return {
      status: res.status,
      why: res.headers.get("x-voice-status"),
      type: res.headers.get("content-type"),
      cache: res.headers.get("cache-control"),
      cors: res.headers.get("access-control-allow-origin"),
      exposed: res.headers.get("access-control-expose-headers"),
      bytes,
    };
  }

  realInfo("falf.tv captions read aloud in a natural voice");

  await t("no Spitch key: 204 not_configured, Spitch not asked, nothing kept", async () => {
    const r = await speak("Daalụ maka ihe niile ị na-eme.");
    assert.equal(r.status, 204);
    assert.equal(r.why, "not_configured");
    assert.equal(r.cache, "no-store");
    assert.equal(r.cors, "*", "the page can read why");
    assert.match(r.exposed ?? "", /X-Voice-Status/);
    assert.equal(spoken.length, 0);
  });

  process.env.SPITCH_API_KEY = "sk_spitch_test";

  await t("Igbo: an MP3 in Spitch's Ngozi voice, made once and open to the CDN", async () => {
    const r = await speak("Daalụ maka ihe niile ị na-eme.");
    assert.equal(r.status, 200);
    assert.equal(r.why, "made");
    assert.equal(r.type, "audio/mpeg");
    assert.match(r.cache ?? "", /public/);
    assert.match(r.cache ?? "", /s-maxage=86400/);
    assert.equal(r.cors, "*");
    assert.deepEqual(spoken, [{ text: "Daalụ maka ihe niile ị na-eme.", voice: "ngozi", language: "ig", format: "mp3" }]);
    assert.equal(r.bytes?.[0], 0x49);
  });

  await t("the same sentence again (spaces aside): from the store, Spitch not asked", async () => {
    const r = await speak("  Daalụ maka ihe niile\n ị na-eme. ");
    assert.equal(r.status, 200);
    assert.equal(r.why, "cached");
    assert.equal(spoken.length, 1);
  });

  await t("a language not offered (Hausa, Kiswahili, French): 204 language, Spitch not asked", async () => {
    for (const lang of ["ha", "sw", "fr"]) {
      const r = await speak("Sannu da zuwa.", { lang });
      assert.equal(r.status, 204, lang);
      assert.equal(r.why, "language", lang);
    }
    assert.equal(spoken.length, 1);
  });

  await t("many viewers asking for a new sentence at once: Spitch asked once", async () => {
    spitchDelay = 300;
    const all = await Promise.all(Array.from({ length: 6 }, () => speak("Nna, anyị hụrụ gị n'anya.")));
    spitchDelay = 0;
    assert.deepEqual(all.map((r) => r.status), [200, 200, 200, 200, 200, 200]);
    assert.equal(all.filter((r) => r.why === "made").length, 1);
    assert.equal(spoken.filter((s) => s.text === "Nna, anyị hụrụ gị n'anya.").length, 1);
  });

  await t("Spitch failing: 204 failed, and the next viewer's request tries again", async () => {
    spitchFails = 1;
    const a = await speak("Ka anyị na-adabere.");
    assert.equal(a.status, 204);
    assert.equal(a.why, "failed");
    assert.equal(a.cache, "no-store", "a failure is not kept by the CDN");
    const b = await speak("Ka anyị na-adabere.");
    assert.equal(b.status, 200);
    assert.equal(b.why, "made");
  });

  await t("the day's cap (200 characters here): past it 204 capped, Spitch not asked", async () => {
    const day = new Date().toISOString().slice(0, 10);
    const used = await V.videoVoiceCharsOn(day);
    assert.equal(used, "Daalụ maka ihe niile ị na-eme.".length + "Nna, anyị hụrụ gị n'anya.".length + "Ka anyị na-adabere.".length);
    const before = spoken.length;
    const long = "Ebube niile a na-asọpụrụ anyị. ".repeat(6).trim(); // over what is left
    const r = await speak(long);
    assert.equal(r.status, 204);
    assert.equal(r.why, "capped");
    assert.equal(spoken.length, before);
    // A sentence already made is still given: it costs nothing.
    const kept = await speak("Daalụ maka ihe niile ị na-eme.");
    assert.equal(kept.status, 200);
    assert.equal(kept.why, "cached");
  });

  process.env.VIDEO_VOICE_DAILY_CHARS = "100000";

  await t("SPITCH_VOICES picks another voice (Obinna), kept apart from Ngozi's clip", async () => {
    process.env.SPITCH_VOICES = "ig=Obinna";
    const r = await speak("Daalụ maka ihe niile ị na-eme.");
    delete process.env.SPITCH_VOICES;
    assert.equal(r.status, 200);
    assert.equal(r.why, "made");
    assert.equal(spoken.at(-1)?.voice, "obinna");
  });

  await t("a long sentence is cut at 400 characters before it is spoken", async () => {
    const r = await speak("a".repeat(900));
    assert.equal(r.status, 200);
    assert.equal(spoken.at(-1)?.text.length, 400);
  });

  await t("bad requests: 400, Spitch not asked", async () => {
    const before = spoken.length;
    for (const [lang, text] of [["", "Nnọọ"], ["ig", "   "], ["<script>", "Nnọọ"], ["igbo-language-x", "Nnọọ"]]) {
      const r = await speak(text, { lang });
      assert.equal(r.status, 400, `${lang}/${text}`);
      assert.equal(r.why, "bad_request");
    }
    assert.equal(spoken.length, before);
  });

  await t("one address asking for 90 new sentences a minute is answered; the 91st waits", async () => {
    let last = 0;
    for (let i = 0; i < 91; i++) last = (await speak(`Ahịrịokwu ${i}.`, { ip: "203.0.113.9" })).status;
    assert.equal(last, 429);
    const other = await speak("Ahịrịokwu ọzọ.", { ip: "203.0.113.10" });
    assert.equal(other.status, 200, "another address is not held up");
  });

  finished = true;
  realInfo(`videoVoice: ${n} checks`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
