// Run: npx tsx src/lib/__tests__/studioKey.smoke.ts
//
// The Studio opens only with its room's key (or for a signed-in video
// admin): participants had opened the bare Studio link on their phones and
// pressed Go live on the programme (19 Dec 2026). The key is an HMAC of the
// room, so one room's key opens no other room's Studio.

import assert from "node:assert/strict";
import { isStudioKey, studioKey } from "../studioKey";

let n = 0;
const t = (name: string, fn: () => void) => {
  fn();
  n++;
  console.log(`  ok  ${name}`);
};

process.env.STUDIO_KEY_SECRET = "";
process.env.AMS_REST_KEY = "";
process.env.CLERK_SECRET_KEY = "";

t("with no secret there is no key, and nothing opens the Studio", () => {
  assert.equal(studioKey("fala2026"), null);
  assert.equal(isStudioKey("fala2026", ""), false);
  assert.equal(isStudioKey("fala2026", "anything"), false);
});

process.env.AMS_REST_KEY = "ams-secret-for-test";

t("a room's key is stable, 16 URL-safe characters", () => {
  const k = studioKey("fala2026");
  assert.ok(k);
  assert.match(k!, /^[A-Za-z0-9_-]{16}$/);
  assert.equal(studioKey("fala2026"), k);
});

t("the right key opens its own room only", () => {
  const k = studioKey("fala2026")!;
  assert.equal(isStudioKey("fala2026", k), true);
  assert.equal(isStudioKey("fala2026", ` ${k} `), true);
  assert.equal(isStudioKey("other-room", k), false);
  assert.notEqual(studioKey("other-room"), k);
});

t("a wrong, short, missing or room-name key is refused", () => {
  const k = studioKey("fala2026")!;
  assert.equal(isStudioKey("fala2026", k.slice(0, 15)), false);
  assert.equal(isStudioKey("fala2026", k.slice(0, 15) + (k[15] === "A" ? "B" : "A")), false);
  assert.equal(isStudioKey("fala2026", undefined), false);
  assert.equal(isStudioKey("fala2026", null), false);
  assert.equal(isStudioKey("fala2026", "fala2026"), false);
});

t("STUDIO_KEY_SECRET, when set, takes over (rotating it changes every key)", () => {
  const before = studioKey("fala2026");
  process.env.STUDIO_KEY_SECRET = "dedicated-studio-secret";
  const after = studioKey("fala2026");
  assert.notEqual(after, before);
  assert.equal(isStudioKey("fala2026", before), false);
  assert.equal(isStudioKey("fala2026", after), true);
});

console.log(`\n${n} checks passed`);
