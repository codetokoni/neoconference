// Run: npx tsx src/lib/__tests__/appJoinReport.smoke.ts
//
// The app (1.2.27+) reports what it saw on each meeting connection, so the
// ~21 s drops of app joins in big meetings can be explained. Through the
// real POST /api/app/join-report with Clerk and KV stood in for
// (./apiV1-stubs).

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

type Stubbed = typeof globalThis & { __who?: string };
const g = globalThis as Stubbed;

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
  const { kv } = await import("../kv");
  const R = await import("../../app/api/app/join-report/route");
  const { joinReportKey, JOIN_REPORT_MAX_PER_DAY } = await import("../appJoinReports");
  const day = new Date().toISOString().slice(0, 10);
  const key = joinReportKey(day);

  async function post(who: string | undefined, body: unknown) {
    g.__who = who;
    const res = await R.POST(
      new Request("https://neolinguameet.com/api/app/join-report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
    return res.status;
  }
  const kept = async () =>
    ((await kv.lrange(key, 0, -1)) as unknown[]).map((x) => (typeof x === "string" ? JSON.parse(x) : x)) as Array<Record<string, unknown>>;

  const report = {
    slug: "saregionalmeeting",
    client: "android 1.2.27+5241 samsung SM-A155F / Android 15",
    outcome: "disconnected:CONNECTION_TIMEOUT",
    rejoin: false,
    selective: true,
    steps: { token: 640, connected: 2210, defaults: 2400, chat: 2900 },
    durationMs: 23_100,
    peopleAtJoin: 611,
    peopleAtEnd: 611,
    tracksAtEnd: 4,
    maxLagMs: 14_800,
    maxLagAtMs: 6_100,
    stalls: [[6_100, 14_800]],
    maxFrameMs: 15_020,
    longFrames: 3,
    events: [[2210, "connected"], [21_400, "reconnecting"], [23_100, "disconnected:CONNECTION_TIMEOUT"]],
  };

  console.log("app join reports");

  await t("signed out: refused, nothing kept", async () => {
    assert.equal(await post(undefined, report), 401);
    assert.equal((await kept()).length, 0);
  });

  await t("not a report: refused", async () => {
    assert.equal(await post("user_a", "not json"), 400);
    assert.equal(await post("user_a", { slug: "x" }), 400);
    assert.equal(await post("user_a", [report]), 400);
    assert.equal((await kept()).length, 0);
  });

  await t("too big: refused", async () => {
    assert.equal(await post("user_a", { ...report, client: "x".repeat(20_000) }), 413);
  });

  await t("a report is kept under today, with the caller's own account id", async () => {
    assert.equal(await post("user_a", { ...report, userId: "user_someone_else" }), 200);
    const [r] = await kept();
    assert.equal(r.userId, "user_a");
    assert.equal(r.slug, "saregionalmeeting");
    assert.equal(r.outcome, "disconnected:CONNECTION_TIMEOUT");
    assert.deepEqual(r.steps, report.steps);
    assert.equal(r.maxLagMs, 14_800);
    assert.deepEqual(r.stalls, [[6_100, 14_800]]);
    assert.deepEqual(r.events, report.events);
    assert.equal(r.peopleAtJoin, 611);
    assert.equal(typeof r.ts, "number");
  });

  await t("what the phone sent is bounded: lists cut, strings cut, junk dropped", async () => {
    const status = await post("user_b", {
      ...report,
      outcome: "o".repeat(500),
      steps: { token: 1, "Bad Key": 2, connected: "soon", huge: 1e12 },
      events: Array.from({ length: 100 }, (_, i) => [i, "e".repeat(90)]).concat([["x", "y"]] as never),
      stalls: Array.from({ length: 50 }, (_, i) => [i, i]),
      maxLagMs: -5,
      extra: { anything: true },
    });
    assert.equal(status, 200);
    const [r] = await kept();
    assert.equal((r.outcome as string).length, 80);
    assert.deepEqual(r.steps, { token: 1, huge: 86_400_000 });
    assert.equal((r.events as unknown[]).length, 40);
    assert.equal(((r.events as Array<[number, string]>)[0][1]).length, 60);
    assert.equal((r.client as string).length > 0, true);
    assert.equal((r.stalls as unknown[]).length, 8);
    assert.equal(r.maxLagMs, 0);
    assert.equal("extra" in r, false);
  });

  await t("a day keeps at most its cap, newest first", async () => {
    for (let i = 0; i < 3; i++) await post("user_c", { ...report, outcome: "stayed:" + i });
    const all = await kept();
    assert.equal(all[0].outcome, "stayed:2");
    assert.ok(all.length <= JOIN_REPORT_MAX_PER_DAY);
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
