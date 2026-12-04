// Run: npx tsx src/lib/__tests__/neoTranslate.smoke.ts
//
// Neo Translate in place of DeepL, for the meetings of an owner an
// administrator has switched "neo_translate" on for. Driven through the real
// /api/translate route with Clerk and KV stood in for (./apiV1-stubs), and
// both DeepL and Neo Translate answered by a stubbed fetch that records what
// each was sent.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.DEEPL_API_KEY = "deepl-test:fx";
process.env.NEO_TRANSLATE_KEY = "nt_live_smoke_secret";
process.env.CLERK_SECRET_KEY = "sk_test_neo_translate";
delete process.env.ADMIN_EMAILS;

type Stubbed = typeof globalThis & { __users: Record<string, { plan?: string; emails?: string[] }>; __who?: string };
const g = globalThis as Stubbed;
g.__users = {
  user_neo: { plan: "pro", emails: ["neo@example.com"] },
  user_other: { plan: "pro", emails: ["other@example.com"] },
  user_free: { plan: "free", emails: ["free@example.com"] },
  user_listener: { plan: "free", emails: ["listener@example.com"] },
};

const NEO_LANGS = ["en", "fr", "sw", "yo", "ha", "pt", "zh-hant"];
let deeplCalls = 0;
let languageCalls = 0;
const neoSent: Array<{ auth: string | null; body: Record<string, unknown> }> = [];
// What Neo Translate answers next: a status, a body, and headers.
let neoNext: { status: number; body: unknown; headers?: Record<string, string> } | null = null;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api-free.deepl.com/")) {
    deeplCalls++;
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
  const { __clearNeoLanguages, NEO_FAIL_KEY } = await import("../neoTranslate");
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

  await t("a language Neo Translate does not offer is refused before asking it", async () => {
    const sent = neoSent.length;
    const r = await translate("neo-room", "de");
    assert.equal(r.status, 400);
    assert.equal(r.body.error, "target_not_supported");
    assert.equal(neoSent.length, sent);
  });

  await t("the language list is fetched once, not per caption", async () => {
    assert.equal(languageCalls, 1);
  });

  await t("Neo Translate's 429 is passed on with Retry-After and its words; DeepL does not step in", async () => {
    const before = deeplCalls;
    neoNext = { status: 429, body: { error: { status: 429, message: "Slow down." } }, headers: { "retry-after": "7" } };
    const r = await translate("neo-room", "fr", "Slow down, please.");
    assert.equal(r.status, 429);
    assert.equal(r.body.error, "neo_translate_failed");
    assert.equal(r.body.message, "Neo Translate: Slow down.");
    assert.equal(r.retryAfter, "7");
    assert.equal(deeplCalls, before);
  });

  await t("a language not good enough yet (422) stays 422", async () => {
    neoNext = { status: 422, body: { error: { status: 422, message: "Not good enough." } } };
    assert.equal((await translate("neo-room", "fr", "Not ready yet.")).status, 422);
  });

  await t("Neo Translate busy (503) is a provider failure (502), so the web room keeps trying the next caption", async () => {
    neoNext = { status: 503, body: { error: { status: 503, message: "Busy." } }, headers: { "retry-after": "2" } };
    assert.equal((await translate("neo-room", "fr", "The line is busy.")).status, 502);
  });

  await t("failures are counted by status and kept, without the caption's text", async () => {
    const c = await counts();
    assert.equal(Number(c["failed:429"]), 1);
    assert.equal(Number(c["failed:422"]), 1);
    assert.equal(Number(c["failed:503"]), 1);
    const kept = ((await kv.lrange(NEO_FAIL_KEY, 0, -1)) ?? []).map((x) => (typeof x === "string" ? JSON.parse(x) : x)) as Array<Record<string, unknown>>;
    assert.equal(kept.length, 3);
    assert.deepEqual(kept.map((k) => k.status), [503, 422, 429]);
    assert.equal(kept[0].room, "neo-room");
    assert.ok(!JSON.stringify(kept).includes("Slow down, please"));
  });

  await t("switched on but no key set: said plainly (503), Neo Translate not asked", async () => {
    const key = process.env.NEO_TRANSLATE_KEY;
    delete process.env.NEO_TRANSLATE_KEY;
    const sent = neoSent.length;
    const r = await translate("neo-room", "fr", "There is no key.");
    process.env.NEO_TRANSLATE_KEY = key;
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "neo_translate_not_configured");
    assert.equal(neoSent.length, sent);
  });

  await t("switched off again: back to DeepL once the kept answer is looked up again", async () => {
    await setAccountOverrides("user_neo", {});
    __clearTranslationGate();
    __clearNeoLanguages();
    const r = await translate("neo-room", "fr", "Back on DeepL.");
    assert.equal(r.body.engine, "deepl");
  });

  finished = true;
  realInfo(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
