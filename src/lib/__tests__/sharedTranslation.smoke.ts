// Run: npx tsx src/lib/__tests__/sharedTranslation.smoke.ts
//
// One translation per caption, per language, per meeting: listeners of the
// same meeting in the same language share the first one's translation
// instead of each paying the provider for it. Driven through the real
// /api/translate route with Clerk and KV stood in for (./apiV1-stubs) and
// DeepL answered by a stubbed fetch that counts, and can slow or fail.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.DEEPL_API_KEY = "deepl-test:fx";
process.env.CLERK_SECRET_KEY = "sk_test_shared_translation";
delete process.env.ADMIN_EMAILS;

type Stubbed = typeof globalThis & {
  __users: Record<string, { plan?: string; emails?: string[] }>;
  __who?: string;
  __kvTtl?: boolean;
  __kvFault?: (op: string, args: unknown[]) => string | undefined;
};
const g = globalThis as Stubbed;
g.__kvTtl = true;
g.__users = {
  user_owner: { plan: "pro", emails: ["owner@example.com"] },
  user_owner2: { plan: "pro", emails: ["owner2@example.com"] },
  user_listener: { plan: "free", emails: ["listener@example.com"] },
};

const deeplAsked: string[] = [];
let deeplDelayMs = 0;
let deeplFails = false;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://api-free.deepl.com/")) {
    const p = new URLSearchParams(String(init?.body ?? ""));
    deeplAsked.push(`${p.get("target_lang")}:${p.get("text")}`);
    if (deeplDelayMs) await new Promise((r) => setTimeout(r, deeplDelayMs));
    if (deeplFails) return new Response("quota", { status: 456 });
    return Response.json({ translations: [{ text: `[${p.get("target_lang")}] ${p.get("text")}`, detected_source_language: "EN" }] });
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
  const S = await import("../sharedTranslation");
  const { kv } = await import("../kv");
  const R = await import("../../app/api/translate/route");

  const now = new Date().toISOString();
  for (const [slug, owner] of [["sunday", "user_owner"], ["youth", "user_owner2"]] as const) {
    await eventStore.create({
      id: "ev_" + slug, slug, name: slug, ownerUserId: owner, state: "live",
      createdAt: now, updatedAt: now, roles: [],
    } as unknown as Parameters<typeof eventStore.create>[0]);
  }

  async function listen(text: string, opts: { room?: string | null; lang?: string } = {}) {
    g.__who = "user_listener";
    const room = opts.room === undefined ? "sunday" : opts.room;
    const res = await R.POST(
      new Request("https://neolinguameet.com/api/translate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, targetLang: opts.lang ?? "fr", ...(room ? { room } : {}) }),
      }),
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }
  const asked = (text: string) => deeplAsked.filter((a) => a.endsWith(":" + text)).length;

  realInfo("one translation per caption, per language, per meeting");

  await t("five listeners in French asking at once: DeepL is asked once, all five hear it", async () => {
    deeplDelayMs = 200;
    const text = "Good morning, church.";
    // Listeners on the same server instance wait on that one request, not
    // by asking the store over and over.
    let reads = 0;
    g.__kvFault = (op, args) => {
      if (op === "get" && String(args[0]).startsWith("neo:tr:")) reads++;
      return undefined;
    };
    const rs = await Promise.all(Array.from({ length: 5 }, () => listen(text)));
    g.__kvFault = undefined;
    deeplDelayMs = 0;
    assert.equal(reads, 1, "one look in the store, by the request that translated it");
    assert.equal(asked(text), 1);
    for (const r of rs) {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.translated, "[FR] Good morning, church.");
    }
    assert.equal(rs.filter((r) => r.body.shared === true).length, 4);
  });

  await t("a listener on another server instance is answered from the store, not DeepL", async () => {
    S.__clearSharedTranslations();
    // Long after the first request finished: its lock is gone, its answer kept.
    await kv.del(S.sharedKey({ room: "sunday", target: "fr", text: "Good morning, church.", engine: "deepl" }) + ":lock");
    const r = await listen("Good morning, church.");
    assert.equal(r.status, 200);
    assert.equal(r.body.shared, true);
    assert.equal(asked("Good morning, church."), 1);
  });

  await t("each language is translated once of its own", async () => {
    const text = "Let us pray.";
    await Promise.all([listen(text, { lang: "fr" }), listen(text, { lang: "sw" }), listen(text, { lang: "fr" }), listen(text, { lang: "sw" })]);
    assert.deepEqual(deeplAsked.filter((a) => a.endsWith(":" + text)).sort(), ["FR:Let us pray.", "SW:Let us pray."]);
  });

  await t("never shared between meetings: the same sentence in another meeting is its own", async () => {
    const r = await listen("Good morning, church.", { room: "youth" });
    assert.equal(r.status, 200);
    assert.equal(r.body.shared, undefined);
    assert.equal(asked("Good morning, church."), 2);
  });

  await t("an older app that names no meeting is translated for itself each time", async () => {
    const text = "Welcome, everyone.";
    await listen(text, { room: null });
    const r = await listen(text, { room: null });
    assert.equal(asked(text), 2);
    assert.equal(r.body.shared, undefined);
  });

  await t("another instance is already translating it: this one waits for that answer", async () => {
    const text = "Open your Bibles.";
    const key = S.sharedKey({ room: "sunday", target: "fr", text, engine: "deepl" });
    await kv.set(`${key}:lock`, "1", { px: 8000 });
    setTimeout(() => {
      void kv.set(key, { status: 200, body: { translated: "Ouvrez vos Bibles.", engine: "deepl" } }, { ex: 600 });
    }, 300);
    const r = await listen(text);
    assert.equal(r.body.translated, "Ouvrez vos Bibles.");
    assert.equal(r.body.shared, true);
    assert.equal(asked(text), 0);
  });

  await t("the other instance never answers: after a few seconds this listener is translated anyway", async () => {
    const text = "Stand up, please.";
    const key = S.sharedKey({ room: "sunday", target: "fr", text, engine: "deepl" });
    await kv.set(`${key}:lock`, "1", { px: 8000 });
    const t0 = Date.now();
    const r = await listen(text);
    const waited = Date.now() - t0;
    assert.equal(r.status, 200);
    assert.equal(r.body.translated, "[FR] Stand up, please.");
    assert.equal(asked(text), 1);
    assert.ok(waited >= 3500 && waited < 7000, `waited ${waited} ms`);
  });

  await t("a failure is shared too, so a provider out of quota is asked once, not by every listener", async () => {
    deeplFails = true;
    deeplDelayMs = 100;
    const text = "Thank you, Jesus.";
    const rs = await Promise.all(Array.from({ length: 4 }, () => listen(text)));
    deeplFails = false;
    deeplDelayMs = 0;
    assert.equal(asked(text), 1);
    for (const r of rs) assert.equal(r.status, 502);
  });

  await t("...but kept only seconds, while a translation is kept ten minutes", async () => {
    const fail = S.sharedKey({ room: "sunday", target: "fr", text: "Thank you, Jesus.", engine: "deepl" });
    const ok = S.sharedKey({ room: "sunday", target: "fr", text: "Good morning, church.", engine: "deepl" });
    const failTtl = await kv.pttl(fail);
    const okTtl = await kv.pttl(ok);
    assert.ok(failTtl > 0 && failTtl <= S.FAILURE_TTL_S * 1000, `failure kept ${failTtl} ms`);
    assert.ok(okTtl > 60_000 && okTtl <= S.SHARED_TTL_S * 1000, `translation kept ${okTtl} ms`);
  });

  await t("the engine is part of what is shared: a meeting switched to Neo Translate does not reuse DeepL's", async () => {
    const a = S.sharedKey({ room: "sunday", target: "fr", text: "x", engine: "deepl" });
    const b = S.sharedKey({ room: "sunday", target: "fr", text: "x", engine: "neo" });
    assert.notEqual(a, b);
  });

  await t("the store's keys never hold a caption's words", async () => {
    const keys = ((await kv.keys("neo:tr:*")) ?? []) as string[];
    assert.ok(keys.length > 0);
    assert.ok(!keys.some((k) => /church|pray|Bibles/i.test(k)), keys.join(" "));
  });

  await t("counted per engine per day: translated, and answered from another listener's", async () => {
    await S.flushTranslationCounts();
    const day = new Date().toISOString().slice(0, 10);
    const c = ((await kv.hgetall(`neo:ops:translate:n:${day}`)) ?? {}) as Record<string, unknown>;
    // Translated: good morning (sunday, youth), let us pray (fr, sw), stand up,
    // thank you = 6. Shared: 4 + 1 (another instance) + 2 + 1 (waited) + 3 = 11.
    // The older app's two are neither: they are not shared at all.
    assert.equal(Number(c["deepl:asked"]), 6, JSON.stringify(c));
    assert.equal(Number(c["deepl:shared"]), 11, JSON.stringify(c));
  });

  finished = true;
  realInfo(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
