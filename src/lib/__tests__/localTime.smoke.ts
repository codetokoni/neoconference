// Run: npx tsx src/lib/__tests__/localTime.smoke.ts
//
// Every time on a meeting page names its zone (src/lib/localTime.ts,
// src/components/LocalTime.tsx). Pages are drawn on the server, which runs
// on UTC, and a bare toLocaleString() there said "9:00 AM" with nothing to
// say it was UTC: FALA2026's guests in South Africa read it two hours early.
// The real meeting page is drawn here, with Clerk and KV stood in for.

import assert from "node:assert/strict";
import "./apiV1-stubs/install";

process.env.CLERK_SECRET_KEY = "sk_test_local_time";
process.env.KV_REST_API_URL = "https://kv.invalid";
process.env.KV_REST_API_TOKEN = "stub";

const g = globalThis as typeof globalThis & { __users: Record<string, { plan?: string; emails?: string[] }>; __who?: string };
g.__users = { user_owner: { plan: "pro", emails: ["owner@example.com"] } };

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
  const { renderToStaticMarkup } = await import("react-dom/server");
  (globalThis as { React?: unknown }).React = await import("react");
  const { formatInZone, zoneName } = await import("../localTime");
  const { eventStore } = await import("../eventStore");
  const Page = (await import("../../app/e/[slug]/page")).default;

  // FALA2026's start: 09:00 UTC on Fri 4 Dec 2026 (a year is added once that is not this year).
  const fala = Date.UTC(2026, 11, 4, 9, 0);

  await t("the same moment, read in each zone, says which zone", () => {
    assert.match(formatInZone(fala, "UTC"), /^Fri 4 Dec( 2026)?, 09:00 UTC$/);
    assert.match(formatInZone(fala, "Africa/Johannesburg"), /^Fri 4 Dec( 2026)?, 11:00 GMT\+2$/);
    assert.match(formatInZone(fala, "Africa/Lagos"), /^Fri 4 Dec( 2026)?, 10:00 GMT\+1$/);
    assert.match(formatInZone(fala, "America/New_York"), /^Fri 4 Dec( 2026)?, 04:00 (EST|GMT-5)$/);
  });

  await t("the date moves with the zone across midnight", () => {
    const late = Date.UTC(2026, 11, 4, 23, 30);
    assert.match(formatInZone(late, "Africa/Johannesburg"), /^Sat 5 Dec( 2026)?, 01:30 GMT\+2$/);
    assert.match(formatInZone(late, "Pacific/Honolulu"), /^Fri 4 Dec( 2026)?, 13:30 /);
  });

  await t("a date alone carries the year; nonsense in gives nothing, a bad zone falls back to UTC", () => {
    assert.equal(formatInZone(fala, "UTC", "date"), "Fri 4 Dec 2026");
    assert.equal(formatInZone("not a date", "UTC"), "");
    assert.match(formatInZone(fala, "Not/AZone"), /09:00 UTC$/);
    assert.equal(zoneName(new Date(fala), "Etc/UTC"), "UTC");
  });

  await t("the meeting page names the zone of its start time (UTC as drawn), in a <time> the browser rewrites", async () => {
    const now = new Date().toISOString();
    // In an hour, on a whole minute; a paid meeting not yet live keeps its page (tickets).
    const at = new Date(Math.ceil((Date.now() + 3_600_000) / 60_000) * 60_000);
    await eventStore.create({
      id: "ev_tz", slug: "fala-tz", livekitRoom: "fala-tz", name: "FALA2026", ownerUserId: "user_owner", ownerEmail: "owner@example.com",
      state: "scheduled", scheduledAt: at.toISOString(), visibility: "public", waitingRoomEnabled: false, waitForHost: true,
      createdAt: now, updatedAt: now, roles: [], tickets: [{ id: "t1", name: "Seat", priceCents: 500, currency: "usd", active: true }],
    } as unknown as Parameters<typeof eventStore.create>[0]);
    const html = renderToStaticMarkup(await Page({ params: { slug: "fala-tz" } }));
    assert.ok(html.includes(`<time dateTime="${at.toISOString()}">${formatInZone(at, "UTC")}</time>`), html.slice(html.indexOf("Starts"), html.indexOf("Starts") + 300));
    assert.match(formatInZone(at, "UTC"), / UTC$/);
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
