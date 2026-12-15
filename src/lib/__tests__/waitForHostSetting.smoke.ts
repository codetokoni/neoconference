// Run: npx tsx src/lib/__tests__/waitForHostSetting.smoke.ts
//
// A meeting's owner can turn off "Wait for a host before people can join",
// so a link like /prayingfordku lets people straight in even when nobody is
// in the meeting yet. Before, it could only be chosen when the meeting was
// made. Through the real GET/PATCH /api/events/[id] with Clerk and KV stood
// in for (./apiV1-stubs).

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "";
process.env.ADMIN_EMAILS = "";

type Stubbed = typeof globalThis & { __users: Record<string, { emails?: string[] }>; __who?: string };
const g = globalThis as Stubbed;
g.__users = { user_owner: { emails: ["owner@example.com"] }, user_other: { emails: ["other@example.com"] } };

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
  const { eventStore } = await import("../eventStore");
  const R = await import("../../app/api/events/[id]/route");
  const now = new Date().toISOString();
  await eventStore.create({
    id: "ev_pray", slug: "pray", name: "pray", ownerUserId: "user_owner", ownerEmail: "owner@example.com",
    state: "live", isPermanent: true, visibility: "unlisted", createdAt: now, updatedAt: now, roles: [],
    waitForHost: true,
  } as unknown as Parameters<typeof eventStore.create>[0]);

  const stored = async () => (await eventStore.byId("ev_pray"))?.waitForHost;
  async function patch(who: string, body: unknown) {
    g.__who = who;
    const res = await R.PATCH(
      new Request("https://neolinguameet.com/api/events/ev_pray", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ id: "ev_pray" }) },
    );
    return res.status;
  }
  async function shown() {
    g.__who = "user_owner";
    const res = await R.GET(new Request("https://neolinguameet.com/api/events/ev_pray"), {
      params: Promise.resolve({ id: "ev_pray" }),
    });
    return ((await res.json()) as { event: { waitForHost: boolean } }).event.waitForHost;
  }

  console.log("wait for a host, as a setting");

  await t("the owner's Manage view shows it on", async () => {
    assert.equal(await shown(), true);
  });

  await t("someone else cannot turn it off", async () => {
    assert.equal(await patch("user_other", { waitForHost: false }), 403);
    assert.equal(await stored(), true);
  });

  await t("a save without it, or with a non-yes/no value, leaves it alone", async () => {
    assert.equal(await patch("user_owner", { name: "Praying" }), 200);
    // Nothing else in it, so nothing to save.
    assert.equal(await patch("user_owner", { waitForHost: "no" }), 400);
    assert.equal(await stored(), true);
  });

  await t("the owner turns it off; the room's join gate reads that as off", async () => {
    assert.equal(await patch("user_owner", { waitForHost: false }), 200);
    assert.equal(await stored(), false);
    assert.equal(await shown(), false);
  });

  await t("and back on", async () => {
    assert.equal(await patch("user_owner", { waitForHost: true }), 200);
    assert.equal(await stored(), true);
    assert.equal(await shown(), true);
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
