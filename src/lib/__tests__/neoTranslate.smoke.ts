// Run: npx tsx src/lib/__tests__/neoTranslate.smoke.ts
//
// Neo Translate in place of DeepL, for the meetings of an owner an
// administrator has switched "neo_translate" on for, with DeepL stepping in
// whenever Neo Translate cannot translate a caption. Driven through the real
// /api/translate route with Clerk and KV stood in for (./apiV1-stubs), and
// both DeepL and Neo Translate answered by a stubbed fetch that records what
// each was sent.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.DEEPL_API_KEY = "deepl-test:fx";
process.env.NEO_TRANSLATE_KEY = "nt_live_smoke_secret";
process.env.CLERK_SECRET_KEY = "sk_test_neo_translate";
delete process.env.ADMIN_EMAILS;

type Stubbed = typeof globalThis & { __users: Record<string, { plan?: string; emails?: string[] }>; __who?: string; __kvTtl?: boolean;
  __kvFault?: (op: string, args: unknown[]) => string | undefined;
};
const g = globalThis as Stubbed;
g.__kvTtl = true;

const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;
g.__users = {
  user_neo: { plan: "pro", emails: ["neo@example.com"] },
  user_other: { plan: "pro", emails: ["other@example.com"] },
  user_free: { plan: "free", emails: ["free@example.com"] },
  user_listener: { plan: "free", emails: ["listener@example.com"] },
};

const NEO_LANGS = ["en", "fr", "sw", "yo", "ha", "pt", "zh-hant"];
let deeplCalls = 0;
let deeplFails = false;
let languageCalls = 0;
const neoSent: Array<{ auth: string | null; body: Record<string, unknown> }> = [];
// What Neo Translate answers next: a status, a body, and headers.
let neoNext: { status: number; body: unknown; headers?: Record<string, string> } | null = null;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api-free.deepl.com/")) {
    deeplCalls++;
    if (deeplFails) return new Response("quota", { status: 456 });
    return Response.json({ translations: [{ text: "Bonjour (DeepL).", detected_source_language: "EN" }] });
  }
  if (url === "https://api.neotranslate.org/v1/languages") {
    languageCalls++;
    return Response.json({ languages: NEO_LANGS.map((code) => ({ code, name: code, nativeName: code, rtl: false, early: code === "yo" })) });
  }
  if (url === "https://api.neotranslate.org/v1/translate") {
    const auth = new Headers(init?.headers).get("authorization");
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    neoSent.push({ auth, body });
    if (neoNext) {
      const n = neoNext;
      neoNext = null;
      return new Response(JSON.stringify(n.body), { status: n.status, headers: { "content-type": "application/json", ...(n.headers ?? {}) } });
    }
    return Response.json({ translation: `[neo ${body.to}] ${body.text}`, from: body.from ?? "en", to: body.to, early: body.to === "yo" });
  }
  return realFetch(input, init);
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
  const { __clearNeoLanguages, __clearNeoPause, NEO_FAIL_KEY, pauseFor } = await import("../neoTranslate");
  const { kv } = await import("../kv");
  const R = await import("../../app/api/translate/route");

  const now = new Date().toISOString();
  for (const [slug, owner] of [["neo-room", "user_neo"], ["other-room", "user_other"], ["free-room", "user_free"]] as const) {
    await eventStore.create({
      id: "ev_" + slug, slug, name: slug, ownerUserId: owner, state: "live",
      createdAt: now, updatedAt: now, roles: [],
    } as unknown as Parameters<typeof eventStore.create>[0]);
  }

  async function translate(room: string, targetLang = "fr", text = "Hello everyone.") {
    g.__who = "user_listener";
    const res = await R.POST(
      new Request("https://neolinguameet.com/api/translate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, targetLang, sourceLang: "en-US", room }),
      }),
    );
    const raw = await res.text();
    assert.ok(!raw.includes("nt_live_smoke_secret"), "the Neo Translate key must never be sent back");
    return { status: res.status, body: JSON.parse(raw) as Record<string, unknown>, retryAfter: res.headers.get("retry-after") };
  }

  const today = new Date().toISOString().slice(0, 10);
  const counts = async () => ((await kv.hgetall(`neo:ops:neotranslate:n:${today}`)) ?? {}) as Record<string, unknown>;

  realInfo("Neo Translate in place of DeepL, by an administrator's switch");

  await t("switch off (the default): DeepL translates, Neo Translate is never asked", async () => {
    const r = await translate("neo-room");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.translated, "Bonjour (DeepL).");
    assert.equal(r.body.engine, "deepl");
    assert.equal(neoSent.length, 0);
  });

  await setAccountOverrides("user_neo", { neo_translate: "allow" });
  __clearTranslationGate();

  await t("switched on for the owner: Neo Translate answers, with the key, the language and the speaker's", async () => {
    const before = deeplCalls;
    const r = await translate("neo-room", "sw", "God loves you.");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.translated, "[neo sw] God loves you.");
    assert.equal(r.body.engine, "neo");
    assert.equal(deeplCalls, before, "DeepL is not asked");
    const sent = neoSent.at(-1)!;
    assert.equal(sent.auth, "Bearer nt_live_smoke_secret");
    assert.deepEqual(sent.body, { text: "God loves you.", to: "sw", from: "en" });
  });

  await t("it is counted: calls and the characters charged", async () => {
    const c = await counts();
    assert.equal(Number(c.ok), 1);
    assert.equal(Number(c.chars), "God loves you.".length);
  });

  await t("another owner's meeting stays on DeepL", async () => {
    const r = await translate("other-room");
    assert.equal(r.body.engine, "deepl");
  });

  await t("the owner's plan still comes first: a Free owner's meeting is refused, Neo Translate is not asked", async () => {
    await setAccountOverrides("user_free", { neo_translate: "allow" });
    const sent = neoSent.length;
    const r = await translate("free-room");
    assert.equal(r.status, 402);
    assert.equal(neoSent.length, sent);
  });

  await t("languages by Neo Translate's own list: Yoruba (not DeepL's) works, marked early; pt-br is sent as pt; zh-hant as itself", async () => {
    const yo = await translate("neo-room", "yo");
    assert.equal(yo.status, 200, JSON.stringify(yo.body));
    assert.equal(yo.body.early, true);
    const pt = await translate("neo-room", "pt-br");
    assert.equal(pt.status, 200);
    assert.equal(neoSent.at(-1)!.body.to, "pt");
    const zh = await translate("neo-room", "zh-hant");
    assert.equal(zh.status, 200, JSON.stringify(zh.body));
    assert.equal(neoSent.at(-1)!.body.to, "zh-hant");
  });

  // Each check starts with Neo Translate not paused, on this instance or any other.
  const unpause = async () => {
    __clearNeoPause();
    await kv.del("neo:neotranslate:pause");
  };

  await t("a language Neo Translate does not offer: DeepL translates it, Neo Translate is not asked", async () => {
    const [sent, before] = [neoSent.length, deeplCalls];
    const r = await translate("neo-room", "de", "Guten Morgen.");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.translated, "Bonjour (DeepL).");
    assert.equal(r.body.engine, "deepl");
    assert.deepEqual(r.body.fallback, { from: "neo", status: 400 });
    assert.equal(neoSent.length, sent);
    assert.equal(deeplCalls, before + 1);
  });

  await t("the language list is fetched once, not per caption", async () => {
    assert.equal(languageCalls, 1);
  });

  await t("Neo Translate says slow down (429): DeepL translates the caption", async () => {
    const before = deeplCalls;
    neoNext = { status: 429, body: { error: { status: 429, message: "Slow down." } }, headers: { "retry-after": "7" } };
    const r = await translate("neo-room", "fr", "Slow down, please.");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.engine, "deepl");
    assert.deepEqual(r.body.fallback, { from: "neo", status: 429 });
    assert.equal(deeplCalls, before + 1);
  });

  await t("...and is left alone while it asked: the next captions go straight to DeepL", async () => {
    const sent = neoSent.length;
    for (const text of ["One.", "Two.", "Three."]) {
      const r = await translate("neo-room", "fr", text);
      assert.equal(r.body.engine, "deepl");
      assert.deepEqual(r.body.fallback, { from: "neo", status: 503 });
    }
    assert.equal(neoSent.length, sent);
  });

  await t("...and asked again once its Retry-After has passed", async () => {
    skew += 8_000;
    const r = await translate("neo-room", "fr", "Back again.");
    assert.equal(r.body.engine, "neo");
    assert.equal(r.body.translated, "[neo fr] Back again.");
  });

  await t("...and the store is asked about a pause at most every 10 seconds, not for every caption", async () => {
    let reads = 0;
    g.__kvFault = (op, args) => {
      if (op === "get" && args[0] === "neo:neotranslate:pause") reads++;
      return undefined;
    };
    for (const text of ["Four.", "Five.", "Six.", "Seven."]) await translate("neo-room", "fr", text);
    skew += 11_000;
    await translate("neo-room", "fr", "Eight.");
    g.__kvFault = undefined;
    assert.ok(reads <= 2 && reads >= 1, `read ${reads} times`);
  });

  await t("a pause is kept in the store: another server instance does not ask Neo Translate either", async () => {
    neoNext = { status: 503, body: { error: { status: 503, message: "Busy." } }, headers: { "retry-after": "2" } };
    await translate("neo-room", "fr", "The line is busy.");
    __clearNeoPause();
    const sent = neoSent.length;
    const r = await translate("neo-room", "fr", "Still busy?");
    assert.equal(r.body.engine, "deepl");
    assert.equal(neoSent.length, sent);
    await unpause();
  });

  await t("how long each failure pauses it", async () => {
    assert.equal(pauseFor(429, 7), 7_000);
    assert.equal(pauseFor(429, null), 60_000);
    assert.equal(pauseFor(429, 1), 5_000, "never less than 5 s");
    assert.equal(pauseFor(429, 30 * 24 * 3600), 60 * 60_000, "never more than an hour");
    assert.equal(pauseFor(401, null), 10 * 60_000);
    assert.equal(pauseFor(403, null), 10 * 60_000);
    assert.equal(pauseFor(503, null), 30_000);
    assert.equal(pauseFor(504, null), 30_000);
    assert.equal(pauseFor(422, null), 0, "a language not good enough is about that caption only");
    assert.equal(pauseFor(400, null), 0);
  });

  await t("a language not good enough yet (422): DeepL translates it, and Neo Translate is not paused", async () => {
    neoNext = { status: 422, body: { error: { status: 422, message: "Not good enough." } } };
    const r = await translate("neo-room", "fr", "Not ready yet.");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.fallback, { from: "neo", status: 422 });
    assert.equal((await translate("neo-room", "fr", "Next caption.")).body.engine, "neo");
  });

  await t("a key Neo Translate refuses (401): DeepL translates, and Neo Translate is left alone ten minutes", async () => {
    neoNext = { status: 401, body: { error: { status: 401, message: "Bad key." } } };
    assert.equal((await translate("neo-room", "fr", "Wrong key.")).body.engine, "deepl");
    skew += 9 * 60_000;
    const sent = neoSent.length;
    assert.equal((await translate("neo-room", "fr", "Nine minutes on.")).body.engine, "deepl");
    assert.equal(neoSent.length, sent);
    skew += 2 * 60_000;
    assert.equal((await translate("neo-room", "fr", "Eleven minutes on.")).body.engine, "neo");
  });

  await t("neither can (DeepL failing too): Neo Translate's reason is shown, with its status", async () => {
    deeplFails = true;
    neoNext = { status: 422, body: { error: { status: 422, message: "Not good enough." } } };
    const r = await translate("neo-room", "fr", "Nobody can.");
    deeplFails = false;
    assert.equal(r.status, 422);
    assert.equal(r.body.error, "neo_translate_failed");
    assert.equal(r.body.message, "Neo Translate: Not good enough.");
  });

  await t("switched on but no key set: DeepL translates, Neo Translate not asked", async () => {
    const key = process.env.NEO_TRANSLATE_KEY;
    delete process.env.NEO_TRANSLATE_KEY;
    const sent = neoSent.length;
    const r = await translate("neo-room", "fr", "There is no key.");
    process.env.NEO_TRANSLATE_KEY = key;
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.fallback, { from: "neo", status: 503 });
    assert.equal(neoSent.length, sent);
  });

  await t("counted: Neo Translate's failures by status, and DeepL stepping in by Neo Translate's status", async () => {
    const c = await counts();
    assert.equal(Number(c["failed:429"]), 1);
    assert.equal(Number(c["failed:422"]), 2);
    assert.equal(Number(c["failed:503"]), 1);
    assert.equal(Number(c["failed:401"]), 1);
    // Steps in: de (400); 429; three paused + one other-instance paused + no key (503); 422; 401 + nine minutes on (503).
    assert.equal(Number(c["fallback:400"]), 1);
    assert.equal(Number(c["fallback:429"]), 1);
    assert.equal(Number(c["fallback:503"]), 7);
    assert.equal(Number(c["fallback:422"]), 1);
    assert.equal(Number(c["fallback:401"]), 1);
    const kept = ((await kv.lrange(NEO_FAIL_KEY, 0, -1)) ?? []).map((x) => (typeof x === "string" ? JSON.parse(x) : x)) as Array<Record<string, unknown>>;
    assert.deepEqual(kept.map((k) => k.status), [422, 401, 422, 503, 429]);
    assert.ok(!JSON.stringify(kept).includes("Slow down, please"));
  });

  await t("switched off again: back to DeepL, with no fallback said", async () => {
    await setAccountOverrides("user_neo", {});
    __clearTranslationGate();
    __clearNeoLanguages();
    const r = await translate("neo-room", "fr", "Back on DeepL.");
    assert.equal(r.body.engine, "deepl");
    assert.equal(r.body.fallback, undefined);
  });

  finished = true;
  realInfo(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
