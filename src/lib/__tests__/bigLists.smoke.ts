// Run: npx tsx src/lib/__tests__/bigLists.smoke.ts
//
// Lists bigger than one Upstash request (src/lib/kvList.ts). By 30 Nov 2026
// saregionalmeeting's attendance list held 74,969 rows (15.5 MB), over the
// 10 MB limit on a request or reply. Every LRANGE 0 -1 of it failed: the
// owner's report came back empty and the nightly backup stopped. Here the
// KV stand-in refuses anything over a small limit (globalThis.__kvMaxBytes),
// as Upstash does at 10 MB, and every reader and writer of a whole list must
// still get all of it, in order.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "sk_test_big_lists";
process.env.PLATFORM_OWNER_EMAILS = "owner@example.com";
process.env.ADMIN_EMAILS = "";
process.env.KV_REST_API_URL = "https://kv.invalid";
process.env.KV_REST_API_TOKEN = "stub";
process.env.S3_ENDPOINT = "https://r2.test";
process.env.S3_BUCKET = "bucket";
process.env.S3_ACCESS_KEY = "r2_access_big_lists";
process.env.S3_SECRET_KEY = "r2_secret_big_lists";

const g = globalThis as typeof globalThis & {
  __users: Record<string, { emails?: string[] }>;
  __kvMaxBytes?: number;
};
g.__users = { user_ann: { emails: ["ann@example.com"] }, user_ben: { emails: ["ben@example.com"] } };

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
  const { kv, kvRaw } = await import("../kv");
  const { readList, pushList, LIST_CHUNK } = await import("../kvList");
  const { listAttendance } = await import("../attendance");
  const backup = await import("../ops/backup");
  const snap = await import("../dataGov/snapshot");
  const { rewriteList } = await import("../dataGov/util");
  const erase = await import("../dataGov/erase");

  // 5,000 joins and leaves: a few big meetings' worth, in the order they came.
  const KEY = "neo:attendance:ev_big:events";
  const rows = Array.from({ length: 5000 }, (_, i) => ({
    ts: 1_795_000_000_000 + i * 1000,
    action: i % 2 ? "leave" : "join",
    userId: i % 10 === 0 ? "user_ann" : `user_${i % 400}`,
    name: `person ${i % 400}`,
    email: i % 10 === 0 ? "ann@example.com" : undefined,
  }));
  await pushList(kv, KEY, rows.map((r) => JSON.stringify(r)));
  // About 475 KB of rows; one request may carry 250 KB, more than one piece
  // (LIST_CHUNK rows, about 190 KB) and less than the whole list.
  g.__kvMaxBytes = 250_000;

  await t("the stand-in refuses what Upstash would: the whole list in one read, or in one push", async () => {
    await assert.rejects(() => kv.lrange(KEY, 0, -1), /max request size exceeded/);
    await assert.rejects(() => kvRaw.lrange(KEY, 0, -1), /max request size exceeded/);
    await assert.rejects(() => kv.rpush("neo:x", ...rows), /max request size exceeded/);
    assert.ok(LIST_CHUNK * 100 < 10_000_000, "a chunk of attendance rows is far under the real 10 MB");
  });

  await t("the meeting report reads every row, in order", async () => {
    const all = await listAttendance("ev_big");
    assert.equal(all.length, 5000);
    assert.deepEqual(all.map((r) => r.ts), rows.map((r) => r.ts));
  });

  await t("read and pushed in pieces, a list comes back the same, through either client", async () => {
    assert.deepEqual((await readList(kv, KEY, 700)).map((x) => (x as { ts: number }).ts), rows.map((r) => r.ts));
    const rawRows = await readList(kvRaw, KEY);
    assert.equal(rawRows.length, 5000);
    assert.equal(typeof rawRows[0], "string", "kvRaw keeps the stored text");
    await pushList(kvRaw, "neo:copy", rawRows, 900);
    assert.deepEqual(await readList(kvRaw, "neo:copy"), rawRows);
    assert.deepEqual(await readList(kv, "neo:missing"), []);
  });

  await t("the nightly backup takes the whole list, and a restore writes it back whole", async () => {
    const before = await readList(kvRaw, KEY);
    const meta = await backup.createSnapshot({ kind: "manual", by: "user_owner", prefixes: ["neo:attendance:"] });
    assert.equal(meta.truncated, false, meta.truncatedReason);
    assert.equal(meta.verify?.ok, true, meta.verify?.detail);
    await kv.del(KEY);
    await backup.applyRestore(meta.id, ["neo:attendance:"], "user_owner");
    assert.deepEqual(await readList(kvRaw, KEY), before);
  });

  await t("the trash's copy of a key keeps a big list, and puts it back", async () => {
    const before = await readList(kvRaw, KEY);
    const s = await snap.snapshotKeys([KEY]);
    await kv.del(KEY);
    await snap.restoreKeys(s);
    assert.deepEqual(await readList(kvRaw, KEY), before);
  });

  await t("a person's data export has every one of their rows from a big list", async () => {
    const { startExport, advanceExport } = await import("../dataGov/export");
    const { readZip } = await import("../dataGov/zip");
    const started = await startExport("user_ann", "user_ann");
    assert.ok("job" in started, JSON.stringify(started));
    let job = started.job;
    for (let i = 0; i < 30 && job.status === "running"; i++) job = (await advanceExport(job.id))!;
    assert.equal(job.status, "ready", JSON.stringify(job));
    const objects = (globalThis as { __objects?: Array<{ key: string; body?: Buffer }> }).__objects ?? [];
    const zip = readZip(objects.find((o) => o.key.startsWith("data-exports/user_ann/"))!.body!);
    const att = JSON.parse(zip.get("attendance.json")!.toString()) as { attendance: unknown[] };
    assert.equal(att.attendance.length, 500);
  });

  await t("erasing a person finds their rows in a big list, and the rewrite keeps everyone else's", async () => {
    const planned = await erase.planErasure("user_ann");
    assert.equal(planned.attendance, 500, JSON.stringify(planned));
    const before = (await readList(kv, KEY)) as Array<{ userId: string }>;
    await rewriteList(KEY, before.map((r) => (r.userId === "user_ann" ? { ...r, userId: "gone" } : r)));
    const after = (await readList(kv, KEY)) as Array<{ userId: string; ts: number }>;
    assert.equal(after.length, 5000);
    assert.equal(after.filter((r) => r.userId === "user_ann").length, 0);
    assert.deepEqual(after.map((r) => r.ts), rows.map((r) => r.ts));
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
