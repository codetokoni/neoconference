// Run: npx tsx src/lib/__tests__/earlyEnd.smoke.ts
//
// Ending a meeting before its set time (stillAhead, src/lib/meetingLifecycle.ts).
// FALA2026 was set for 2 Dec 2026 at 09:00 UTC and held a day early; a host
// ended that early run, the meeting became 'ended' for good, and its link
// would have shown "This event has ended" to everyone arriving at the set
// time. Every way a meeting ends — the End button, LiveKit closing the room,
// the sweep of rooms that are gone — now leaves an early run 'scheduled' for
// its time; a meeting whose time has come ends as before. Driven through the
// real routes, with Clerk, KV and LiveKit stood in for.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "sk_test_early_end";
process.env.PLATFORM_OWNER_EMAILS = "platform@example.com";
process.env.ADMIN_EMAILS = "";
process.env.KV_REST_API_URL = "https://kv.invalid";
process.env.KV_REST_API_TOKEN = "stub";
process.env.NEXT_PUBLIC_LIVEKIT_URL = "wss://lk.test";
process.env.LIVEKIT_API_KEY = "lk";
process.env.LIVEKIT_API_SECRET = "lk_secret_that_is_long_enough_for_hs256";

const g = globalThis as typeof globalThis & {
  __users: Record<string, { plan?: string; emails?: string[] }>;
  __who?: string;
  __rooms?: Array<{ name: string }>;
};
g.__users = { user_owner: { plan: "pro", emails: ["owner@example.com"] } };
g.__rooms = [];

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
  const { AccessToken } = await import("livekit-server-sdk");
  const { eventStore } = await import("../eventStore");
  const { stillAhead } = await import("../meetingLifecycle");
  const { runMeetingSweep } = await import("../meetingSweep");
  const end = (await import("../../app/api/events/[id]/end/route")).POST;
  const webhookRoute = (await import("../../app/api/livekit/webhook/route")).POST;

  const now = new Date().toISOString();
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
  const make = (id: string, scheduledAt: string, over: Record<string, unknown> = {}) =>
    eventStore.create({
      id, slug: id, livekitRoom: id, name: "FALA2026", ownerUserId: "user_owner", ownerEmail: "owner@example.com",
      state: "live", scheduledAt, startedAt: new Date(Date.now() - 3_600_000).toISOString(),
      visibility: "public", waitingRoomEnabled: false, waitForHost: true, createdAt: now, updatedAt: now, roles: [], ...over,
    } as unknown as Parameters<typeof eventStore.create>[0]);
  const endIt = async (id: string) => {
    g.__who = "user_owner";
    const res = await end(new NextRequest(`https://neolinguameet.com/api/events/${id}/end`, { method: "POST" }), { params: Promise.resolve({ id }) });
    assert.equal(res.status, 200, await res.clone().text());
  };
  const roomFinished = async (room: string) => {
    const body = JSON.stringify({ event: "room_finished", room: { name: room }, createdAt: String(Math.floor(Date.now() / 1000)) });
    const at = new AccessToken("lk", process.env.LIVEKIT_API_SECRET!);
    at.sha256 = createHash("sha256").update(body).digest("base64");
    const res = await webhookRoute(new NextRequest("https://neolinguameet.com/api/livekit/webhook", { method: "POST", headers: { authorization: await at.toJwt(), "content-type": "application/webhook+json" }, body }));
    assert.equal(res.status, 200);
  };
  const state = async (id: string) => {
    const ev = (await eventStore.byId(id))!;
    return { state: ev.state, endedBy: ev.endedBy ?? null };
  };

  await t("a host ending a run a day before the set time leaves the meeting scheduled for it", async () => {
    await make("fala_early", inHours(19));
    await endIt("fala_early");
    assert.deepEqual(await state("fala_early"), { state: "scheduled", endedBy: null });
  });

  await t("so does LiveKit closing the room after an early run, and the sweep of a room that is gone", async () => {
    await make("fala_empty", inHours(19));
    await roomFinished("fala_empty");
    assert.deepEqual(await state("fala_empty"), { state: "scheduled", endedBy: null });
    await make("fala_gone", inHours(19), { updatedAt: new Date(Date.now() - 5 * 3_600_000).toISOString() });
    const sweep = await runMeetingSweep({ graceMs: 0 });
    assert.ok(sweep.endedSlugs.includes("fala_gone"), JSON.stringify(sweep));
    assert.deepEqual(await state("fala_gone"), { state: "scheduled", endedBy: null });
  });

  await t("a meeting whose time has come ends as before, each way", async () => {
    await make("due_host", inHours(-1));
    await endIt("due_host");
    assert.deepEqual(await state("due_host"), { state: "ended", endedBy: "host" });
    await make("due_empty", inHours(-1));
    await roomFinished("due_empty");
    assert.deepEqual(await state("due_empty"), { state: "ended", endedBy: "room_empty" });
    await make("no_time", "");
    await endIt("no_time");
    assert.deepEqual(await state("no_time"), { state: "ended", endedBy: "host" }, "no set time: ended");
  });

  await t("the rule", () => {
    const t0 = Date.UTC(2026, 11, 1, 14);
    assert.equal(stillAhead({ scheduledAt: new Date(t0 + 1000).toISOString() }, t0), true);
    assert.equal(stillAhead({ scheduledAt: new Date(t0 - 1000).toISOString() }, t0), false);
    assert.equal(stillAhead({ scheduledAt: undefined }, t0), false);
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
