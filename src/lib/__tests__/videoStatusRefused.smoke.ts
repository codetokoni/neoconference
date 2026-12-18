// Run: npx tsx src/lib/__tests__/videoStatusRefused.smoke.ts
//
// /api/video/status when the video server refuses the website. Since
// 11 Dec 2026 a guard in front of AMS's REST API answers 403 for every
// room but the default one. On 18 Dec fala2026 was streaming over WHIP
// (its HLS playlist had a new segment every 2 s) while the status route
// said `live: false, error: "AMS list 403"`, so nobody saw the stream.
// Drives the real route against a stand-in AMS shaped like that.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.NEXT_PUBLIC_AMS_HTTP = "https://ams.test/LiveApp";
delete process.env.AMS_REST_BASE;

// Stand-in AMS: REST refused (nginx 403); HLS playlists public.
// streamId -> age in ms of its newest segment (missing = no playlist).
const segmentAge: Record<string, number> = {};
let restRefused = true;
const writes: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = String(input instanceof Request ? input.url : input);
  const method = (init?.method ?? "GET").toUpperCase();
  if (u.includes("/rest/v2/")) {
    if (method !== "GET") writes.push(`${method} ${u}`);
    if (restRefused) return new Response("<html><center><h1>403 Forbidden</h1></center></html>", { status: 403 });
    return new Response("[]", { status: 200 });
  }
  const hls = /\/streams\/([^/]+)\.m3u8$/.exec(u);
  if (hls) {
    const id = decodeURIComponent(hls[1]);
    if (!(id in segmentAge)) return new Response("Not Found", { status: 404 });
    const at = new Date(Date.now() - segmentAge[id]).toISOString();
    return new Response(
      `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:2\n#EXTINF:2.002000,\n#EXT-X-PROGRAM-DATE-TIME:${at}\n${id}000000185.ts\n`,
      { status: 200 },
    );
  }
  return new Response("{}", { status: 404 });
}) as typeof fetch;

let n = 0;
const t = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

type Status = {
  ok: boolean;
  live: boolean;
  error?: string;
  channels: { id: string; live: boolean }[];
  broadcaster: { streamId: string; live: boolean } | null;
};

async function main() {
  const status = await import("../../app/api/video/status/route");
  const get = async (room = "fala2026") =>
    (await (await status.GET(new Request(`https://x/api/video/status?room=${room}`))).json()) as Status;

  await t("a room streaming while the video server refuses the website shows as live", async () => {
    segmentAge["fala2026-video"] = 3_000;
    const s = await get();
    assert.equal(s.ok, true, s.error);
    assert.equal(s.live, true);
    assert.equal(s.channels.find((c) => c.id === "fala2026-video")?.live, true);
    assert.equal(s.broadcaster?.streamId, "fala2026-video");
    assert.equal(s.broadcaster?.live, true);
  });

  await t("nothing is written to the video server while it refuses", async () => {
    assert.deepEqual(writes, []);
  });

  await t("a playlist whose newest segment is old is not live", async () => {
    segmentAge["fala2026-video"] = 5 * 60_000;
    const s = await get();
    assert.equal(s.ok, true);
    assert.equal(s.live, false);
    assert.equal(s.broadcaster?.live, false);
  });

  await t("a room with no playlist is off air, not an error", async () => {
    delete segmentAge["fala2026-video"];
    const s = await get();
    assert.equal(s.ok, true);
    assert.equal(s.live, false);
  });

  await t("any other video server failure is still reported", async () => {
    restRefused = false;
    globalThis.fetch = (async () => new Response("bad gateway", { status: 502 })) as typeof fetch;
    const s = await get();
    assert.equal(s.ok, false);
    assert.equal(s.error, "AMS list 502");
  });

  console.log(`videoStatusRefused: ${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
