// Run: npx tsx src/lib/__tests__/eventLanding.smoke.ts
//
// A meeting's link opens the room. FALA2026 (1 Dec 2026) was under way a day
// before its set time, so it was still 'scheduled', and both its links —
// /<slug> and /e/<slug> — showed the meeting's page (the start time, Add to
// calendar, and Start now for hosts only) instead of the meeting. Now a
// scheduled meeting's links go to the room, which holds people until the host
// arrives. The page stays for a meeting that is over, a paid one not yet live
// (tickets), a live stream it plays, and a ticket just paid for.
// Driven through the real middleware and page, with Clerk and KV stood in for.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "sk_test_event_landing";
process.env.KV_REST_API_URL = "https://kv.invalid";
process.env.KV_REST_API_TOKEN = "stub";

const g = globalThis as typeof globalThis & {
  __users: Record<string, { plan?: string; emails?: string[] }>;
  __who?: string;
};
g.__users = {
  user_owner: { plan: "pro", emails: ["owner@example.com"] },
  user_guest: { emails: ["guest@example.com"] },
};

let finished = false;
process.on("exit", (code) => {
  if (code === 0 && !finished) {
    console.error("exited before the last check — something never answered");
    process.exitCode = 1;
  }
});
let n = 0;
const t = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

async function main() {
  const { NextRequest } = await import("next/server");
  const { renderToStaticMarkup } = await import("react-dom/server");
  // This runner compiles JSX to React.createElement (Next does not need the global).
  (globalThis as { React?: unknown }).React = await import("react");
  const { eventStore } = await import("../eventStore");
  const { linkOpensRoom } = await import("../meetingLifecycle");
  const Page = (await import("../../app/e/[slug]/page")).default;
  const middleware = (await import("../../middleware")).default as unknown as (req: InstanceType<typeof NextRequest>, ev: unknown) => Promise<Response | undefined>;

  const now = new Date().toISOString();
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const make = (id: string, slug: string, over: Record<string, unknown> = {}) =>
    eventStore.create({
      id, slug, livekitRoom: slug, name: "FALA2026", ownerUserId: "user_owner", ownerEmail: "owner@example.com",
      state: "scheduled", scheduledAt: tomorrow, visibility: "public", waitingRoomEnabled: false, waitForHost: true,
      createdAt: now, updatedAt: now, roles: [], ...over,
    } as unknown as Parameters<typeof eventStore.create>[0]);
  await make("ev_fala", "fala2026-1n6u");
  await make("ev_named", "named-link", { livekitRoom: "room-x" });
  await make("ev_paid", "paid-show", { tickets: [{ id: "t1", name: "Seat", priceCents: 500, currency: "usd", active: true }] });
  await make("ev_done", "done-meeting", { state: "ended", endedAt: now });
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  // Everyone dropped ten minutes ago: they are coming back.
  await make("ev_emptied", "emptied-now", { state: "ended", endedBy: "room_empty", endedAt: ago(10) });
  // Emptied five hours ago: that meeting is over.
  await make("ev_emptied_old", "emptied-old", { state: "ended", endedBy: "room_empty", endedAt: ago(300) });
  // Ended on purpose by a host, ten minutes ago.
  await make("ev_ended_host", "ended-by-host", { state: "ended", endedBy: "host", endedAt: ago(10) });
  await make("ev_stream", "stream-show", { state: "live", streamlab: { hlsUrl: "https://cdn.test/live.m3u8" } });

  // Where /<slug> lands: the rewrite target, or null when the middleware leaves it.
  const short = async (slug: string) => {
    g.__who = undefined;
    const res = await middleware(new NextRequest(`https://neolinguameet.com/${slug}`, { headers: { host: "neolinguameet.com" } }), { waitUntil() {} });
    const to = res?.headers.get("x-middleware-rewrite");
    return to ? new URL(to).pathname + new URL(to).search : null;
  };
  // What /e/<slug> does: "redirect <to>" or the page's html.
  const page = async (slug: string, searchParams?: { ticket?: string }, who?: string) => {
    g.__who = who;
    try {
      return renderToStaticMarkup(await Page({ params: { slug }, searchParams }));
    } catch (err) {
      const digest = (err as { digest?: string }).digest ?? "";
      if (digest.startsWith("NEXT_REDIRECT")) return "redirect " + digest.split(";")[2];
      throw err;
    }
  };

  await t("a scheduled meeting's short link opens the room, even a day before its time", async () => {
    assert.equal(await short("fala2026-1n6u"), "/room/fala2026-1n6u?event=fala2026-1n6u");
    assert.equal(await short("named-link"), "/room/room-x?event=named-link", "the room's own name");
  });

  await t("its /e/ link goes to the short link (so the room), for a guest, a signed-out visitor and the host", async () => {
    for (const who of [undefined, "user_guest", "user_owner"]) {
      assert.equal(await page("fala2026-1n6u", undefined, who), "redirect /fala2026-1n6u", `who=${who}`);
    }
  });

  await t("the page stays where it is still needed: tickets to buy, a meeting over, a stream it plays, a ticket just paid", async () => {
    assert.equal(await short("paid-show"), "/e/paid-show");
    assert.match(await page("paid-show"), /Add to calendar/);
    assert.equal(await short("done-meeting"), "/e/done-meeting");
    assert.match(await page("done-meeting"), /This event has ended/);
    assert.match(await page("stream-show"), /live\.m3u8/);
    assert.match(await page("fala2026-1n6u", { ticket: "success" }), /Payment confirmed/);
  });

  await t("a meeting that emptied minutes ago opens its room again; one emptied hours ago, or ended by a host, shows its page", async () => {
    assert.equal(await short("emptied-now"), "/room/emptied-now?event=emptied-now");
    assert.equal(await page("emptied-now"), "redirect /emptied-now");
    assert.equal(await short("emptied-old"), "/e/emptied-old");
    assert.match(await page("emptied-old"), /This event has ended/);
    assert.equal(await short("ended-by-host"), "/e/ended-by-host");
    assert.match(await page("ended-by-host"), /This event has ended/);
  });

  await t("the rule both places use", async () => {
    assert.equal(linkOpensRoom({ state: "scheduled" }), true);
    assert.equal(linkOpensRoom({ state: "live" }), true);
    assert.equal(linkOpensRoom({ state: "waiting" }), true);
    assert.equal(linkOpensRoom({ state: "ended" }), false);
    assert.equal(linkOpensRoom({ state: "ended", isPermanent: true }), true);
    assert.equal(linkOpensRoom({ state: "archived" }), false);
    assert.equal(linkOpensRoom({ state: "scheduled", tickets: [{ active: false }] }), true, "no ticket on sale");
    assert.equal(linkOpensRoom({ state: "scheduled", tickets: [{ active: true }] }), false);
    const { REJOIN_WINDOW_MS } = await import("../meetingLifecycle");
    const t0 = Date.UTC(2026, 11, 1, 12);
    const emptied = (msAgo: number) => ({ state: "ended", endedBy: "room_empty", endedAt: new Date(t0 - msAgo).toISOString() });
    assert.equal(linkOpensRoom(emptied(REJOIN_WINDOW_MS - 1000), t0), true);
    assert.equal(linkOpensRoom(emptied(REJOIN_WINDOW_MS + 1000), t0), false);
    assert.equal(linkOpensRoom({ state: "ended", endedBy: "room_empty" }, t0), false, "no time recorded");
  });

  // An Android phone opening the short link from WhatsApp: a redirect to the
  // address the app claims, so Android opens the app without loading a page.
  const PHONE = {
    host: "neolinguameet.com", "sec-fetch-dest": "document", "sec-fetch-mode": "navigate", "sec-fetch-site": "none",
    "user-agent": "Mozilla/5.0 (Linux; Android 14; CPH2599) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36",
  };
  const open = async (path: string, over: Record<string, string> = {}, base = "https://neolinguameet.com") => {
    const res = await middleware(new NextRequest(base + path, { headers: { ...PHONE, ...over } }), { waitUntil() {} });
    const loc = res?.headers.get("location");
    return loc ? `${res!.status} ${new URL(loc).pathname}${new URL(loc).search}` : null;
  };

  await t("on an Android phone the short link redirects to the address the app opens", async () => {
    assert.equal(await open("/fala2026-1n6u"), "302 /room/fala2026-1n6u?event=fala2026-1n6u");
    assert.equal(await open("/named-link?utm=wa"), "302 /room/room-x?utm=wa&event=named-link");
    assert.equal(await open("/paid-show"), "302 /e/paid-show");
    assert.equal(await open("/fala2026-1n6u", { "sec-fetch-site": "cross-site" }), "302 /room/fala2026-1n6u?event=fala2026-1n6u", "from another site");
  });

  await t("a phone without the app ends on the page: never sent back to the short link", async () => {
    // /e/<slug> of an open room redirects to /<slug>; going there would loop.
    for (const slug of ["fala2026-1n6u", "named-link", "emptied-now", "paid-show", "done-meeting"]) {
      const to = (await open("/" + slug))!.replace("302 ", "");
      assert.equal(await open(to), null, `${slug}: ${to} is not redirected again`);
      if (to.startsWith("/e/")) assert.doesNotMatch(await page(slug), /^redirect/, slug);
    }
  });

  await t("a browser signed out by the app still opens the app", async () => {
    const was = g.__who;
    g.__who = "user_guest";
    assert.equal(await open("/fala2026-1n6u"), "302 /room/fala2026-1n6u?event=fala2026-1n6u");
    g.__who = was;
  });

  await t("everyone else keeps the short link as it was", async () => {
    const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile Safari/604.1";
    const desktop = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140 Safari/537.36";
    assert.equal(await open("/fala2026-1n6u", { "user-agent": iphone }), null, "iPhone");
    assert.equal(await open("/fala2026-1n6u", { "user-agent": desktop }), null, "computer");
    assert.equal(await open("/fala2026-1n6u", { "user-agent": PHONE["user-agent"].replace("CPH2599)", "CPH2599; wv)") }), null, "an app's own browser");
    assert.equal(await open("/fala2026-1n6u", { "sec-fetch-site": "same-origin" }), null, "already using the website");
    assert.equal(await open("/fala2026-1n6u", { "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin" }), null, "the router's data request");
    assert.equal(await open("/fala2026-1n6u", { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" }), null, "an iframe");
    assert.equal(await open("/fala2026-1n6u", { "sec-purpose": "prefetch;prerender" }), null, "a prefetch");
    assert.equal(await open("/fala2026-1n6u?noapp=1"), null, "the app did not open");
    assert.equal(await open("/fala2026-1n6u?from=app"), null, "opened by the app");
  });

  await t("a meeting whose owner keeps phones in the browser stays there", async () => {
    await make("ev_watch", "testify", { state: "live", browserOnPhones: true });
    assert.equal(await open("/testify"), null);
    assert.equal(await short("testify"), "/room/testify?event=testify");
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
