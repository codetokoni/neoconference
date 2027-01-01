// Run: npx tsx src/lib/__tests__/new-year.smoke.ts
//
// The New Year 2027 cards (src/lib/comms/new-year), through the real admin
// routes, scheduler hook, webhook and card pages, next to Christmas's. Clerk,
// KV and R2 are the stubs, Resend and KingsChat are answered by a fake fetch,
// and any other address is refused, so nothing can leave this machine.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import "./apiV1-stubs/install";

(process.env as Record<string, string>).NODE_ENV = "test";

process.env.CLERK_SECRET_KEY = "sk_test_newyear_0123456789";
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
  const { PACE } = await import("../comms/greetings/engine");
  const { christmas } = await import("../comms/christmas/campaign");
  const { newYear: x } = await import("../comms/new-year/campaign");
  const w = await import("../comms/new-year/words");
  const { loadKit } = await import("../comms/new-year/kit");
  const all = await import("../comms/greetings/all");
  const cards = x.cards;
  const core = await import("../comms/christmas/core");
  const prefs = await import("../comms/prefs");
  const sends = await import("../comms/sends");
  const hook = await import("../comms/webhook");
  const forget = await import("../comms/forget");
  const { kv } = await import("../kv");
  const R = {
    enroll: await import("../../app/api/admin/mfa/enroll/route"),
    confirmMfa: await import("../../app/api/admin/mfa/confirm/route"),
    verify: await import("../../app/api/admin/mfa/verify/route"),
    team: await import("../../app/api/admin/team/route"),
    roles: await import("../../app/api/admin/roles/route"),
    api: await import("../../app/api/admin/comms/new-year/route"),
    sample: await import("../../app/api/admin/comms/new-year/sample/route"),
    unsub: await import("../../app/api/comms/unsubscribe/route"),
    page: await import("../../app/card/[token]/route"),
    image: await import("../../app/card/[token]/image/route"),
  };
  PACE.email.everyMs = 0;
  PACE.kingschat.everyMs = 0;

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
  const act = (body: Record<string, unknown>, who = "owner") => call(who, R.api.POST as never, body);


  /** As if on New Year's morning in Lagos, with the approved artwork. */
  async function fresh(users: Record<string, U>, o: { at?: string; kit?: string } = {}) {
    for (const key of [...g.__kvStore.keys()]) if (/^neo:(newyear|xmas|comms|kc):/.test(key)) g.__kvStore.delete(key);
    g.__users = { owner: { emails: ["owner@church.org"], first: "Olu", metadata: kc("kc-sender") }, helper: { emails: ["helper@church.org"], first: "Hal" }, ...structuredClone(users) };
    mails = [];
    chats = [];
    onMail = () => null;
    onChat = () => null;
    process.env.NEW_YEAR_KIT_DIR = o.kit ?? approved;
    setTime(o.at ?? "2027-01-01T09:00:00Z");
    await kv.set("neo:kc:tokens:owner", { accessToken: "kc-access-token", refreshToken: "r", expiresAt: Date.now() + 9e8 });
    await kv.set(cards.keyIn("production", "config"), { kcSender: "owner", kcTestedAt: Date.now(), testers: [], excluded: ["owner", "helper"] });
  }
  const both = { email: true, kingschat: true };
  async function tryConfirm(o: { channels?: typeof both; at?: number | null; endsAt?: number | null } = {}) {
    const d = (await x.dryRun(true))!;
    const channels = o.channels ?? both;
    const n = (channels.email ? d.eligible.email : 0) + (channels.kingschat ? d.eligible.kingschat : 0);
    return x.confirmCampaign({ channels, at: o.at ?? null, endsAt: o.endsAt ?? null, words: `SEND ${n}`, dryRunId: d.id, totals: d.eligible }, "owner");
  }
  async function confirm(o: Parameters<typeof tryConfirm>[0] = {}) {
    const r = await tryConfirm(o);
    assert.ok("campaign" in r, JSON.stringify(r));
  }
  const run = () => sends.runCommsDispatch(20_000);
  const counts = async () => (await x.overview()).counts;
  const linkOf = (h: Hit) => /https:\/\/\S+\/card\/([\w-]{43})/.exec(String(JSON.stringify(h.body)))![1];
  const jpegOf = (h: Hit) => Buffer.from((h.body.attachments as Array<{ content: string }>)[0].content, "base64");
  const open = async (token: string) => R.page.GET(new Request("https://x.test/card/x"), { params: { token } });
  const ada: U = { emails: ["ada@home.org"], first: "Adaeze", metadata: kc("kc-ada") };
  const bola: U = { emails: ["bola@home.org"], first: "Bọ́lá", metadata: kc("kc-bola") };

  console.log("artwork and words");
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const shipped = await loadKit(join(process.cwd(), "assets", "new-year-2027"), "NeoLinguaMeet");
  const pixels = async (b: Buffer) => {
    const img = await loadImage(b);
    const c = createCanvas(img.width, img.height).getContext("2d");
    c.drawImage(img, 0, 0);
    return { w: img.width, h: img.height, d: c.getImageData(0, 0, img.width, img.height).data };
  };
  /** First and last row where two pictures really differ. */
  const changed = (a: Awaited<ReturnType<typeof pixels>>, b: typeof a): [number, number] => {
    let top = a.h, low = -1;
    for (let y = 0; y < a.h; y++) for (let i = y * a.w * 4; i < (y + 1) * a.w * 4; i += 4) if (Math.abs(a.d[i] - b.d[i]) + Math.abs(a.d[i + 1] - b.d[i + 1]) > 60) { top = Math.min(top, y); low = y; break; }
    return [top, low];
  };
  await t("the name changes in the picture; everything else on the card stays as drawn", async () => {
    const [v, a] = await Promise.all([shipped.draw("Victor"), shipped.draw("Amara")]);
    const [pv, pa] = [await pixels(v.jpeg), await pixels(a.jpeg)];
    assert.deepEqual([pv.w, pv.h], [shipped.width, shipped.height]);
    const [top, low] = changed(pv, pa);
    assert.ok(top > 0 && low > top && low - top < pv.h * 0.12, `only the name's row may change: ${top}-${low}`);
    assert.deepEqual((await shipped.draw("Victor")).jpeg, v.jpeg, "the same name draws the same card");
  });
  await t("the approved words, exactly", async () => {
    const c = w.newYearCopy("Victor", "NeoLinguaMeet");
    assert.equal(c.subject, "Happy New Year 2027, Victor! A card from NeoLinguaMeet");
    assert.equal(
      w.newYearChat(c, { origin: "https://a.org", cardUrl: "https://a.org/card/x" }),
      "Happy New Year 2027, Victor! 🎉\n\nGod will preserve you as you walk\nthrough the thickest darkness.\nYou are preserved forever.\nYou are preserved in Jesus Christ.\n\nWith love,\nThe NeoLinguaMeet Team\n\nOpen your New Year card\nhttps://a.org/card/x",
    );
    const m = w.newYearEmail(w.newYearCopy("O'Brien", "NeoLinguaMeet"), await shipped.draw("O'Brien"), { origin: "https://a.org", unsubscribeUrl: "https://a.org/u?a=1&b=2" });
    // The supplied templates, filled in, are exactly what goes out.
    const kit = join(process.cwd(), "assets", "new-year-2027", "NeoLinguaMeet");
    const given = JSON.parse(readFileSync(join(kit, "Campaign.json"), "utf8")) as { alt: string; email: { subject: string; text: string; contentId: string }; kingschat: { textWithLink: string } };
    const fill = (s: string, name: string, unsub = "https://a.org/u?a=1&b=2") => s.replaceAll("{{name}}", name).replaceAll("{{unsubscribeUrl}}", unsub).replaceAll("{{cardUrl}}", "https://a.org/card/x").replaceAll("\r\n", "\n").trim();
    assert.equal(m.html, fill(readFileSync(join(kit, "Email_template.html"), "utf8"), "O&#39;Brien", "https://a.org/u?a=1&amp;b=2"));
    assert.equal(m.text, fill(given.email.text, "O'Brien"));
    assert.equal(w.newYearChat(c, { origin: "https://a.org", cardUrl: "https://a.org/card/x" }), fill(given.kingschat.textWithLink, "Victor"));
    assert.deepEqual([c.alt, c.subject, m.attachments[0].contentId], [fill(given.alt, "Victor"), fill(given.email.subject, "Victor"), given.email.contentId]);
    assert.ok(m.html.includes("O&#39;Brien") && m.html.includes("u?a=1&amp;b=2") && !m.html.includes("{{"));
    assert.throws(() => w.newYearChat(c, { origin: "https://a.org", cardUrl: "https://b.org/card/x" }));
  });
  await t("names: chosen, then first, then full, then KingsChat; never an address, handle or id", async () => {
    const of = (p: Parameters<typeof shipped.resolveName>[0]) => shipped.resolveName(p).name;
    assert.equal(of({ preferredName: "Vic", firstName: "Victor", fullName: "Victor Obi" }), "Vic");
    assert.equal(of({ firstName: "Victor", fullName: "Victor Obi" }), "Victor");
    assert.equal(of({ fullName: "Victor Obi", kcProfileName: "Vee" }), "Victor Obi");
    assert.equal(of({ kcProfileName: "Vee" }), "Vee");
    for (const bad of ["user123", "ada@home.org", "", "   ", "guest", "null", "https://x.org", "user_2abCdEf"]) assert.equal(of({ firstName: bad }), "Friend", bad);
    assert.equal(of({ fullName: "ada", email: "ada@home.org" }), "Friend");
    assert.equal(of({ fullName: "adao", username: "adao" }), "Friend");
  });
  await t("a name that is also a username is printed, tidied; ids, addresses and mailboxes never are", async () => {
    for (const [from, to] of [["Victoragbasa", "Victoragbasa"], ["ada_obi77", "Ada Obi"], ["grace.eze", "Grace Eze"], ["McDonald", "McDonald"]]) assert.equal(w.shownName([from]), to);
    for (const bad of ["ada@home.org", "user123", "user_2abCdEf", "x7k2p", "12345", "info", "New user", "https://x.org", "5f2b9c1d8e7a4b3c2d1e0f", "", null]) assert.equal(w.shownName([bad]), null, String(bad));
    assert.equal(w.shownName(["guest", "bola_ade"]), "Bola Ade");
  });
  await t("long, accented, Yoruba, right-to-left and CJK names print; what cannot print is held", async () => {
    for (const name of ["Adaeze Nwachukwu-Chukwunonso Ikenna", "Bọ́lá Ọláńrewájú", "أمينة", "אֲבִיגַיִל", "王晓明", "김민수", "Zoë Çelik", "Ирина"]) {
      assert.ok(shipped.drawable(name), name);
      assert.ok((await shipped.draw(name)).jpeg.length > 10_000, name);
    }
    assert.equal(shipped.drawable("ᚠᚢᚦ"), false);
    await assert.rejects(shipped.draw("ᚠᚢᚦ"), { name: "CardRenderError" });
  });

  console.log("draft, permissions and confirmation");
  await t("earlier artwork can be tested but never launched", async () => {
    await fresh({ ada }, { kit: older });
    assert.equal(shipped.problem, null, "the shipped kit is the approved one");
    {
      assert.deepEqual((await x.readiness(await x.getConfig())).missing, { email: ["artwork_not_approved"], kingschat: ["artwork_not_approved"] });
      assert.deepEqual(await tryConfirm(), { error: "not_ready", missing: ["artwork_not_approved"] });
    }
    await run();
    assert.equal(mails.length + chats.length, 0);
    assert.ok("outcome" in (await x.sendTest("owner", "email", { self: true })));
  });
  await t("draft: a tick, a count and the page send nothing; others are refused", async () => {
    await fresh({ ada });
    await enroll("owner");
    assert.equal((await call(undefined, R.api.GET as never)).status, 401);
    const d = (await act({ action: "dryRun", restart: true })).body.dryRun as { eligible: unknown; accounts: number; unreachable: number };
    assert.deepEqual([d.eligible, d.accounts, d.unreachable], [{ email: 1, kingschat: 1 }, 3, 0]);
    await run();
    const v = await call("owner", R.api.GET as never);
    assert.deepEqual([v.body.phase, mails.length + chats.length], ["draft", 0]);
    const role = await call("owner", R.roles.POST as never, { name: "Comms", permissions: ["notifications:send"] });
    assert.equal((await call("owner", R.team.POST as never, { email: "helper@church.org", roleId: (role.body.role as { id: string }).id })).status, 201);
    await enroll("helper");
    for (const action of ["confirm", "test", "testSelf", "config", "resume", "retry"]) assert.equal((await act({ action }, "helper")).body.error, "owner_only", action);
  });
  await t("confirming needs a fresh code, the exact number of messages and the totals shown", async () => {
    await fresh({ ada }, { at: "2027-01-01T11:00:00Z" });
    await stepUp("owner");
    const d = (await x.dryRun(true))!;
    const good = { action: "confirm", channels: both, at: null, words: "SEND 2", dryRunId: d.id, totals: d.eligible };
    assert.equal((await act({ ...good, words: "SEND 1" })).body.error, "wrong_words");
    assert.equal((await act({ ...good, words: "SEND 8", totals: { email: 7, kingschat: 1 } })).body.error, "totals_changed");
    assert.equal((await act({ ...good, endsAt: Date.parse("2027-02-01T00:00:00Z") })).body.error, "bad_end");
    skew += 61 * 60_000;
    assert.equal((await act(good)).body.error, "step_up_required");
    assert.equal(await x.getCampaign(), null);
  });
  await t("a test to myself goes to me only, marked, and leaves the campaign a draft", async () => {
    await fresh({ ada }, { at: "2027-01-01T14:00:00Z" });
    await stepUp("owner");
    const r = await act({ action: "testSelf", channel: "both", uid: "ada" });
    // The owner is the KingsChat sender here, and nobody can message themselves.
    assert.deepEqual(r.body.results, { email: "accepted", kingschat: "is_sender" });
    assert.deepEqual(mails.map((m) => m.to), ["owner@church.org"]);
    assert.ok(String(mails[0].body.subject).startsWith("[Test] Happy New Year 2027, Olu!"));
    assert.deepEqual([(await x.overview()).phase, (await counts()).email.accepted], ["draft", 0]);
  });

  console.log("sending");
  await t("one email and one KingsChat message each, whatever runs at once or again", async () => {
    await fresh({ ada, bola, noname: { emails: ["user77@home.org"], username: "user77" }, chosen: { emails: ["c@home.org"], first: "Christopher", metadata: { meetingName: "Chris" } } });
    await confirm();
    await Promise.all([run(), run(), x.run(20_000), x.run(20_000)]);
    await run();
    await confirm();
    await run();
    assert.deepEqual(mails.map((m) => m.to).sort(), ["ada@home.org", "bola@home.org", "c@home.org", "user77@home.org"]);
    assert.deepEqual(chats.map((m) => m.to).sort(), ["kc-ada", "kc-bola"]);
    const subject = (to: string) => mails.find((m) => m.to === to)!.body.subject;
    assert.equal(subject("user77@home.org"), "Happy New Year 2027, Friend! A card from NeoLinguaMeet");
    assert.equal(subject("c@home.org"), "Happy New Year 2027, Chris! A card from NeoLinguaMeet");
    assert.equal((await x.overview()).phase, "done");
    assert.match(mails[0].headers["idempotency-key"], /^new-year-2027-[0-9a-f]{64}$/);
    const h = mails[0].body.headers as Record<string, string>;
    assert.ok(h["List-Unsubscribe"].includes("/api/comms/unsubscribe?t=") && h["List-Unsubscribe-Post"] === "List-Unsubscribe=One-Click");
  });
  await t("the attached picture, the stored one and the private download are the same bytes, and nobody else's", async () => {
    const [ma, mb] = ["ada@home.org", "bola@home.org"].map((to) => mails.find((m) => m.to === to)!);
    const [ca, cb] = ["kc-ada", "kc-bola"].map((to) => linkOf(chats.find((m) => m.to === to)!));
    const a = (ma.body.attachments as Array<Record<string, string>>)[0];
    assert.deepEqual([a.content_id, a.content_type, a.filename], ["neolinguameet-new-year-2027", "image/jpeg", "NeoLinguaMeet_New_Year_2027.jpg"]);
    assert.ok(String(ma.body.html).includes('src="cid:neolinguameet-new-year-2027"'));
    for (const [m, token] of [[ma, ca], [mb, cb]] as const) {
      const res = await R.image.GET(new Request("https://x.test/i?download=1"), { params: { token } });
      assert.equal(res.headers.get("content-disposition"), 'attachment; filename="NeoLinguaMeet_New_Year_2027.jpg"');
      assert.deepEqual(Buffer.from(await res.arrayBuffer()), jpegOf(m));
    }
    assert.equal([...g.__r2Bytes.keys()].filter((k) => k.includes("new-year/2027/")).length >= 4, true);
    assert.notEqual(ca, cb);
    const [top, low] = changed(await pixels(jpegOf(ma)), await pixels(jpegOf(mb)));
    assert.ok(low > top, "different names are drawn");
  });
  await t("no address, KingsChat id, name, link or key in the records or logs", async () => {
    const stored = JSON.stringify([...g.__kvStore].filter(([key]) => key.startsWith("neo:newyear:") && !/:cards$|:card:/.test(key)).map(([key, v]) => [key, v instanceof Set ? [...v] : v instanceof Map ? [...v] : v]));
    setTime("2027-01-01T16:00:00Z");
    await stepUp("owner");
    g.__who = "owner";
    const csv = await (await R.api.GET(new Request("https://x.test/api?report=csv", { headers: { cookie: `neo_admin_mfa=${jar.owner}` } }))).text();
    assert.ok(csv.includes('"ada","email","accepted"') && csv.includes('"total","email","accepted","4"'));
    for (const secret of ["ada@home.org", "kc-ada", "Bọ́lá", linkOf(chats[0]), "kc-access-token", "re_test_fake"]) assert.ok(!(stored + logs.join("\n") + csv).includes(secret), secret);
  });
  await t("who is left out, and why", async () => {
    await fresh({
      ada, twin: { emails: ["twin@home.org"], first: "Taiwo", metadata: kc("kc-ada") },
      ph: { emails: ["kc_9@kc.neoconference.app"], first: "Ph" }, unv: { unverified: ["unv@home.org"], first: "Unv" },
      gone: { emails: ["gone@home.org"], banned: true, metadata: kc("kc-gone") }, rune: { emails: ["rune@home.org"], first: "ᚠᚢᚦ", metadata: kc("kc-rune") },
      quiet: { emails: ["quiet@home.org"], first: "Quincy", metadata: kc("kc-quiet") }, bounce: { emails: ["bounce@home.org"], first: "Bee" },
    });
    await prefs.updatePrefs("quiet", { greetings: { email: false, kingschat: false } }, "settings" as never);
    await kv.set("neo:comms:bounced:bounce@home.org", "1");
    const d = (await x.dryRun(true))!;
    assert.deepEqual(d.eligible, { email: 2, kingschat: 1 });
    assert.deepEqual(d.skipped.email, { excluded: 2, placeholder_email: 1, email_not_verified: 1, suspended: 1, name_needs_review: 1, opted_out: 1, suppressed: 1 });
    assert.deepEqual([d.namesNeedingReview, d.unreachable], [1, 2]);
    await confirm();
    await run();
    assert.deepEqual([mails.length, chats.length], [2, 1], "the count is what is sent");
  });
  await t("unsubscribing or being disabled after queueing is respected", async () => {
    await fresh({ ada, bola, dan: { emails: ["dan@home.org"], first: "Daniel" } });
    await confirm({ at: Date.parse("2027-01-01T10:00:00Z") });
    await run();
    assert.deepEqual([(await x.overview()).phase, mails.length], ["scheduled", 0]);
    const url = new URL(prefs.oneClickUrl("https://www.neolinguameet.com", "ada", "greetings"));
    assert.ok((await R.unsub.POST(new Request(url, { method: "POST" }) as never)).status < 300);
    g.__users.dan.banned = true;
    skew += 61 * 60_000;
    await run();
    assert.deepEqual(mails.map((m) => m.to), ["bola@home.org"]);
    assert.equal((await counts()).email.skipped.opted_out, 1);
    assert.equal((await counts()).email.skipped.suspended, 1);
  });
  await t("one channel failing never repeats the other; only confirmed failures are retried", async () => {
    await fresh({ ada, bola });
    onMail = (h) => (h.to === "ada@home.org" ? Response.json({ name: "validation_error" }, { status: 422 }) : Promise.reject(new Error("socket hang up")));
    await confirm();
    for (let i = 0; i < 3; i++) await run();
    let c = await counts();
    assert.deepEqual([c.email.failed, c.email.unknown, chats.length], [1, 1, 2]);
    onMail = () => null;
    assert.equal(await x.retryFailed("email"), 1);
    await confirm(); // and the whole thing confirmed again
    await run();
    c = await counts();
    assert.deepEqual([mails.filter((m) => m.to === "ada@home.org").length, mails.filter((m) => m.to === "bola@home.org").length, chats.length, c.email.accepted, c.email.unknown], [2, 1, 2, 1, 1]);
    const [m1, m2] = mails.filter((m) => m.to === "ada@home.org");
    assert.deepEqual([m1.body, m1.headers["idempotency-key"]], [m2.body, m2.headers["idempotency-key"]], "a retry is the same message");
  });
  await t("a worker that stops after claiming leaves it uncertain, never sent twice", async () => {
    await fresh({ ada });
    await confirm({ channels: { email: true, kingschat: false }, at: Date.parse("2027-01-01T10:00:00Z") });
    await run();
    skew += 61 * 60_000;
    await kv.set(cards.keyIn("production", "claim:email:ada:1"), "1");
    await run();
    await run();
    assert.deepEqual([mails.length, (await counts()).email.unknown], [0, 1]);
  });
  await t("pause holds, resume goes on, cancel ends it", async () => {
    await fresh({ ada, bola });
    await confirm({ channels: { email: true, kingschat: false }, at: Date.parse("2027-01-01T10:00:00Z") });
    await run();
    await x.controlCampaign("pause");
    skew += 61 * 60_000;
    await run();
    assert.equal(mails.length, 0);
    await x.controlCampaign("resume");
    onMail = async () => { await x.controlCampaign("cancel"); return null as never; };
    PACE.email.atOnce = 1;
    await run();
    PACE.email.atOnce = 3;
    await run();
    const c = await counts();
    assert.deepEqual([mails.length, c.email.accepted, c.email.cancelled], [1, 1, 1]);
  });

  console.log("when");
  await t("1 January in Lagos, to the millisecond", async () => {
    await fresh({ ada }, { at: "2026-12-31T22:59:00Z" });
    assert.deepEqual(await tryConfirm(), { error: "too_early" });
    await confirm({ at: Date.parse("2026-12-31T23:00:00Z") });
    await run();
    assert.equal(mails.length + chats.length, 0);
    setTime("2026-12-31T23:00:01Z");
    await run();
    assert.deepEqual([mails.length, chats.length], [1, 1]);
  });
  await t("a missed day sends nothing until a later last day is chosen; then only to those still waiting", async () => {
    await fresh({ ada, bola }, { at: "2027-01-01T22:30:00Z" });
    onChat = () => new Response("{}", { status: 429, headers: { "retry-after": "3000" } });
    await confirm();
    await run();
    setTime("2027-01-01T23:00:01Z");
    onChat = () => null;
    chats = [];
    await run();
    assert.deepEqual([(await counts()).kingschat.expired, (await counts()).email.accepted, chats.length], [2, 2, 0]);
    assert.deepEqual(await tryConfirm(), { error: "too_late" });
    await confirm({ endsAt: Date.parse("2027-01-03T23:00:00Z") });
    await run();
    setTime("2027-01-02T12:00:00Z");
    await run();
    assert.deepEqual([mails.length, chats.map((m) => m.to).sort()], [2, ["kc-ada", "kc-bola"]]);
  });
  await t("a long KingsChat queue carries on for days without the page, and stops on the last one", async () => {
    await fresh({ ada, bola });
    onChat = () => new Response("{}", { status: 429, headers: { "retry-after": "3600" } });
    await confirm({ endsAt: Date.parse("2027-01-04T23:00:00Z") });
    await run();
    setTime("2027-01-03T12:00:00Z");
    assert.equal((await x.overview()).phase, "sending");
    setTime("2027-01-04T23:00:01Z");
    onChat = () => null;
    chats = [];
    await run();
    assert.deepEqual([chats.length, (await counts()).kingschat.expired], [0, 2]);
  });

  console.log("cards and history");
  await t("new artwork replaces cards nobody was sent, and keeps every one that was", async () => {
    await fresh({ ada, bola }, { kit: older });
    await x.sendTest("owner", "email", { self: true });
    const before = (await kv.hget<{ obj: string }>(cards.keyIn("production", "cards"), "owner"))!.obj;
    process.env.NEW_YEAR_KIT_DIR = approved;
    await x.sendTest("owner", "email", { self: true });
    const after = (await kv.hget<{ obj: string; rev: string }>(cards.keyIn("production", "cards"), "owner"))!;
    assert.ok(after.obj !== before && after.rev === "personalized-v3");
    // ada's email goes; her KingsChat is still waiting when the artwork changes again.
    onChat = () => new Response("{}", { status: 429, headers: { "retry-after": "60" } });
    await confirm();
    await run();
    const sent = (await kv.hget<{ obj: string }>(cards.keyIn("production", "cards"), "ada"))!.obj;
    process.env.NEW_YEAR_KIT_DIR = older;
    onChat = () => null;
    chats = [];
    skew += 61_000;
    await run();
    assert.equal((await kv.hget<{ obj: string }>(cards.keyIn("production", "cards"), "ada"))!.obj, sent);
    assert.deepEqual([mails.filter((m) => m.to === "ada@home.org").length, chats.length], [1, 2]);
  });
  await t("a private link: page, download button, nothing recorded, and no use to anyone else", async () => {
    await fresh({ ada });
    await confirm();
    await run();
    const token = linkOf(chats[0]);
    const before = JSON.stringify([...g.__kvStore.keys()]);
    const page = await open(token);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.ok(html.includes(">Download Card</a>") && !html.includes("<script") && !/og:[^>]*Adaeze/.test(html) && !/<title>[^<]*Adaeze/.test(html));
    assert.match(page.headers.get("cache-control")!, /no-store/);
    assert.match(page.headers.get("x-robots-tag")!, /noindex/);
    assert.equal(page.headers.get("referrer-policy"), "no-referrer");
    assert.equal(JSON.stringify([...g.__kvStore.keys()]), before);
    assert.ok(!before.includes(token));
    assert.equal(await christmas.cards.openCard(token), null, "not a Christmas card");
    for (const bad of ["A".repeat(43), "../../etc", token.slice(1) + "A"]) assert.equal((await open(bad)).status, 404);
    process.env.VERCEL_ENV = "preview";
    assert.equal((await open(token)).status, 404, "another environment");
    process.env.VERCEL_ENV = "production";
    skew += 30 * 24 * 60 * 60_000 + 1000;
    assert.equal((await open(token)).status, 404, "after 30 days");
    assert.equal((await x.purge()).cards, 1);
  });
  await t("Christmas is untouched: its records stay, its links open, and it blocks nobody", async () => {
    await fresh({ ada });
    const xmas = await christmas.cards.ensureCard("production", "ada", "Adaeze");
    await kv.hset(christmas.cards.keyIn("production", "rows:email"), { ada: JSON.stringify({ s: "accepted", a: 0, n: 1, t: 1 }) });
    await kv.hset(christmas.cards.keyIn("production", "contact:email"), { x: "ada" });
    const snap = () => JSON.stringify([...g.__kvStore].filter(([key]) => key.startsWith("neo:xmas:")).map(([key, v]) => [key, v instanceof Map ? [...v] : v]));
    const was = snap();
    await confirm();
    await run();
    assert.deepEqual([mails.length, chats.length, snap()], [1, 1, was]);
    const page = await open(xmas.url.split("/").pop()!);
    assert.equal(page.status, 200);
    assert.ok((await page.text()).includes("A Christmas card from"));
    assert.notEqual(linkOf(chats[0]), xmas.url.split("/").pop());
  });
  await t("delivery reports count once and only for the card they name", async () => {
    await fresh({ ada });
    await confirm({ channels: { email: true, kingschat: false } });
    await run();
    const report = (type: string, event: string, email = `re_${mid}`) => hook.ingestWebhook(event, JSON.stringify({ type: `email.${type}`, data: { email_id: email, to: ["ada@home.org"], subject: "Happy New Year 2027, Adaeze!" } }));
    await report("delivered", "evt_ny_1");
    assert.equal((await report("delivered", "evt_ny_1")).duplicate, true);
    await report("delivered", "evt_ny_2");
    await report("bounced", "evt_ny_3", "re_other");
    await report("complained", "evt_ny_4");
    assert.deepEqual((await x.overview()).reports, { delivered: 1, bounced: 0, complained: 1 });
    assert.deepEqual((await christmas.overview()).reports, { delivered: 0, bounced: 0, complained: 0 });
    assert.ok(!/Adaeze|ada@home/.test(JSON.stringify(g.__kvStore.get("neo:comms:events"))));
    assert.equal((await prefs.getPrefs("ada")).categories.greetings.email, false);
  });
  await t("deleting the account removes the card and keeps nameless counts", async () => {
    await fresh({ ada });
    await confirm();
    await run();
    const token = linkOf(chats[0]);
    await forget.forgetCommsUser("ada", ["ada@home.org"]);
    assert.equal((await open(token)).status, 404);
    assert.deepEqual([(await counts()).email.accepted, (await counts()).kingschat.accepted], [1, 1]);
    assert.equal(await all.findCard(token), null);
  });
  await t("the sample draws the typed name and refuses what it cannot print", async () => {
    setTime("2027-01-20T09:00:00Z");
    await stepUp("owner");
    const send = (body: unknown) => {
      g.__who = "owner";
      return R.sample.POST(new Request("https://x.test/api", { method: "POST", headers: { cookie: `neo_admin_mfa=${jar.owner}` }, body: JSON.stringify(body) }));
    };
    assert.ok(core.isJpeg(Buffer.from(await (await send({ name: "Victor" })).arrayBuffer())));
    assert.equal((await send({ name: "ᚠᚢᚦ" })).status, 422);
  });

  console.log(`\n${n} checks passed`);
}

/**
 * A stand-in kit: the shipped artwork under another revision and size, so the
 * sending can be tested whichever edition is shipped. Never leaves this test.
 */
const made: string[] = [];
function standIn(revision: string): string {
  const real = join(process.cwd(), "assets", "new-year-2027");
  const dir = mkdtempSync(join(tmpdir(), "ny-kit-"));
  made.push(dir);
  mkdirSync(join(dir, "NeoLinguaMeet"));
  mkdirSync(join(dir, "fonts"));
  cpSync(join(real, "fonts", "coverage.json"), join(dir, "fonts", "coverage.json"));
  writeFileSync(join(dir, "NeoLinguaMeet", "Campaign.json"), JSON.stringify({ ...JSON.parse(readFileSync(join(real, "NeoLinguaMeet", "Campaign.json"), "utf8")), templateRevision: revision }));
  const from = (f: string) => JSON.stringify(pathToFileURL(join(real, f)).href);
  writeFileSync(join(dir, "render.mjs"), `export { resolveName } from ${from("render.mjs")};\nexport const WIDTH = 1024, HEIGHT = 1536;\n`);
  writeFileSync(
    join(dir, "compose.mjs"),
    `import { createRequire } from "node:module";
import { prepareGreeting as real } from ${from("compose.mjs")};
const { createCanvas, loadImage } = createRequire(${from("compose.mjs")})("@napi-rs/canvas");
export async function prepareGreeting(o) {
  const g = await real(o);
  const c = createCanvas(1024, 1536);
  c.getContext("2d").drawImage(await loadImage(g.file().content), 0, 0, 1024, 1536);
  const jpeg = await c.encode("jpeg", 90);
  return { name: g.name, salutation: g.salutation, width: 1024, height: 1536, file: () => ({ content: Buffer.from(jpeg) }) };
}
`,
  );
  return dir;
}
const approved = join(process.cwd(), "assets", "new-year-2027");
const older = standIn("personalized-v1");
const tidyUp = () => made.forEach((d) => rmSync(d, { recursive: true, force: true }));

main().then(
  () => {
    tidyUp();
    process.exit(0);
  },
  (e) => {
    console.error(e);
    tidyUp();
    process.exit(1);
  },
);
