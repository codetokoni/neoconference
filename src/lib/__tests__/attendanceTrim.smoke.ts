// Run: npx tsx src/lib/__tests__/attendanceTrim.smoke.ts
//
// Attendance older than 90 days leaves the front of each meeting's list
// (src/lib/attendanceTrim.ts). A list's expiry is renewed on every append,
// so a meeting that meets every week (saregionalmeeting: ~17,000 rows a
// week) kept every row it ever had. Driven through the real daily cron
// route, with KV stood in for.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "sk_test_attendance_trim";
process.env.KV_REST_API_URL = "https://kv.invalid";
process.env.KV_REST_API_TOKEN = "stub";
process.env.CRON_SECRET = "cron-secret-test";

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

const DAY = 86_400_000;

async function main() {
  const { NextRequest } = await import("next/server");
  const { kv } = await import("../kv");
  const { recordAttendance, listAttendance } = await import("../attendance");
  const { trimAttendanceList } = await import("../attendanceTrim");
  const { listRuns } = await import("../ops/jobs");
  const route = await import("../../app/api/cron/attendance-trim/route");

  const now = Date.now();
  const add = async (eventId: string, daysAgo: number[], name = "Ada") => {
    for (const d of daysAgo) await recordAttendance(eventId, { ts: now - d * DAY, action: "join", userId: null, name, source: "webhook" });
  };
  const ages = async (eventId: string) => (await listAttendance(eventId)).map((r) => Math.round((now - r.ts) / DAY));
  const run = async (auth = "Bearer cron-secret-test") => {
    const res = await route.GET(new NextRequest("https://neolinguameet.com/api/cron/attendance-trim", { headers: { authorization: auth } }));
    return { status: res.status, body: (await res.json()) as { removedRows: number; fromLists: number; listsLooked: number } };
  };

  // A weekly meeting, four months in.
  await add("ev_weekly", [120, 113, 106, 99, 92, 85, 78, 7, 0]);
  // Rows a little out of order at the 90-day line: a beacon that raced a webhook.
  await add("ev_racy", [100, 50, 95, 10]);
  // All recent.
  await add("ev_young", [30, 2]);
  // Past one read of LIST_CHUNK (2000): two whole pieces of old rows, then a whole piece of recent ones.
  await add("ev_big", [...Array(4000).fill(91), ...Array(2000).fill(5)], "Many");
  // Not an attendance list, though it starts the same.
  await kv.rpush("neo:attendance:ev_weekly:notes", JSON.stringify({ ts: now - 200 * DAY }));

  await t("only the schedule (or an administrator, in-process) may run it", async () => {
    assert.equal((await run("Bearer wrong")).status, 401);
    assert.deepEqual(await ages("ev_weekly"), [120, 113, 106, 99, 92, 85, 78, 7, 0], "nothing removed");
  });

  await t("rows older than 90 days leave the front of each list; recent ones and other lists stay", async () => {
    const { status, body } = await run();
    assert.equal(status, 200);
    assert.deepEqual(await ages("ev_weekly"), [85, 78, 7, 0]);
    assert.deepEqual(await ages("ev_young"), [30, 2]);
    assert.equal(await kv.llen("neo:attendance:ev_weekly:notes"), 1);
    assert.deepEqual([body.removedRows, body.fromLists, body.listsLooked], [5 + 1 + 4000, 3, 4]);
  });

  await t("it stops at the first recent row, so one out of order is kept rather than a newer one lost", async () => {
    assert.deepEqual(await ages("ev_racy"), [50, 95, 10]);
  });

  await t("a list longer than one read is trimmed across the pieces", async () => {
    const big = await ages("ev_big");
    assert.equal(big.length, 2000);
    assert.ok(big.every((d) => d === 5));
  });

  // Runs `then` just before the second LRANGE of `key`: after the old rows
  // were counted, before the check that comes ahead of the cut.
  const g = globalThis as typeof globalThis & { __kvStore: Map<string, unknown[]>; __kvFault?: (m: string, a: unknown[]) => undefined };
  const afterCounting = (key: string, then: () => void) => {
    let calls = 0;
    g.__kvFault = (m, a) => {
      if (m === "lrange" && a[0] === key && ++calls === 2) then();
      return undefined;
    };
  };

  await t("rows added after it counted are not touched", async () => {
    await add("ev_late", [100, 99, 1]);
    const key = "neo:attendance:ev_late:events";
    afterCounting(key, () => g.__kvStore.get(key)!.push(JSON.stringify({ ts: now, action: "leave", userId: null, name: "Ada", source: "webhook" })));
    try {
      assert.equal(await trimAttendanceList(key, now - 90 * DAY), 2);
    } finally {
      g.__kvFault = undefined;
    }
    assert.deepEqual(await ages("ev_late"), [1, 0]);
  });

  await t("a list rewritten while it counted (a person erased) is left for the next run", async () => {
    await add("ev_erased", [100, 99, 98, 1], "Bo");
    const key = "neo:attendance:ev_erased:events";
    // The erasure rewrites the list without two of the old rows.
    afterCounting(key, () => g.__kvStore.set(key, g.__kvStore.get(key)!.slice(2)));
    try {
      assert.equal(await trimAttendanceList(key, now - 90 * DAY), 0);
    } finally {
      g.__kvFault = undefined;
    }
    assert.deepEqual(await ages("ev_erased"), [98, 1], "the recent row stays");
  });

  await t("a second run finds nothing left, and both runs are on the Jobs page", async () => {
    const { body } = await run();
    assert.equal(body.removedRows, 1, "only the erased list's last old row");
    assert.equal((await run()).body.removedRows, 0);
    const runs = await listRuns("attendance-trim", 10);
    assert.ok(runs.length >= 3, `runs: ${runs.length}`);
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
