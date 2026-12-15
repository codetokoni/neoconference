// Run: npx tsx src/lib/__tests__/webConnReport.smoke.ts
//
// The meeting page reports each LiveKit reconnect (src/lib/connectionReport.ts)
// to POST /api/conn-report (src/lib/webConnReports.ts), so the in-page
// restarts in big meetings can be explained. The recorder with a fake clock,
// then the real route with Clerk and KV stood in for (./apiV1-stubs).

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
const t = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

async function main() {
  const { ConnectionRecorder, MAX_REPORTS_PER_PAGE, LAG_TICK, logText, readEnv } = await import("../connectionReport");
  type Report = import("../connectionReport").ConnReport;

  let now = 1_000_000;
  let sent: Report[] = [];
  const make = () => {
    sent = [];
    now = 1_000_000;
    return new ConnectionRecorder(
      "saregionalmeeting",
      (r) => sent.push(r),
      () => ({ people: 611, tracks: 5, quality: "poor", selective: true }),
      () => ({ ua: "Mozilla/5.0 (Linux; Android 13; SM-A135F)", memoryGb: 4, cores: 8, net: "cellular/4g", downlinkMbps: 1.2, rttMs: 300, saveData: false, screen: "412x915" }),
      () => ({ hidden: false, online: true }),
      () => now,
    );
  };
  const ticks = (rec: InstanceType<typeof ConnectionRecorder>, ms: number) => {
    for (let i = 0; i < ms / LAG_TICK; i++) {
      now += LAG_TICK;
      rec.tick();
    }
  };

  console.log("the recorder");

  await t("a full restart: LiveKit's own line names it, with what led up to it", () => {
    const rec = make();
    ticks(rec, 40_000);
    rec.log(2, "publisher pc state changed", { state: "failed" });
    rec.log(3, "negotiation failed", { error: new Error("timed out") });
    now += 6_000; // the page was busy for 6 s
    rec.tick();
    rec.log(2, "reconnecting, attempt: 0");
    rec.reconnecting();
    now += 3_800;
    rec.reconnected();
    assert.equal(sent.length, 1);
    const r = sent[0];
    assert.equal(r.outcome, "restarted");
    assert.equal(r.kind, "restart");
    assert.equal(r.sinceJoinMs, 46_000);
    assert.equal(r.episodeMs, 3_800);
    assert.ok(r.maxLagBeforeMs >= 5_400, "the 6 s stall before it");
    assert.equal(r.room.people, 611);
    assert.equal(r.env.net, "cellular/4g");
    assert.ok(r.warns.some(([, level, text]) => level === "warn" && text.includes("negotiation failed") && text.includes("timed out")));
    assert.ok(r.logs.some(([, , text]) => text.includes("state=failed")));
  });

  await t("a quick resume is told apart from a restart", () => {
    const rec = make();
    rec.reconnecting();
    rec.log(2, "resuming signal connection, attempt 0");
    now += 900;
    rec.reconnected();
    assert.equal(sent[0].outcome, "resumed");
    assert.equal(sent[0].kind, "resume");
  });

  await t("a resume that becomes a restart counts as a restart", () => {
    const rec = make();
    rec.reconnecting();
    rec.log(2, "resuming signal connection, attempt 0");
    rec.log(2, "reconnecting, attempt: 1");
    rec.reconnected();
    assert.equal(sent[0].kind, "restart");
  });

  await t("leaving on purpose sends nothing; being dropped does", () => {
    const rec = make();
    rec.disconnected("CLIENT_INITIATED");
    assert.equal(sent.length, 0);
    rec.disconnected("DUPLICATE_IDENTITY");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].outcome, "disconnected:DUPLICATE_IDENTITY");
  });

  await t("a reconnect that ends in a disconnect is reported once, as the disconnect", () => {
    const rec = make();
    rec.reconnecting();
    rec.reconnecting();
    now += 15_000;
    rec.disconnected("CLIENT_INITIATED");
    rec.reconnected();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].outcome, "disconnected:CLIENT_INITIATED");
    assert.equal(sent[0].episodeMs, 15_000);
  });

  await t(`at most ${MAX_REPORTS_PER_PAGE} from one page`, () => {
    const rec = make();
    for (let i = 0; i < 25; i++) {
      rec.reconnecting();
      rec.reconnected();
    }
    assert.equal(sent.length, MAX_REPORTS_PER_PAGE);
    assert.equal(sent[MAX_REPORTS_PER_PAGE - 1].reportsBefore, MAX_REPORTS_PER_PAGE - 1);
  });

  await t("going to the background during it, and long tasks before it, are counted", () => {
    const rec = make();
    ticks(rec, 10_000);
    rec.longTask(5_000, 400);
    rec.longTask(8_000, 1_200);
    rec.reconnecting();
    rec.hidden();
    rec.reconnected();
    assert.equal(sent[0].wentHidden, true);
    assert.equal(sent[0].longTasksBefore, 2);
    assert.equal(sent[0].longTaskMsBefore, 1_600);
  });

  await t("log lines keep the reason and error, cut short", () => {
    assert.equal(logText("x".repeat(500)).length, 140);
    assert.equal(logText("closing", { reason: "ice failed", other: 1 }), "closing | reason=ice failed");
    assert.equal(
      logText("signal connecting to wss://x.livekit.cloud/rtc/v1?access_token=eyJsecret&join_request=abc, then"),
      "signal connecting to wss://x.livekit.cloud/rtc/v1?… then",
    );
  });

  await t("the device and network as the browser says", () => {
    const env = readEnv({ userAgent: "UA", deviceMemory: 2, hardwareConcurrency: 4, connection: { type: "wifi", effectiveType: "3g", downlink: 0.8, rtt: 450 } } as never, { width: 360, height: 800 });
    assert.deepEqual(env, { ua: "UA", memoryGb: 2, cores: 4, net: "wifi/3g", downlinkMbps: 0.8, rttMs: 450, saveData: false, screen: "360x800" });
    assert.equal(readEnv({} as never, { width: 1, height: 1 }).net, null);
  });

  console.log("the route");
  const { kv } = await import("../kv");
  const R = await import("../../app/api/conn-report/route");
  const { webConnKey } = await import("../webConnReports");
  const key = webConnKey(new Date().toISOString().slice(0, 10));
  const kept = async () =>
    ((await kv.lrange(key, 0, -1)) as unknown[]).map((x) => (typeof x === "string" ? JSON.parse(x) : x)) as Array<Record<string, unknown>>;
  async function post(who: string | undefined, body: unknown) {
    g.__who = who;
    const res = await R.POST(
      new Request("https://neolinguameet.com/api/conn-report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      }),
    );
    return res.status;
  }
  const rec = make();
  rec.log(2, "reconnecting, attempt: 0");
  rec.reconnecting();
  rec.reconnected();
  const report = sent[0];

  await t("signed out, junk or too big: refused, nothing kept", async () => {
    assert.equal(await post(undefined, report), 401);
    assert.equal(await post("user_a", "nope"), 400);
    assert.equal(await post("user_a", { slug: "x" }), 400);
    assert.equal(await post("user_a", { ...report, env: { ua: "x".repeat(30_000) } }), 413);
    assert.equal((await kept()).length, 0);
  });

  await t("a report is kept under today with the caller's own account id, and bounded", async () => {
    assert.equal(
      await post("user_a", {
        ...report,
        userId: "someone_else",
        kind: "nonsense",
        logs: Array.from({ length: 60 }, (_, i) => [i, "info", "l".repeat(300)]),
        extra: 1,
      }),
      200,
    );
    const [r] = await kept();
    assert.equal(r.userId, "user_a");
    assert.equal(r.outcome, "restarted");
    assert.equal(r.kind, "unknown");
    assert.equal((r.logs as unknown[]).length, 30);
    assert.equal(((r.logs as Array<[number, string, string]>)[0][2]).length, 240);
    assert.equal(((r.logs as Array<[number, string, string]>)[0][0]), 30, "the last 30 lines");
    assert.equal((r.env as Record<string, unknown>).net, "cellular/4g");
    assert.equal((r.room as Record<string, unknown>).people, 611);
    assert.equal("extra" in r, false);
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
