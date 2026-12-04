// Run: npx tsx src/lib/__tests__/naturalVoice.smoke.ts
//
// A natural voice for speakers without a cloned voice of their own: one of
// Cartesia's ready-made voices per language, for the meetings of an owner an
// administrator has switched "natural_voice" on for. Driven through the real
// /api/voice/speak route with Clerk and KV stood in for (./apiV1-stubs) and
// Cartesia answered by a stubbed fetch that records what it was asked.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

Object.assign(process.env, {
  CLERK_SECRET_KEY: "sk_test_natural_voice",
  CARTESIA_API_KEY: "sk_car_test",
  VOICE_ROOM_DAILY_CHARS: "300",
});
delete process.env.ADMIN_EMAILS;
delete process.env.CARTESIA_NATURAL_VOICES;

type Stubbed = typeof globalThis & {
  __users: Record<string, { plan?: string; emails?: string[] }>;
  __who?: string;
  __kvFault?: (op: string, args: unknown[]) => string | undefined;
};
const g = globalThis as Stubbed;
g.__users = {
  user_owner: { plan: "pro", emails: ["owner@example.com"] },
  user_other: { plan: "pro", emails: ["other@example.com"] },
  user_free: { plan: "free", emails: ["free@example.com"] },
  user_pastor: { plan: "free", emails: ["pastor@example.com"] },
  user_quiet: { plan: "free", emails: ["quiet@example.com"] },
  user_guest: { plan: "free", emails: ["guest@example.com"] },
  user_listener: { plan: "free", emails: ["listener@example.com"] },
};

const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;

// Cartesia's ready-made voices, per language.
const VOICES: Record<string, unknown[]> = {
  fr: [
    { id: "v_ours", name: "Our clone", is_owner: true, status: "active", accents: [{ locale: "fr-FR", is_native: true }] },
    { id: "v_old", name: "Archived", is_owner: false, status: "archived", accents: [{ locale: "fr-FR", is_native: true }] },
    { id: "v_fr_plain", name: "Plain", is_owner: false, status: "active", accents: [{ locale: "fr-CA", is_native: false }] },
    { id: "v_fr_native", name: "Amélie", is_owner: false, status: "active", accents: [{ locale: "fr-FR", is_native: true }] },
  ],
  es: [{ id: "v_es_first", name: "Sofía", is_owner: false, status: "active" }],
  de: [{ id: "v_de", name: "Lena", is_owner: false, status: "active", accents: [{ locale: "de-DE", is_native: true }] }],
  ka: [],
};
const listed: string[] = [];
const spoken: Array<{ voice: string; language: string; transcript: string }> = [];
let listFails = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.origin !== "https://api.cartesia.ai") return realFetch(input, init);
  const h = new Headers(init?.headers);
  assert.equal(h.get("authorization"), "Bearer sk_car_test");
  assert.equal(h.get("cartesia-version"), "2026-08-14");
  if (url.pathname === "/voices" && (init?.method ?? "GET") === "GET") {
    const lang = url.searchParams.get("language") ?? "";
    listed.push(lang);
    if (listFails) return new Response("upstream", { status: 503 });
    return Response.json({ data: VOICES[lang] ?? [], has_more: false });
  }
  if (url.pathname === "/tts/bytes") {
    const body = JSON.parse(String(init?.body));
    spoken.push({ voice: body.voice.id, language: body.language, transcript: body.transcript });
    return new Response(new Uint8Array([0x49, 0x44, 0x33, body.transcript.length]), { headers: { "content-type": "audio/mpeg" } });
  }
  return new Response("not found", { status: 404 });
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
  const { eventStore } = await import("../eventStore");
  const { __clearTranslationGate } = await import("../translationGate");
  const { setAccountOverrides } = await import("../platform/settings");
  const V = await import("../voiceProfiles");
  const R = await import("../../app/api/voice/speak/route");

  const now = new Date().toISOString();
  for (const [slug, owner] of [["sunday", "user_owner"], ["other", "user_other"], ["free-room", "user_free"], ["sunday2", "user_owner"]] as const) {
    await eventStore.create({
      id: "ev_" + slug, slug, name: slug, ownerUserId: owner, state: "live",
      createdAt: now, updatedAt: now, roles: [],
    } as unknown as Parameters<typeof eventStore.create>[0]);
  }
  await V.saveVoiceProfile({
    userId: "user_pastor", name: "Pastor", voiceId: "v_pastor_clone", sampleLanguage: "en", enabled: true,
    consent: { by: "Pastor", at: 1, statement: "I agree." }, createdAt: 1, createdBy: "admin",
  });
  await V.saveVoiceProfile({
    userId: "user_quiet", name: "Switched off", voiceId: "v_quiet_clone", sampleLanguage: "en", enabled: false,
    consent: { by: "Quiet", at: 1, statement: "I agree." }, createdAt: 1, createdBy: "admin",
  });

  async function speak(text: string, opts: { room?: string; lang?: string; speaker?: string } = {}) {
    g.__who = "user_listener";
    const res = await R.POST(
      new Request("https://neolinguameet.com/api/voice/speak", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ room: opts.room ?? "sunday", identity: `${opts.speaker ?? "user_guest"}#tab1`, lang: opts.lang ?? "fr", text }),
      }),
    );
    const bytes = res.status === 200 ? new Uint8Array(await res.arrayBuffer()) : null;
    return { status: res.status, why: res.headers.get("x-voice-status"), kind: res.headers.get("x-voice-kind"), bytes };
  }
  const switchOn = async (userId: string) => {
    await setAccountOverrides(userId, { natural_voice: "allow" });
    __clearTranslationGate();
  };

  realInfo("a natural voice for speakers without one of their own");

  await t("switch off (the default): a speaker without a voice is 204 no_voice, Cartesia not asked", async () => {
    const r = await speak("Bonjour à tous.");
    assert.equal(r.status, 204);
    assert.equal(r.why, "no_voice");
    assert.deepEqual([listed.length, spoken.length], [0, 0]);
  });

  await switchOn("user_owner");

  await t("switched on for the owner: the sentence comes back in a natural voice", async () => {
    const r = await speak("Bonjour à tous.");
    assert.equal(r.status, 200, String(r.why));
    assert.equal(r.why, "made");
    assert.equal(r.kind, "natural");
    assert.ok(r.bytes && r.bytes[0] === 0x49);
    assert.deepEqual(spoken.at(-1), { voice: "v_fr_native", language: "fr", transcript: "Bonjour à tous." });
  });

  await t("the voice is a native speaker's of Cartesia's own: never our clones, never an archived one", async () => {
    assert.equal(spoken.at(-1)!.voice, "v_fr_native");
    assert.deepEqual(listed, ["fr"]);
  });

  await t("the same voice all through, and the list asked once per language", async () => {
    // Nor the store asked for it on every sentence: this instance keeps it.
    let reads = 0;
    g.__kvFault = (op, args) => {
      if (op === "get" && String(args[0]).startsWith("neo:voice:natural:")) reads++;
      return undefined;
    };
    await speak("Ouvrez vos Bibles.");
    await speak("Levez-vous.");
    g.__kvFault = undefined;
    assert.equal(spoken.at(-1)!.voice, "v_fr_native");
    assert.deepEqual(listed, ["fr"]);
    assert.equal(reads, 0);
  });

  await t("every listener of a sentence shares the one clip, whoever said it", async () => {
    const before = spoken.length;
    for (const speaker of ["user_guest", "user_listener", "user_other"]) {
      const r = await speak("Bonjour à tous.", { speaker });
      assert.equal(r.why, "cached");
      assert.equal(r.kind, "natural");
    }
    assert.equal(spoken.length, before);
  });

  await t("the pick is kept in the store: another server instance uses it without asking Cartesia", async () => {
    V.__clearNaturalVoices();
    await speak("Asseyez-vous.");
    assert.equal(spoken.at(-1)!.voice, "v_fr_native");
    assert.deepEqual(listed, ["fr"]);
    const inUse = await V.naturalVoicesInUse();
    assert.deepEqual(inUse.fr, { id: "v_fr_native", name: "Amélie" });
  });

  await t("a speaker with a voice of their own is still heard in it", async () => {
    const r = await speak("Que Dieu vous bénisse.", { speaker: "user_pastor" });
    assert.equal(r.status, 200);
    assert.equal(r.kind, "own");
    assert.equal(spoken.at(-1)!.voice, "v_pastor_clone");
  });

  await t("a speaker whose own voice is switched off is never heard in it: the natural voice instead", async () => {
    const r = await speak("Merci, Seigneur.", { speaker: "user_quiet" });
    assert.equal(r.status, 200);
    assert.equal(r.kind, "natural");
    assert.equal(spoken.at(-1)!.voice, "v_fr_native");
    assert.ok(!spoken.some((x) => x.voice === "v_quiet_clone"));
  });

  await t("another owner's meeting stays on the computer voice", async () => {
    const before = spoken.length;
    const r = await speak("Bonsoir.", { room: "other" });
    assert.equal(r.why, "no_voice");
    assert.equal(spoken.length, before);
  });

  await t("a Free owner's meeting has no translation, so no natural voice either", async () => {
    await switchOn("user_free");
    const r = await speak("Bonsoir.", { room: "free-room" });
    assert.equal(r.why, "no_voice");
  });

  await t("no native speaker offered: Cartesia's first ready-made voice for the language", async () => {
    const r = await speak("Buenos días.", { lang: "es" });
    assert.equal(r.status, 200);
    assert.equal(spoken.at(-1)!.voice, "v_es_first");
  });

  await t("no ready-made voice for a language: no_voice for that speaker, a cloned voice still speaks it", async () => {
    const r = await speak("გამარჯობა.", { lang: "ka" });
    assert.equal(r.status, 204);
    assert.equal(r.why, "no_voice");
    const own = await speak("გამარჯობა.", { lang: "ka", speaker: "user_pastor" });
    assert.equal(own.status, 200);
    assert.equal(own.kind, "own");
    assert.deepEqual((await V.naturalVoicesInUse()).ka, null);
  });

  await t("Swahili is not offered at all: 204 language", async () => {
    assert.equal((await speak("Habari zenu.", { lang: "sw" })).why, "language");
  });

  await t("Cartesia's list failing: 204 failed, and not asked again for every sentence", async () => {
    listFails = true;
    const r = await speak("Guten Morgen.", { lang: "de" });
    assert.equal(r.status, 204);
    assert.equal(r.why, "failed");
    await speak("Guten Abend.", { lang: "de" });
    assert.equal(listed.filter((l) => l === "de").length, 1);
    listFails = false;
  });

  await t("...and asked again a minute later", async () => {
    skew += 61_000;
    const r = await speak("Guten Tag.", { lang: "de" });
    assert.equal(r.status, 200, String(r.why));
    assert.equal(spoken.at(-1)!.voice, "v_de");
    assert.equal(listed.filter((l) => l === "de").length, 2);
  });

  await t("an administrator's own choice (CARTESIA_NATURAL_VOICES) comes first", async () => {
    process.env.CARTESIA_NATURAL_VOICES = "es=v_es_first, fr = v_chosen";
    const before = listed.length;
    const r = await speak("Merci beaucoup.");
    delete process.env.CARTESIA_NATURAL_VOICES;
    assert.equal(r.status, 200);
    assert.equal(spoken.at(-1)!.voice, "v_chosen");
    assert.equal(listed.length, before);
  });

  await t("natural voices count against the meeting's daily cap like cloned ones", async () => {
    // Cap 300 characters; this meeting has used some already.
    const long = "x".repeat(250);
    const r = await speak(long);
    assert.equal(r.why, "capped");
    // A meeting of its own has its own cap.
    assert.equal((await speak(long, { room: "sunday2" })).status, 200);
  });

  await t("no Cartesia key: not_configured", async () => {
    const key = process.env.CARTESIA_API_KEY;
    delete process.env.CARTESIA_API_KEY;
    const r = await speak("Encore une phrase.", { room: "sunday2" });
    process.env.CARTESIA_API_KEY = key;
    assert.equal(r.why, "not_configured");
  });

  await t("switched off again: back to no_voice once the gate looks again", async () => {
    await setAccountOverrides("user_owner", {});
    __clearTranslationGate();
    assert.equal((await speak("Au revoir.")).why, "no_voice");
  });

  finished = true;
  realInfo(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
