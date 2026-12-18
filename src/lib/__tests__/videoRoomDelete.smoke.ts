// Run: npx tsx src/lib/__tests__/videoRoomDelete.smoke.ts
//
// Deleting a video room from /video/rooms, driven through the real
// /api/video/rooms routes with KV and Clerk stood in for (./apiV1-stubs) and
// AMS answered by a stubbed fetch. A deleted room leaves the list with all
// its codes, claims, layouts and queues; the slug can be used again; the
// default room and other rooms are untouched; only video room admins may
// delete.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.AMS_REST_BASE = "https://ams.test/rest/v2";
process.env.VIDEO_ROOM_ADMIN_EMAILS = "rooms-admin@example.com";

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith("https://ams.test/")) return realFetch(input, init);
  return Response.json({ success: true, status: "finished" });
}) as typeof fetch;

const g = globalThis as {
  __who?: string;
  __users?: Record<string, unknown>;
  __kvStore?: Map<string, unknown>;
};
g.__users = {
  user_admin: { emails: ["rooms-admin@example.com"], role: "admin" },
  user_staff: { emails: ["staff@example.com"], role: "staff" },
};
g.__who = "user_admin";
// Production refuses KEYS (too many keys); deleting must work by SCAN,
// and SCAN answers a few keys at a time.
Object.assign(globalThis, { __kvKeysDisabled: true, __kvScanPage: 2 });

let n = 0;
const t = async (name: string, fn: () => Promise<void>) => {
  await fn();
  n++;
  console.log("  ok  " + name);
};

async function main() {
  const route = await import("../../app/api/video/rooms/route");
  const codes = await import("../participantCodes");
  const { SIMULCAST_MAIN } = await import("../simulcast");
  const base = "https://www.neoconference.app/api/video/rooms";

  async function list() {
    const res = await route.GET();
    return ((await res.json()) as { rooms: { slug: string }[] }).rooms.map((r) => r.slug).sort();
  }
  async function create(name: string, slug: string, slotCount = 3) {
    const res = await route.POST(
      new Request(base, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, slug, slotCount }),
      }),
    );
    return (await res.json()) as { ok: boolean };
  }
  async function del(slug: string) {
    const res = await route.DELETE(
      new Request(`${base}?slug=${encodeURIComponent(slug)}`, { method: "DELETE" }),
    );
    return { status: res.status, body: (await res.json()) as { ok: boolean; error?: string } };
  }
  const keysOf = (slug: string) =>
    [...(g.__kvStore?.keys() ?? [])].filter((k) => k.includes(`:${slug}:`) || k.endsWith(`:${slug}`));

  assert.equal((await create("Global Men Crusade", "global-men-crusade")).ok, true);
  assert.equal((await create("Healing Streams", "hslhs")).ok, true);
  // A default room with codes but no registry entry, as on production.
  await codes.mintCodes(SIMULCAST_MAIN, 2);

  await t("a room is created with its codes and listed", async () => {
    assert.deepEqual(await list(), [SIMULCAST_MAIN, "global-men-crusade", "hslhs"].sort());
    assert.equal((await codes.listCodes("global-men-crusade")).length, 3);
    // Give it the per-room state an event leaves behind.
    const kv = (await import("../kv")).kv;
    const first = (await codes.listCodes("global-men-crusade"))[0];
    await kv.set(`neo:video:claim:global-men-crusade:${first.code}`, "device-1");
    for (const screen of [1, 2, 3]) await kv.set(`neo:video:layout:global-men-crusade:${screen}`, { tiles: [] });
    await kv.set("neo:video:queues:global-men-crusade:main", { order: [] });
    await kv.set("neo:video:featured:global-men-crusade", "slot-1");
    assert.ok(keysOf("global-men-crusade").length >= 6);
  });

  await t("a staff member who is not a video room admin can't delete", async () => {
    g.__who = "user_staff";
    const r = await del("global-men-crusade");
    g.__who = "user_admin";
    assert.equal(r.status, 403);
    assert.ok((await list()).includes("global-men-crusade"));
  });

  await t("signed out can't delete", async () => {
    g.__who = undefined;
    const r = await del("global-men-crusade");
    g.__who = "user_admin";
    assert.equal(r.status, 403);
  });

  await t("deleting a room takes it off the list with everything stored for it", async () => {
    const r = await del("global-men-crusade");
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.deepEqual(await list(), [SIMULCAST_MAIN, "hslhs"].sort());
    assert.deepEqual(keysOf("global-men-crusade"), []);
    const registry = g.__kvStore?.get("neo:video:rooms") as Record<string, unknown>;
    assert.equal("global-men-crusade" in registry, false);
  });

  await t("other rooms keep their codes", async () => {
    assert.equal((await codes.listCodes("hslhs")).length, 3);
    assert.equal((await codes.listCodes(SIMULCAST_MAIN)).length, 2);
  });

  await t("new codes clear the old codes' claims", async () => {
    const kv = (await import("../kv")).kv;
    for (const c of await codes.listCodes("hslhs")) await kv.set(`neo:video:claim:hslhs:${c.code}`, "device-1");
    assert.equal((await codes.regenerateCodes("hslhs")).regenerated, 3);
    assert.equal(keysOf("hslhs").some((k) => k.includes(":claim:")), false);
    assert.equal((await codes.listCodes("hslhs")).length, 3);
  });

  await t("a room an earlier delete left half done can still be deleted", async () => {
    // As on production 18 Dec: its codes went, then the delete failed
    // before taking it off the list.
    assert.equal((await create("Half Gone", "half-gone")).ok, true);
    const kv = (await import("../kv")).kv;
    await kv.del("neo:video:codes:half-gone");
    await kv.set("neo:video:layout:half-gone:1", { tiles: [] });
    assert.equal((await del("half-gone")).status, 200);
    assert.equal((await list()).includes("half-gone"), false);
    assert.deepEqual(keysOf("half-gone"), []);
  });

  await t("deleting it again says there is no such room", async () => {
    const r = await del("global-men-crusade");
    assert.equal(r.status, 404);
    assert.equal(r.body.error, "No such room.");
  });

  await t("the default room can't be deleted", async () => {
    const r = await del(SIMULCAST_MAIN);
    assert.equal(r.status, 409);
    assert.ok((await list()).includes(SIMULCAST_MAIN));
    assert.equal((await codes.listCodes(SIMULCAST_MAIN)).length, 2);
  });

  await t("a bad slug is refused", async () => {
    assert.equal((await del("../neo:video:rooms")).status, 400);
    assert.equal((await del("")).status, 400);
  });

  await t("the slug can be used again, starting from fresh codes", async () => {
    assert.equal((await create("Global Men Crusade 2", "global-men-crusade", 4)).ok, true);
    assert.equal((await codes.listCodes("global-men-crusade")).length, 4);
    assert.equal(keysOf("global-men-crusade").some((k) => k.includes(":claim:")), false);
  });

  console.log(`videoRoomDelete: ${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
