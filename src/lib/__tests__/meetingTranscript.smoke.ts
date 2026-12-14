// Run: npx tsx src/lib/__tests__/meetingTranscript.smoke.ts
//
// The meeting's full captions (What did I miss? → Full captions): the whole caption transcript through the real
// GET /api/meeting-transcript, with KV, Clerk and LiveKit stood in for
// (./apiV1-stubs). Only someone in the meeting right now may read it; the
// text it copies is one "[hh:mm] Speaker: sentence" line per sentence.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.LIVEKIT_API_KEY = "k";
process.env.LIVEKIT_API_SECRET = "s";
process.env.NEXT_PUBLIC_LIVEKIT_URL = "wss://lk.test";

const g = globalThis as { __who?: string; __lkParticipants?: Record<string, Array<{ identity: string }>>; __lkHang?: boolean };
const who = (id: string | null) => (g.__who = id ?? undefined);

let n = 0;
const t = async (name: string, fn: () => Promise<void>) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

async function main() {
  const route = await import("../../app/api/meeting-transcript/route");
  const { mergeTranscript, transcriptText } = await import("../transcriptText");
  const { MAX_SEGMENTS, PRUNE_SEGMENTS, meetingLines } = await import("../meetingTranscript");
  const { kv } = await import("../kv");
  const ROOM = "prayer-chain";

  async function send(segments: unknown[]) {
    const res = await route.POST(
      new Request(`https://neolinguameet.com/api/meeting-transcript?room=${ROOM}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ segments }),
      }),
    );
    return res.status;
  }
  async function read(room = ROOM, since?: number) {
    const q = since ? `&since=${since}` : "";
    const res = await route.GET(new Request(`https://neolinguameet.com/api/meeting-transcript?room=${room}${q}`));
    return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string; trimmed?: boolean; lines?: Array<{ id: string; speaker: string; text: string; ts: number }> } };
  }

  console.log("meeting transcript");
  who("user_ada");
  assert.equal(await send([{ id: "s1", speaker: "Ada", text: "Welcome,  everyone." }]), 200);
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(await send([{ id: "s2", speaker: "Ben", text: "Let us pray." }, { id: "s1", speaker: "Ada", text: "a second copy" }]), 200);

  await t("signed out: 401, nothing read", async () => {
    who(null);
    assert.equal((await read()).status, 401);
  });

  await t("signed in but not in the meeting: 403, and the transcript is not in the answer", async () => {
    who("user_eve");
    g.__lkParticipants = { [ROOM]: [{ identity: "user_ada#tab1" }, { identity: "neo-captions-1" }] };
    const r = await read();
    assert.equal(r.status, 403);
    assert.equal(r.body.lines, undefined);
    assert.match(r.body.error ?? "", /people in the meeting/);
  });

  await t("in a different meeting does not count", async () => {
    who("user_eve");
    g.__lkParticipants = { [ROOM]: [{ identity: "user_ada#tab1" }], other: [{ identity: "user_eve#x" }] };
    assert.equal((await read()).status, 403);
  });

  await t("in the meeting (any tab): the whole transcript, oldest first, each sentence once", async () => {
    who("user_ada");
    g.__lkParticipants = { [ROOM]: [{ identity: "user_ada#tab1" }] };
    const r = await read();
    assert.equal(r.status, 200);
    assert.equal(r.body.trimmed, false);
    assert.deepEqual(
      r.body.lines!.map((l) => [l.id, l.speaker, l.text]),
      [
        ["s1", "Ada", "Welcome, everyone."],
        ["s2", "Ben", "Let us pray."],
      ],
    );
  });

  await t("an identity without a tab suffix counts too", async () => {
    who("user_ben");
    g.__lkParticipants = { [ROOM]: [{ identity: "user_ben" }] };
    assert.equal((await read()).status, 200);
  });

  await t("a meeting with no captions yet: empty, not an error", async () => {
    who("user_ada");
    g.__lkParticipants = { quiet: [{ identity: "user_ada#1" }] };
    const r = await read("quiet");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.lines, []);
  });

  await t("LiveKit not answering: 503 with a reason, not a hang and not the transcript", async () => {
    who("user_ada");
    g.__lkHang = true;
    const started = Date.now();
    // A route that never answers would leave nothing pending and exit 0, so
    // the wait itself must fail.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([
      read(),
      new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("the route never answered")), 9000))),
    ]).finally(() => clearTimeout(timer));
    g.__lkHang = false;
    assert.equal(r.status, 503);
    assert.equal(r.body.lines, undefined);
    assert.ok(Date.now() - started < 8000);
  });

  await t("a day-long meeting: read in pieces, as one reply that big is refused", async () => {
    who("user_ada");
    g.__lkParticipants = { long: [{ identity: "user_ada#1" }] };
    const words = "We thank you Lord for this day and for every one of us here. ".repeat(2);
    for (let i = 0; i < 3000; i++) await kv.hsetnx("neo:meeting:tx:long", `l${i}`, JSON.stringify({ s: "Ada", t: `${i} ${words}`, ts: 1_000 + i }));
    (globalThis as { __kvMaxBytes?: number }).__kvMaxBytes = 300_000;
    try {
      await assert.rejects(kv.hgetall("neo:meeting:tx:long"), /max request size/);
      const r = await read("long");
      assert.equal(r.status, 200);
      assert.equal(r.body.lines!.length, 3000);
      assert.deepEqual([r.body.lines![0].id, r.body.lines![2999].id], ["l0", "l2999"]);
      const forSummary = await meetingLines("long");
      assert.equal(forSummary.length, 3000);
      assert.match(forSummary[2999].text, /^Ada: 2999 We thank/);
    } finally {
      (globalThis as { __kvMaxBytes?: number }).__kvMaxBytes = undefined;
    }
  });

  await t("since: only the sentences stored after that time", async () => {
    who("user_ada");
    g.__lkParticipants = { long: [{ identity: "user_ada#1" }] };
    const r = await read("long", 1_000 + 2997);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.lines!.map((l) => l.id), ["l2998", "l2999"]);
  });

  await t("at the cap the oldest are dropped, so a chain that never stops keeps its latest sentences", async () => {
    who("user_ada");
    g.__lkParticipants = { chain: [{ identity: "user_ada#1" }] };
    assert.ok(MAX_SEGMENTS >= 20_000, "about a day of continuous speaking");
    // Stored out of order, so dropping "the first ones found" is not the oldest.
    const order = Array.from({ length: MAX_SEGMENTS }, (_, i) => (i * 7919) % MAX_SEGMENTS);
    for (const i of order) await kv.hsetnx("neo:meeting:tx:chain", `c${i}`, JSON.stringify({ s: "", t: `line ${i}`, ts: 10_000 + i }));
    const res = await route.POST(
      new Request("https://neolinguameet.com/api/meeting-transcript?room=chain", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ segments: [{ id: "new1", speaker: "Ben", text: "Amen." }, { id: "__cut", speaker: "", text: "x" }] }),
      }),
    );
    assert.equal(res.status, 200);
    assert.equal(((await res.json()) as { added: number }).added, 1);
    const r = await read("chain");
    assert.equal(r.status, 200);
    assert.equal(r.body.trimmed, true);
    const ids = r.body.lines!.map((l) => l.id);
    assert.equal(ids.length, MAX_SEGMENTS - PRUNE_SEGMENTS + 1);
    assert.equal(ids[0], `c${PRUNE_SEGMENTS}`, "the oldest kept is the first one not dropped");
    assert.ok(!ids.includes(`c${PRUNE_SEGMENTS - 1}`));
    assert.equal(ids[ids.length - 1], "new1");
    assert.equal(r.body.lines!.filter((l) => l.id === "__cut").length, 0);
  });

  await t("a page cannot mark a meeting as trimmed by sending a sentence named like the marker", async () => {
    who("user_ada");
    g.__lkParticipants = { fresh: [{ identity: "user_ada#1" }] };
    const res = await route.POST(
      new Request("https://neolinguameet.com/api/meeting-transcript?room=fresh", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ segments: [{ id: "__cut", speaker: "", text: "x" }, { id: "f1", speaker: "", text: "Amen." }] }),
      }),
    );
    assert.equal(((await res.json()) as { added: number }).added, 1);
    const r = await read("fresh");
    assert.equal(r.body.trimmed, false);
    assert.deepEqual(r.body.lines!.map((l) => l.id), ["f1"]);
  });

  await t("copy text: one line per sentence with the time and speaker; local-only sentences added once", async () => {
    const server = [
      { id: "s1", speaker: "Ada", text: "Welcome.", ts: Date.UTC(2026, 11, 14, 5, 0) },
      { id: "s2", speaker: "", text: "Amen.", ts: Date.UTC(2026, 11, 14, 5, 1) },
    ];
    const local = [
      { id: "s2", speaker: "", text: "Amen.", ts: Date.UTC(2026, 11, 14, 5, 1) },
      { id: "s3", speaker: "Ben", text: " Let us pray. ", ts: Date.UTC(2026, 11, 14, 5, 2) },
    ];
    const merged = mergeTranscript(server, local);
    assert.deepEqual(merged.map((l) => l.id), ["s1", "s2", "s3"]);
    assert.equal(transcriptText(merged, { timeZone: "UTC" }), "[05:00] Ada: Welcome.\n[05:01] Amen.\n[05:02] Ben: Let us pray.");
  });

  await t("a sentence this page heard in between lands in its place, not at the end", async () => {
    const at = (m: number) => Date.UTC(2026, 11, 14, 5, m);
    const merged = mergeTranscript(
      [
        { id: "a", speaker: "Ada", text: "One.", ts: at(0) },
        { id: "c", speaker: "Ada", text: "Three.", ts: at(2) },
      ],
      [{ id: "b", speaker: "Ben", text: "Two.", ts: at(1) }],
    );
    assert.deepEqual(merged.map((l) => l.id), ["a", "b", "c"]);
  });

  console.log(`${n} passed`);
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
