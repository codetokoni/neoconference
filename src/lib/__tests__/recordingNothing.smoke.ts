// Run: npx tsx src/lib/__tests__/recordingNothing.smoke.ts
//
// LiveKit's recorder only begins once someone sends sound or video. Stopped
// before that, it ends "Start signal not received" and writes no file: on
// 3 Dec two recordings ended so, and whoever pressed Record was told only
// "Recording stopped". Now Record says when nobody is sending anything yet,
// and Stop says when nothing was recorded. Through the real
// /api/livekit/egress/start and /stop routes, with Clerk, KV, R2 and the
// LiveKit server stood in for (./apiV1-stubs).

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "sk_test_recording_nothing";
process.env.PLATFORM_OWNER_EMAILS = "platform@example.com";
process.env.ADMIN_EMAILS = "";
process.env.KV_REST_API_URL = "https://kv.invalid";
process.env.KV_REST_API_TOKEN = "stub";
process.env.NEXT_PUBLIC_LIVEKIT_URL = "wss://lk.test";
process.env.LIVEKIT_API_KEY = "lk_key";
process.env.LIVEKIT_API_SECRET = "lk_secret_that_is_long_enough_for_hs256";
process.env.S3_ENDPOINT = "https://r2.test";
process.env.S3_BUCKET = "bucket";
process.env.S3_ACCESS_KEY = "ak";
process.env.S3_SECRET_KEY = "sk";

type Egress = { egressId: string; roomName: string; status?: number | string };
type Stubbed = typeof globalThis & {
  __users: Record<string, { plan?: string; emails?: string[] }>;
  __who?: string;
  __objects?: unknown[];
  __egress: { started: unknown[]; stopped: string[]; active: Egress[] };
  __lkParticipants?: Record<string, Array<{ identity: string; tracks?: unknown[] }>>;
  __lkHang?: boolean;
};
const g = globalThis as Stubbed;
g.__objects = [];
g.__users = { user_owner: { plan: "pro", emails: ["owner@example.com"] } };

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
  console.log("  ok  " + name);
};

async function main() {
  const { NextRequest } = await import("next/server");
  const { eventStore } = await import("../eventStore");
  const { NOTHING_TO_RECORD_YET, NOTHING_WAS_RECORDED, neverBegan } = await import("../roomRecording");
  const R = {
    start: await import("../../app/api/livekit/egress/start/route"),
    stop: await import("../../app/api/livekit/egress/stop/route"),
  };
  const now = new Date().toISOString();
  await eventStore.create({
    id: "ev_quiet", slug: "quiet-room", name: "Quiet room", ownerUserId: "user_owner", ownerEmail: "owner@example.com",
    state: "live", visibility: "unlisted", livekitRoom: "quiet-room", waitingRoomEnabled: false, waitForHost: false,
    createdAt: now, updatedAt: now, roles: [],
  } as unknown as Parameters<typeof eventStore.create>[0]);
  g.__who = "user_owner";

  const post = async (route: { POST: (r: never) => Promise<Response> }, path: string, body: unknown) => {
    const res = await route.POST(
      new NextRequest(`https://neolinguameet.com/api/livekit/egress/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }) as never,
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const record = () => post(R.start, "start", { room: "quiet-room" });
  const stop = (b: Record<string, unknown>) =>
    post(R.stop, "stop", { egressId: b.egressId, filepath: b.filepath, audioEgressId: b.audioEgressId });
  const mark = (b: Record<string, unknown>, status: number) => {
    for (const e of g.__egress.active) if (e.egressId === b.egressId || e.egressId === b.audioEgressId) e.status = status;
  };

  await t("Record with every mic and camera off says nothing is being recorded yet", async () => {
    g.__lkParticipants = { "quiet-room": [{ identity: "user_owner", tracks: [] }, { identity: "guest", tracks: [] }] };
    const r = await record();
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.notice, NOTHING_TO_RECORD_YET);
    mark(r.body, 1);
    await stop(r.body);
  });

  await t("Record with someone's mic on (even muted) says nothing more", async () => {
    g.__lkParticipants = { "quiet-room": [{ identity: "user_owner", tracks: [] }, { identity: "guest", tracks: [{ sid: "TR_a", muted: true }] }] };
    const r = await record();
    assert.equal(r.status, 200);
    assert.equal("notice" in r.body, false, JSON.stringify(r.body));
    mark(r.body, 1);
    await stop(r.body);
  });

  await t("when LiveKit cannot say who is sending, or does not answer, Record still starts and says nothing", async () => {
    g.__lkParticipants = undefined; // the stand-in throws, as an unreachable LiveKit would
    let r = await record();
    assert.equal(r.status, 200);
    assert.equal("notice" in r.body, false);
    mark(r.body, 1);
    await stop(r.body);
    g.__lkHang = true;
    const t0 = Date.now();
    r = await record();
    g.__lkHang = false;
    assert.equal(r.status, 200);
    assert.equal("notice" in r.body, false);
    assert.ok(Date.now() - t0 < 6000, "not held up by a LiveKit that never answers");
    mark(r.body, 1);
    await stop(r.body);
  });

  await t("Stop before the recorder began says nothing was recorded, and gives no link", async () => {
    g.__lkParticipants = { "quiet-room": [{ identity: "user_owner", tracks: [] }] };
    const r = await record();
    mark(r.body, 0); // LiveKit: EGRESS_STARTING
    const s = await stop(r.body);
    assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.nothingRecorded, true);
    assert.equal(s.body.message, NOTHING_WAS_RECORDED);
    assert.equal(s.body.downloadUrl, null);
    assert.equal(g.__egress.stopped.includes(String(r.body.egressId)), true, "the recorder was still stopped");
    assert.equal(g.__egress.stopped.includes(String(r.body.audioEgressId)), true, "and its audio beside it");
  });

  await t("Stop of a recording that ran gives its link, as before", async () => {
    const r = await record();
    mark(r.body, 1); // LiveKit: EGRESS_ACTIVE
    const s = await stop(r.body);
    assert.equal(s.status, 200);
    assert.equal("nothingRecorded" in s.body, false, JSON.stringify(s.body));
    assert.match(String(s.body.downloadUrl), /^https:\/\/.*quiet-room/);
  });

  await t("LiveKit's starting status reads the same as a number or a name; nothing else does", async () => {
    assert.equal(neverBegan(0), true);
    assert.equal(neverBegan("EGRESS_STARTING"), true);
    for (const s of [1, 2, 3, "EGRESS_ACTIVE", undefined, null, ""]) assert.equal(neverBegan(s), false, String(s));
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
