// Run: npx tsx src/lib/__tests__/christmas.smoke.ts
//
// The Christmas cards (src/lib/comms/christmas), through the real admin
// routes, scheduler hook, webhook and card pages. Clerk, KV and R2 are the
// stubs, Resend and KingsChat are answered by a fake fetch, and any other
// address is refused, so nothing can leave this machine.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "sk_test_christmas_0123456789";
process.env.PLATFORM_OWNER_EMAILS = "owner@church.org";
process.env.RESEND_API_KEY = "re_test_fake";
process.env.MAIL_FROM = "NeoLinguaMeet <hello@neo.church.org>";
process.env.KINGSCHAT_CLIENT_ID = "test-client";
process.env.VERCEL_ENV = "production";
process.env.KV_REST_API_URL = "https://kv.test";
process.env.KV_REST_API_TOKEN = "test";
process.env.RESEND_WEBHOOK_SECRET = "whsec_" + randomBytes(24).toString("base64");
delete process.env.ADMIN_EMAILS;

type U = { emails?: string[]; unverified?: string[]; first?: string; last?: string; username?: string; banned?: boolean; createdAt?: number; metadata?: Record<string, unknown> };
const g = globalThis as typeof globalThis & { __users: Record<string, U>; __who?: string; __kvStore: Map<string, unknown>; __r2Bytes: Map<string, Uint8Array>; __kvFault?: (m: string, a: unknown[]) => string | undefined };
const kc = (id: string, name?: string) => ({ kingschat: { id, ...(name ? { name } : {}) } });

type Hit = { to: string; body: Record<string, unknown>; headers: Record<string, string> };
let mails: Hit[] = [];
let chats: Hit[] = [];
let onMail: (h: Hit) => Response | Promise<Response> | null = () => null;
let onChat: (h: Hit) => Response | Promise<Response> | null = () => null;
let mid = 0;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
  if (url === "https://api.resend.com/emails") {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    const h = { to: [body.to].flat().join(), body, headers };
    mails.push(h);
    return (await onMail(h)) ?? Response.json({ id: `re_${++mid}` });
  }
  const m = /\/api\/users\/([^/]+)\/new_message$/.exec(url);
  if (m) {
    const h = { to: decodeURIComponent(m[1]), body: JSON.parse(String(init?.body)) as Record<string, unknown>, headers };
    chats.push(h);
    return (await onChat(h)) ?? Response.json({ ok: true });
  }
  throw new Error("this test may not reach the network");
}) as typeof fetch;

const realNow = Date.now.bind(Date);
let skew = 0;
Date.now = () => realNow() + skew;
const setTime = (iso: string) => void (skew = Date.parse(iso) - realNow());
const logs: string[] = [];
for (const m of ["log", "info", "warn", "error"] as const) {
  const was = console[m].bind(console);
  console[m] = (...a: unknown[]) => {
    logs.push(a.map(String).join(" "));
    was(...a);
  };
}

let n = 0;
const t = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

async function main() {
  const mfa = await import("../admin/mfa");
  const audit = await import("../admin/audit");
  const { christmas, ...season } = await import("../comms/christmas/campaign");
  const x = { ...season, ...christmas, runChristmas: christmas.run, purgeChristmas: christmas.purge };
  const cards = christmas.cards;
  const core = await import("../comms/christmas/core");
  const prefs = await import("../comms/prefs");
  const sends = await import("../comms/sends");
  const hook = await import("../comms/webhook");
  const forget = await import("../comms/forget");
  const { postMail } = await import("../mail");
  const { kv } = await import("../kv");
  const R = {
    enroll: await import("../../app/api/admin/mfa/enroll/route"),
    confirmMfa: await import("../../app/api/admin/mfa/confirm/route"),
    verify: await import("../../app/api/admin/mfa/verify/route"),
    team: await import("../../app/api/admin/team/route"),
    roles: await import("../../app/api/admin/roles/route"),
    xmas: await import("../../app/api/admin/comms/christmas/route"),
    sample: await import("../../app/api/admin/comms/christmas/sample/route"),
    unsub: await import("../../app/api/comms/unsubscribe/route"),
    page: await import("../../app/card/[token]/route"),
    image: await import("../../app/card/[token]/image/route"),
  };
  x.PACE.email.everyMs = 0;
  x.PACE.kingschat.everyMs = 0;

  const jar: Record<string, string> = {};
  const secrets: Record<string, string> = {};
  type Body = Record<string, unknown> & { error?: string };
  async function call(who: string | undefined, handler: (req: Request, ctx: never) => Promise<Response>, body?: unknown, query = "") {
    g.__who = who;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (who && jar[who]) headers.cookie = `neo_admin_mfa=${jar[who]}`;
    const res = await handler(new Request(`https://www.neolinguameet.com/api/x${query}`, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) }), {} as never);
    const m = res.headers.get("set-cookie")?.match(/neo_admin_mfa=([^;]*)/);
    if (m && who) jar[who] = decodeURIComponent(m[1]);
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Body };
  }
  const code = (who: string) => mfa.totpAt(mfa.base32Decode(secrets[who]), mfa.currentStep());
  async function enroll(who: string) {
    secrets[who] = (await call(who, R.enroll.POST as never, {})).body.secret as string;
    skew += 30_000;
    assert.equal((await call(who, R.confirmMfa.POST as never, { code: code(who) })).status, 200);
  }
  const stepUp = async (who: string) => {
    skew += 30_000;
    assert.equal((await call(who, R.verify.POST as never, { code: code(who) })).status, 200);
  };
  const act = (body: Record<string, unknown>, who = "owner") => call(who, R.xmas.POST as never, body);

  /** A clean campaign with these people, as if on Christmas morning in Lagos. */
  async function fresh(users: Record<string, U>, o: { at?: string } = {}) {
    for (const key of [...g.__kvStore.keys()]) if (key.startsWith("neo:xmas:") || key.startsWith("neo:comms:") || key.startsWith("neo:kc:")) g.__kvStore.delete(key);
    g.__users = { owner: { emails: ["owner@church.org"], first: "Olu", metadata: kc("kc-sender") }, helper: { emails: ["helper@church.org"], first: "Hal" }, ...structuredClone(users) };
    mails = [];
    chats = [];
    onMail = () => null;
    onChat = () => null;
    setTime(o.at ?? "2026-12-25T09:00:00Z");
    await kv.set("neo:kc:tokens:owner", { accessToken: "kc-access-token", refreshToken: "r", expiresAt: Date.now() + 9e8 });
    await kv.set(cards.keyIn("production", "config"), { kcSender: "owner", kcTestedAt: Date.now(), testers: [], excluded: ["owner", "helper"] });
  }
  async function confirm(o: { channels?: { email: boolean; kingschat: boolean }; at?: number | null } = {}) {
    const d = await x.dryRun(true);
    const r = await x.confirmCampaign({ channels: o.channels ?? { email: true, kingschat: true }, at: o.at ?? null, words: x.CONFIRM_WORDS, dryRunId: d!.id, totals: d!.eligible }, "owner");
    assert.ok("campaign" in r, JSON.stringify(r));
  }
  const run = () => sends.runCommsDispatch(20_000);
  const counts = async () => (await x.overview()).counts;
  const cardLink = (h: Hit) => /https:\/\/\S+\/card\/([\w-]{43})/.exec(JSON.stringify(h.body))![1];

  const ada: U = { emails: ["ada@home.org"], first: "Adaeze", metadata: kc("kc-ada") };

  console.log("draft and permissions");
  await t("draft: a tick, a dry run and the admin page send and queue nothing", async () => {
    await fresh({ ada });
    await enroll("owner");
    await run();
    const d = (await act({ action: "dryRun", restart: true })).body.dryRun as { finishedAt: number; eligible: unknown; people: number };
    assert.ok(d.finishedAt);
    assert.deepEqual([d.eligible, d.people], [{ email: 1, kingschat: 1 }, 1]);
    await run();
    const v = await call("owner", R.xmas.GET as never);
    assert.equal(v.body.phase, "draft");
    assert.equal(mails.length + chats.length, 0);
    assert.equal((await counts()).email.queued, 0);
    assert.ok(![...g.__kvStore.keys()].some((k) => k.includes(":rows:")));
  });
  await t("signed-out people and other roles are refused; staff can count but not confirm", async () => {
    assert.equal((await call(undefined, R.xmas.POST as never, { action: "dryRun" })).status, 401);
    assert.equal((await call(undefined, R.xmas.GET as never)).status, 401);
    const role = await call("owner", R.roles.POST as never, { name: "Comms", permissions: ["notifications:send"] });
    g.__users.desk = { emails: ["desk@church.org"], first: "Desk" };
    for (const [email, roleId] of [["desk@church.org", "support"], ["helper@church.org", (role.body.role as { id: string }).id]]) {
      const added = await call("owner", R.team.POST as never, { email, roleId });
      assert.equal(added.status, 201, JSON.stringify(added.body));
    }
    await enroll("desk");
    await enroll("helper");
    assert.equal((await act({ action: "dryRun", restart: true }, "desk")).body.error, "forbidden");
    assert.equal((await act({ action: "dryRun", restart: true }, "helper")).status, 200);
    for (const action of ["confirm", "test", "config", "resume", "retry"]) assert.equal((await act({ action }, "helper")).body.error, "owner_only", action);
  });
  await t("confirming needs a fresh code, the exact words, the totals shown and a recent count", async () => {
    await stepUp("owner");
    const d = (await x.dryRun(true))!;
    const good = { action: "confirm", channels: { email: true, kingschat: true }, at: null, words: x.CONFIRM_WORDS, dryRunId: d.id, totals: d.eligible };
    assert.equal((await act({ ...good, words: "send" })).body.error, "wrong_words");
    assert.equal((await act({ ...good, dryRunId: "d0" })).body.error, "dry_run_needed");
    assert.equal((await act({ ...good, totals: { email: 9, kingschat: 1 } })).body.error, "totals_changed");
    assert.equal((await act({ ...good, channels: {} })).body.error, "no_channel");
    skew += 61 * 60_000;
    assert.equal((await act(good)).body.error, "step_up_required");
    await stepUp("owner");
    assert.equal((await act(good)).body.error, "dry_run_needed");
    assert.equal(await x.getCampaign(), null);
  });
  await t("only the live site can send; missing setup is named without values", async () => {
    process.env.VERCEL_ENV = "preview";
    const r = await x.readiness(await x.getConfig());
    assert.ok(r.missing.email.includes("not_production"));
    process.env.VERCEL_ENV = "production";
    const was = process.env.MAIL_FROM;
    process.env.MAIL_FROM = "onboarding@resend.dev";
    assert.deepEqual((await x.readiness(await x.getConfig())).missing.email, ["MAIL_FROM"]);
    process.env.MAIL_FROM = was;
    const none = { kcSender: null, kcTestedAt: null, testers: [], excluded: [] };
    assert.deepEqual((await x.readiness(none)).missing, { email: [], kingschat: ["kc_sender_not_chosen"] });
  });

  console.log("sending");
  await t("one email and one KingsChat message each; ticks, reruns and a second confirm add none", async () => {
    await fresh({ ada, bola: { emails: ["bola@home.org"], first: "Bọ́lá" }, chen: { first: "陈", metadata: kc("kc-chen") } });
    await confirm();
    await Promise.all([run(), run(), x.runChristmas(20_000)]);
    await run();
    await confirm();
    await run();
    assert.deepEqual(mails.map((m) => m.to).sort(), ["ada@home.org", "bola@home.org"]);
    assert.deepEqual(chats.map((m) => m.to).sort(), ["kc-ada", "kc-chen"]);
    const c = await counts();
    assert.deepEqual([c.email.accepted, c.kingschat.accepted, c.email.queued], [2, 2, 0]);
    assert.equal((await x.overview()).phase, "done");
  });
  await t("the email carries the picture intact, a text version, unsubscribe headers and its key", async () => {
    const m = mails.find((h) => h.to === "ada@home.org")!;
    assert.equal(m.body.subject, "Merry Christmas, Adaeze! A card from NeoLinguaMeet");
    const a = (m.body.attachments as Array<Record<string, string>>)[0];
    const jpeg = Buffer.from(a.content, "base64");
    assert.ok(core.isJpeg(jpeg));
    assert.deepEqual(jpeg, Buffer.from([...g.__r2Bytes.values()].find((b) => Buffer.from(b).equals(jpeg))!));
    assert.equal(a.content_id, "christmas-card");
    assert.ok(String(m.body.html).includes('src="cid:christmas-card"') && String(m.body.html).includes('alt="Christmas card. Dear Adaeze,'));
    assert.ok(String(m.body.text).includes("Dear") || String(m.body.text).includes("Merry Christmas, Adaeze!"));
    assert.match(m.headers["idempotency-key"], /^xmas-[0-9a-f]{64}$/);
    const h = m.body.headers as Record<string, string>;
    assert.match(h["List-Unsubscribe"], /^<https:\/\/.+\/api\/comms\/unsubscribe\?t=.+>$/);
    assert.equal(h["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    const text = JSON.stringify(chats[0].body);
    assert.ok(text.includes("Merry Christmas") && text.includes("/card/") && !text.includes("photo"));
    assert.equal(cardLink(m), cardLink(chats.find((c) => c.to === "kc-ada")!), "both channels share one card");
  });
  await t("records and logs hold no address, KingsChat id, name, link or key", async () => {
    const stored = JSON.stringify([...g.__kvStore].filter(([key]) => key.startsWith("neo:xmas:") && !/:cards$|:card:/.test(key)).map(([key, v]) => [key, v instanceof Set ? [...v] : v instanceof Map ? [...v] : v]));
    const all = stored + logs.join("\n");
    for (const secret of ["ada@home.org", "kc-ada", "Bọ́lá", cardLink(mails[0]), "kc-access-token", "re_test_fake"]) assert.ok(!all.includes(secret), secret);
  });
  await t("who is left out, and why", async () => {
    await fresh({
      ada,
      twin: { emails: ["twin@home.org"], first: "Taiwo", metadata: kc("kc-ada") },
      noname: { emails: ["user123@home.org"], username: "user123" },
      ph: { emails: ["kc_9@kc.neoconference.app"], first: "Ph" },
      unv: { unverified: ["unv@home.org"], first: "Unv" },
      gone: { emails: ["gone@home.org"], banned: true, metadata: kc("kc-gone") },
      rune: { emails: ["rune@home.org"], first: "ᚠᚢᚦ", metadata: kc("kc-rune") },
      quiet: { emails: ["quiet@home.org"], first: "Quincy", metadata: kc("kc-quiet") },
      bounce: { emails: ["bounce@home.org"], first: "B" },
    });
    await prefs.updatePrefs("quiet", { announcements: { email: false } }, "settings" as never);
    await kv.set("neo:comms:bounced:bounce@home.org", "1");
    const d = (await x.dryRun(true))!;
    assert.deepEqual(d.eligible, { email: 3, kingschat: 2 }); // ada, twin, noname; ada-or-twin, quiet
    assert.deepEqual(d.skipped.email, { excluded: 2, placeholder_email: 1, email_not_verified: 1, suspended: 1, name_needs_review: 1, opted_out: 1, suppressed: 1 });
    assert.equal(d.skipped.kingschat.duplicate_contact, 1);
    assert.equal(d.skipped.kingschat.kc_not_linked, 4);
    assert.deepEqual([d.accounts, d.fallbackNames, d.namesNeedingReview], [11, 1, 1]);
    await confirm();
    await run();
    const c = await counts();
    assert.deepEqual([c.email.accepted, c.kingschat.accepted], [d.eligible.email, d.eligible.kingschat], "the count is what is sent");
    assert.ok(mails.some((m) => String(m.body.subject).startsWith("Merry Christmas, Friend!")));
  });
  await t("a very long audience is paged and nobody is missed or doubled", async () => {
    const many: Record<string, U> = {};
    for (let i = 0; i < 1203; i++) many[`p${i}`] = { emails: [`p${i}@home.org`], banned: i >= 3, createdAt: i };
    await fresh(many);
    const d = (await x.dryRun(true))!;
    assert.deepEqual([d.accounts, d.eligible.email, d.skipped.email.suspended], [1205, 3, 1200]);
    await confirm({ channels: { email: true, kingschat: false } });
    await run();
    assert.equal(mails.length, 3);
    assert.equal((await counts()).email.skipped.suspended, 1200);
  });

  console.log("changes of mind and failures");
  await t("unsubscribing, unlinking or deleting the account after queueing is respected", async () => {
    await fresh({ ada, bola: { emails: ["bola@home.org"], first: "Bolanle" }, dan: { emails: ["dan@home.org"], first: "Daniel" } });
    await confirm({ at: Date.parse("2026-12-25T10:00:00Z") });
    await run();
    assert.equal((await counts()).email.queued, 3);
    assert.equal((await x.overview()).phase, "scheduled");
    const url = new URL(prefs.oneClickUrl("https://www.neolinguameet.com", "ada", "greetings"));
    assert.ok((await R.unsub.POST(new Request(url, { method: "POST" }) as never)).status < 300);
    g.__users.ada.metadata = {};
    delete g.__users.dan;
    skew += 61 * 60_000;
    await run();
    assert.deepEqual(mails.map((m) => m.to), ["bola@home.org"]);
    assert.equal(chats.length, 0);
    assert.deepEqual((await counts()).email.skipped, { excluded: 2, opted_out: 1, deleted: 1 });
    assert.equal((await prefs.getPrefs("ada")).categories.announcements.email, true, "only greetings were turned off");
  });
  await t("a refused email is not a reason to message KingsChat again, and can be retried", async () => {
    await fresh({ ada });
    onMail = () => Response.json({ name: "validation_error" }, { status: 422 });
    await confirm();
    await run();
    await run();
    assert.deepEqual([mails.length, chats.length], [1, 1]);
    assert.equal((await counts()).email.failed, 1);
    onMail = () => null;
    assert.equal(await x.retryFailed("email"), 1);
    await run();
    assert.deepEqual([mails.length, chats.length, (await counts()).email.accepted], [2, 1, 1]);
    assert.deepEqual(mails[0].body, mails[1].body, "the retry is the same message");
    assert.equal(mails[0].headers["idempotency-key"], mails[1].headers["idempotency-key"]);
  });
  await t("no answer or a server error is unknown and never sent again", async () => {
    await fresh({ ada });
    onMail = () => Promise.reject(new Error("socket hang up"));
    onChat = () => new Response("", { status: 502 });
    await confirm();
    for (let i = 0; i < 3; i++) {
      await run();
      skew += 20 * 60_000;
    }
    assert.equal(await x.retryFailed("email"), 0);
    await confirm();
    await run();
    const c = await counts();
    assert.deepEqual([mails.length, chats.length, c.email.unknown, c.kingschat.unknown], [1, 1, 1, 1]);
  });
  await t("KingsChat's 429 rests the whole channel and costs nobody a try", async () => {
    await fresh({ ada, bisi: { emails: ["bisi@home.org"], first: "Bisi", metadata: kc("kc-bisi") }, chi: { emails: ["chi@home.org"], first: "Chi", metadata: kc("kc-chi") } });
    onChat = () => new Response("{}", { status: 429, headers: { "retry-after": "60" } });
    await confirm({ channels: { email: false, kingschat: true } });
    for (let i = 1; i <= 7; i++) {
      await x.runChristmas(9_500);
      assert.equal(chats.length, i, "one knock, then a rest");
      await x.runChristmas(9_500);
      assert.equal(chats.length, i, "still resting");
      skew += 61_000;
    }
    assert.deepEqual([(await counts()).kingschat.queued, (await counts()).kingschat.failed], [3, 0]);
    onChat = () => null;
    chats = [];
    await x.runChristmas(9_500);
    assert.equal(chats.length, 3);
    assert.equal((await counts()).kingschat.accepted, 3);
  });
  await t("people with no email go first on KingsChat, and a 429 keeps their place", async () => {
    const both = (n: string): U => ({ emails: [`${n}@home.org`], first: "Ada", metadata: kc(`kc-${n}`) });
    await fresh({ a1: both("a1"), a2: both("a2"), z1: { first: "Zed", metadata: kc("kc-z1") }, b1: both("b1"), z2: { first: "Zoe", metadata: kc("kc-z2") } });
    onChat = () => new Response("{}", { status: 429 });
    await confirm();
    const who = () => chats.map((h) => /kc-[a-z]\d/.exec(h.to)![0]);
    // A slice starts messages for its first second only: a slow machine needs more of them.
    for (let i = 0; i < 20 && chats.length < 4; i++) {
      await x.runChristmas(9_500);
      skew += 16_000;
    }
    assert.equal(chats.length, 4);
    assert.ok(who().every((id) => id.startsWith("kc-z")), who().join());
    onChat = () => null;
    chats = [];
    for (let i = 0; i < 20 && (await counts()).kingschat.queued; i++) await x.runChristmas(9_500);
    assert.deepEqual(who().slice(0, 2).sort(), ["kc-z1", "kc-z2"]);
    assert.deepEqual([chats.length, new Set(who()).size, mails.length], [5, 5, 3]);
    await x.runChristmas(9_500);
    assert.equal(chats.length, 5);
  });
  await t("429 waits for Retry-After, then gives up after five tries", async () => {
    await fresh({ ada });
    onMail = () => Response.json({ name: "rate_limit_exceeded" }, { status: 429, headers: { "retry-after": "600" } });
    await confirm({ channels: { email: true, kingschat: false } });
    await run();
    skew += 9 * 60_000;
    await run();
    assert.equal(mails.length, 1);
    for (let i = 0; i < 6; i++) {
      skew += 21 * 60_000;
      await run();
    }
    assert.deepEqual([mails.length, (await counts()).email.failed], [5, 1]);
  });
  await t("a refused sign-in stops that channel, skips nobody, and resumes", async () => {
    await fresh({ ada, bola: { emails: ["bola@home.org"], first: "Bolanle", metadata: kc("kc-bola") } });
    onChat = () => new Response("", { status: 401 });
    await confirm();
    await run();
    const tried = chats.length;
    await run();
    assert.equal(chats.length, tried, "nothing more while stopped");
    const v = await x.overview();
    assert.deepEqual([v.blocked.kingschat, v.counts.kingschat.queued, v.counts.email.accepted], ["http_401", 2, 2]);
    onChat = () => null;
    await x.controlCampaign("resume");
    await run();
    assert.equal((await counts()).kingschat.accepted, 2);
    assert.equal(mails.length, 2);
  });
  await t("a worker that dies mid-send leaves it unknown", async () => {
    await fresh({ ada });
    await confirm({ channels: { email: true, kingschat: false }, at: Date.parse("2026-12-25T10:00:00Z") });
    await run();
    skew += 61 * 60_000;
    const rows = cards.keyIn("production", "rows:email");
    // Claimed, but the process ended before anything else was written.
    await kv.set(cards.keyIn("production", "claim:email:ada:1"), "1");
    await run();
    assert.deepEqual([mails.length, (await counts()).email.unknown], [0, 1]);
    // Written as "sending", and never heard of again.
    await kv.hset(rows, { ada: JSON.stringify({ s: "sending", a: 0, n: 1, t: Date.now() }) });
    await kv.srem(cards.keyIn("production", "st:email:unknown"), "ada");
    await kv.sadd(cards.keyIn("production", "st:email:sending"), "ada");
    await run();
    assert.equal((await counts()).email.sending, 1, "not yet");
    skew += 6 * 60_000;
    await run();
    assert.deepEqual([mails.length, (await counts()).email.unknown], [0, 1]);
  });
  await t("a storage failure sends nothing and is tried again later", async () => {
    await fresh({ ada });
    (g as unknown as { __r2Down: boolean }).__r2Down = true;
    await confirm({ channels: { email: true, kingschat: false } });
    await run();
    assert.deepEqual([mails.length, (await counts()).email.queued], [0, 1]);
    (g as unknown as { __r2Down: boolean }).__r2Down = false;
    skew += 5 * 60_000;
    await run();
    assert.equal((await counts()).email.accepted, 1);
  });

  console.log("when");
  await t("pause holds, resume goes on, cancel ends it", async () => {
    await fresh({ ada, bola: { emails: ["bola@home.org"], first: "Bolanle" } });
    await confirm({ at: Date.parse("2026-12-25T10:00:00Z") });
    await run();
    await x.controlCampaign("pause");
    skew += 61 * 60_000;
    await run();
    assert.equal(mails.length, 0);
    await x.controlCampaign("resume");
    onMail = async () => {
      await x.controlCampaign("cancel");
      return null as never;
    };
    x.PACE.email.atOnce = 1;
    await run();
    x.PACE.email.atOnce = 3;
    await run();
    const c = await counts();
    assert.deepEqual([mails.length, c.email.accepted, c.email.cancelled, (await x.overview()).phase], [1, 1, 1, "cancelled"]);
    assert.equal(await x.controlCampaign("resume"), null);
  });
  await t("only on 25 December in Lagos; what is left at midnight expires", async () => {
    const day = (iso: string) => core.checkSchedule(null, Date.parse(iso), 2026);
    assert.deepEqual([day("2026-12-24T22:59:59Z"), day("2026-12-24T23:00:00Z").ok, day("2026-12-25T23:00:00Z")], [{ ok: false, error: "too_early" }, true, { ok: false, error: "too_late" }]);
    await fresh({ ada }, { at: "2026-12-25T22:00:00Z" });
    await confirm({ at: Date.parse("2026-12-25T22:58:00Z") });
    await run();
    setTime("2026-12-25T23:00:01Z");
    await run();
    const v = await x.overview();
    assert.deepEqual([mails.length + chats.length, v.counts.email.expired, v.counts.kingschat.expired, v.phase], [0, 1, 1, "expired"]);
    const d = (await x.dryRun(true))!;
    const again = await x.confirmCampaign({ channels: { email: true, kingschat: true }, at: null, words: x.CONFIRM_WORDS, dryRunId: d.id, totals: d.eligible }, "owner");
    assert.deepEqual(again, { error: "too_late" });
  });

  console.log("card pages");
  await t("the link opens the card privately, downloads it, and records nothing", async () => {
    await fresh({ ada });
    await confirm({ channels: { email: true, kingschat: false } });
    await run();
    const token = cardLink(mails[0]);
    const before = JSON.stringify([...g.__kvStore.keys()]);
    const pictures = g.__r2Bytes.size;
    const page = await R.page.GET(new Request(`https://x.test/card/${token}`), { params: { token } });
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.ok(html.includes("Dear Adaeze") && !html.includes("<script") && !/og:[^>]*Adaeze/.test(html));
    assert.match(page.headers.get("cache-control")!, /no-store/);
    assert.match(page.headers.get("x-robots-tag")!, /noindex/);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    const img = await R.image.GET(new Request(`https://x.test/card/${token}/image?download=1`), { params: { token } });
    assert.match(img.headers.get("content-disposition")!, /^attachment/);
    assert.ok(core.isJpeg(Buffer.from(await img.arrayBuffer())));
    assert.equal(JSON.stringify([...g.__kvStore.keys()]), before);
    assert.ok(!before.includes(token), "only the digest is stored");
    const status = async (tk: string) => (await R.page.GET(new Request("https://x.test/card/x"), { params: { token: tk } })).status;
    assert.equal(await status("A".repeat(43)), 404);
    assert.equal(await status("../../etc"), 404);
    process.env.VERCEL_ENV = "preview";
    assert.equal(await status(token), 404, "another environment");
    process.env.VERCEL_ENV = "production";
    skew += 30 * 24 * 60 * 60_000 + 1000;
    assert.equal(await status(token), 404, "after 30 days");
    assert.equal((await x.purgeChristmas()).cards, 1);
    assert.equal(g.__r2Bytes.size, pictures - 1);
    assert.equal(await kv.hget(cards.keyIn("production", "cards"), "ada"), null);
  });
  await t("deleting an account removes the card at once and keeps the counts nameless", async () => {
    await fresh({ ada });
    await confirm();
    await run();
    const token = cardLink(mails[0]);
    const pictures = g.__r2Bytes.size;
    await forget.forgetCommsUser("ada", ["ada@home.org"]);
    assert.equal(g.__r2Bytes.size, pictures - 1);
    assert.equal((await R.page.GET(new Request("https://x.test"), { params: { token } })).status, 404);
    const c = await counts();
    assert.deepEqual([c.email.accepted, c.kingschat.accepted], [1, 1]);
    const left = [...g.__kvStore].filter(([key]) => key.startsWith("neo:xmas:") && !key.includes(":claim:"));
    // As a word: random ids are hex and may contain these letters.
    assert.doesNotMatch(JSON.stringify(left.map(([key, v]) => [key, v instanceof Set ? [...v] : v instanceof Map ? [...v] : v])), /(?<![0-9a-z])(ada|adaeze)(?![0-9a-z])/i);
  });

  console.log("reports, tests and preferences");
  await t("delivered and complained are counted apart from accepted; a complaint turns greetings off", async () => {
    await fresh({ ada });
    await confirm({ channels: { email: true, kingschat: false } });
    await run();
    const id = `re_${mid}`;
    const report = (type: string, email = id) => hook.ingestWebhook(`evt_${randomBytes(6).toString("hex")}`, JSON.stringify({ type: `email.${type}`, data: { email_id: email, to: ["ada@home.org"], subject: "Merry Christmas, Adaeze!" } }));
    assert.deepEqual((await x.overview()).reports, { delivered: 0, bounced: 0, complained: 0 });
    await report("delivered");
    await report("delivered");
    await report("complained");
    await report("bounced", "re_someone_elses");
    assert.deepEqual((await x.overview()).reports, { delivered: 1, bounced: 0, complained: 1 });
    assert.equal((await prefs.getPrefs("ada")).categories.greetings.email, false);
    assert.ok(!JSON.stringify(g.__kvStore.get("neo:comms:events")).includes("Adaeze"));
  });
  await t("a test goes only to the owner's list, is marked, and leaves the campaign alone", async () => {
    await fresh({ ada, bola: { emails: ["bola@home.org"], first: "Bolanle", metadata: kc("kc-bola") } }, { at: "2026-12-25T18:00:00Z" });
    await kv.set(cards.keyIn("production", "config"), { kcSender: "owner", kcTestedAt: null, testers: [], excluded: [] });
    await stepUp("owner");
    assert.equal((await act({ action: "config", testers: ["nobody@home.org"] })).body.error, "invalid_config");
    assert.equal((await act({ action: "config", kcSender: "bola@home.org" })).body.error, "invalid_config", "bola never connected KingsChat");
    assert.equal((await act({ action: "config", testers: ["ada@home.org"] })).status, 200);
    assert.equal((await act({ action: "test", uid: "bola", channel: "email" })).body.error, "test_refused");
    assert.ok((await x.readiness(await x.getConfig())).missing.kingschat.includes("kc_sender_not_tested"));
    for (const channel of ["email", "kingschat"]) assert.equal((await act({ action: "test", uid: "ada", channel })).status, 200, channel);
    assert.ok(String(mails[0].body.subject).startsWith("[Test] "));
    assert.ok(JSON.stringify(chats[0].body).includes("[Test] "));
    assert.deepEqual((await x.readiness(await x.getConfig())).missing.kingschat, []);
    assert.equal((await x.overview()).phase, "draft");
    assert.equal((await counts()).email.accepted, 0);
    const log = (await audit.listAdminAudit({ action: "comms.christmas.test" })).items;
    assert.ok(log.length >= 2 && !JSON.stringify(log.map((l) => (l as { after?: unknown }).after)).includes("ada@home.org"));
  });
  await t("greetings follow what someone already said about announcements until they choose", async () => {
    await prefs.updatePrefs("ada", { announcements: { email: false, inApp: false, push: false } }, "settings" as never);
    let p = (await prefs.getPrefs("ada")).categories.greetings;
    assert.deepEqual([p.email, p.kingschat], [false, false]);
    await prefs.updatePrefs("ada", { greetings: { kingschat: true } }, "settings" as never);
    p = (await prefs.getPrefs("ada")).categories.greetings;
    assert.deepEqual([p.email, p.kingschat], [false, true]);
  });
  await t("names cannot add headers or markup, and other mail is sent as before", async () => {
    const nasty = core.resolveName({ firstName: "Eve\r\nBcc: x@y.z" });
    assert.ok(!/[\r\n]/.test(core.personalize(nasty.name, "NeoLinguaMeet").subject));
    assert.equal(core.resolveName({ firstName: "<b>Eve</b>" }).name, "Friend");
    assert.ok(core.emailContent(core.personalize("O'Brien & Co", "NeoLinguaMeet"), (await x.samples()).jpeg, { origin: "https://a.org", cardUrl: "https://a.org/card/x", unsubscribeUrl: "https://a.org/u" }).html.includes("O&#39;Brien &amp; Co"));
    mails = [];
    await postMail({ to: "a@home.org", subject: "Hi", text: "x", attachments: [{ filename: "a.ics", content: "BEGIN" }] } as never);
    assert.equal((mails[0].body.attachments as Array<{ content: string }>)[0].content, Buffer.from("BEGIN").toString("base64"));
    assert.equal(mails[0].headers["idempotency-key"], undefined);
  });
  await t("the sample card draws, and a name it cannot draw is said so", async () => {
    const send = (body: unknown) => {
      g.__who = "owner";
      return R.sample.POST(new Request("https://x.test/api", { method: "POST", headers: { cookie: `neo_admin_mfa=${jar.owner}` }, body: JSON.stringify(body) }));
    };
    assert.ok(core.isJpeg(Buffer.from(await (await send({})).arrayBuffer())));
    assert.equal((await send({ name: "ᚠᚢᚦ" })).status, 422);
  });

  console.log(`\n${n} checks passed`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
