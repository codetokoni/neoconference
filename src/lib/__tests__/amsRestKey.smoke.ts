// Run: npx tsx src/lib/__tests__/amsRestKey.smoke.ts
//
// The media server's nginx guard (streamlab-ams-guard.conf) refuses its
// per-app REST API to everyone but its own website, unless the request
// carries the shared key in `x-streamlab-key`. This site runs on rotating
// cloud addresses, so every AMS REST call must carry AMS_REST_KEY — and
// only AMS REST calls: the key must never go to any other host.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const seen: { url: string; key: string | null }[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  seen.push({ url, key: new Headers(init?.headers).get("x-streamlab-key") });
  return new Response(JSON.stringify([]), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;

let n = 0;
const t = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

(async () => {
  const sim = await import("../simulcast");
  const main = await import("../amsMainTrack");
  const rec = await import("../videoRecording");

  async function calls(): Promise<typeof seen> {
    seen.length = 0;
    await sim.fetchSubtracks("fala2026-room").catch(() => {});
    await sim.isSurelyBroadcasting("fala2026-video").catch(() => {});
    await main.relinkVideoSubtrack("fala2026").catch(() => {});
    await rec.listRecordings("fala2026").catch(() => {});
    await rec.getRecordingState("fala2026").catch(() => {});
    return [...seen];
  }

  await t("with AMS_REST_KEY set, every media-server REST call carries the key", async () => {
    process.env.AMS_REST_KEY = "  test-key-123  ";
    const got = await calls();
    assert.ok(got.length >= 5, `expected several AMS calls, saw ${got.length}`);
    for (const c of got) {
      assert.ok(c.url.startsWith(sim.AMS_REST), `only AMS REST is called here: ${c.url}`);
      assert.equal(c.key, "test-key-123", `key (trimmed) on ${c.url}`);
    }
  });

  await t("without AMS_REST_KEY nothing changes: no header at all", async () => {
    delete process.env.AMS_REST_KEY;
    const got = await calls();
    assert.ok(got.length >= 5);
    for (const c of got) assert.equal(c.key, null, c.url);
  });

  await t("amsFetch keeps the caller's own headers", async () => {
    process.env.AMS_REST_KEY = "k";
    seen.length = 0;
    let sent: Headers | null = null;
    const prev = globalThis.fetch;
    globalThis.fetch = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      sent = new Headers(init?.headers);
      return new Response("{}");
    }) as typeof fetch;
    await sim.amsFetch(`${sim.AMS_REST}/broadcasts/create`, { method: "POST", headers: { "Content-Type": "application/json" } });
    globalThis.fetch = prev;
    assert.equal(sent!.get("content-type"), "application/json");
    assert.equal(sent!.get("x-streamlab-key"), "k");
    delete process.env.AMS_REST_KEY;
  });

  await t("no source file calls fetch() on an AMS_REST URL directly (it would skip the key)", () => {
    const root = path.resolve(__dirname, "..", "..");
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (name === "__tests__" || name === "node_modules") continue;
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name)) {
          const src = readFileSync(p, "utf8");
          if (/(?<![\w.])fetch\(\s*`\$\{AMS_REST\}/.test(src)) offenders.push(path.relative(root, p));
        }
      }
    };
    walk(root);
    assert.deepEqual(offenders, [], "use amsFetch() for AMS_REST URLs");
  });

  console.log(`\n${n} checks passed`);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
