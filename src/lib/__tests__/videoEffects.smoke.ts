/**
 * Smoke test for what Video Effects remembers and works out (src/lib/effects):
 * the settings, what is kept in the browser, the outline and the automatic
 * quality. The drawing itself is checked in tests/unit/effects-engine.spec.ts.
 */
import assert from "node:assert/strict";
import { dropPatches, steady } from "../effects/outline";
import * as S from "../effects/settings";

class Box {
  m = new Map<string, string>();
  full = false;
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => {
    if (this.full) throw new Error("QuotaExceededError");
    this.m.set(k, String(v));
  };
  removeItem = (k: string) => void this.m.delete(k);
}
const g = globalThis as unknown as Record<string, unknown>;
let local = new Box();
let session = new Box();
/** A browser; `newVisit` keeps what is stored but not this visit's. */
function browser(newVisit = false) {
  if (!newVisit) local = new Box();
  session = new Box();
  g.localStorage = local;
  g.sessionStorage = session;
  g.window = { localStorage: local, sessionStorage: session };
}

let n = 0;
let finished = false;
process.on("exit", () => {
  if (!finished) {
    console.error("did not finish");
    process.exitCode = 1;
  }
});
async function t(name: string, f: () => void | Promise<void>) {
  browser();
  await f();
  n++;
  console.log(`ok ${name}`);
}

async function main() {
  const store = await import("../effects/effectsStore");
  const glam: S.EffectsSettings = {
    ...S.EFFECTS_OFF,
    makeup: S.MAKEUP_PRESETS[3].values,
    lenses: { ...S.LENSES_OFF, head: "crown" },
    background: { type: "preset", key: "boardroom" },
  };

  await t("everything starts off", () => {
    const s = store.loadEffects("sunday");
    assert.deepEqual(s, S.EFFECTS_OFF);
    assert.deepEqual(S.effectNeeds(s), { any: false, face: false, person: false });
    assert.deepEqual(S.activeGroups(s), []);
  });

  await t("whatever is stored comes back whole and in range", () => {
    const s = S.cleanEffects({ touchUp: { smooth: 900, light: "x", exposure: -5 }, makeup: { lipstick: { shade: "neon", amount: 40 } }, lenses: { eyes: "crown", head: "crown" }, look: { id: "gone" }, background: { type: "preset", key: "gone" }, extra: 1 });
    assert.equal(s.touchUp.smooth, 100);
    assert.equal(s.touchUp.light, 0);
    assert.equal(s.touchUp.exposure, 0);
    assert.deepEqual(s.makeup.lipstick, { shade: "rose", amount: 40 });
    assert.equal(s.lenses.eyes, null, "a hat is not glasses");
    assert.equal(s.lenses.head, "crown");
    assert.equal(s.look.id, "original");
    assert.deepEqual(s.background, { type: "none" });
    assert.ok(!("extra" in s));
    for (const junk of [null, "x", 3, []]) assert.deepEqual(S.cleanEffects(junk), S.EFFECTS_OFF);
  });

  await t("each kind asks only for what it needs", () => {
    const need = (c: Partial<S.EffectsSettings>) => S.effectNeeds({ ...S.EFFECTS_OFF, ...c });
    assert.deepEqual(need({ background: { type: "blur", amount: 30 } }), { any: true, face: false, person: true });
    assert.deepEqual(need({ background: { type: "blur", amount: 0 } }), { any: false, face: false, person: false });
    assert.deepEqual(need({ look: { id: "warm", amount: 50 } }), { any: true, face: false, person: false });
    assert.deepEqual(need({ lenses: { ...S.LENSES_OFF, scene: "hearts" } }), { any: true, face: false, person: false });
    assert.deepEqual(need({ lenses: { ...S.LENSES_OFF, eyes: "aviators" } }), { any: true, face: true, person: false });
    assert.deepEqual(need({ touchUp: { ...S.TOUCH_UP_OFF, exposure: 60 } }), { any: true, face: false, person: false });
  });

  await t("every ready-made look is one the settings accept as it is", () => {
    for (const p of S.TOUCH_UP_PRESETS) assert.deepEqual(S.cleanEffects({ touchUp: p.values }).touchUp, p.values, p.id);
    for (const p of S.MAKEUP_PRESETS) assert.deepEqual(S.cleanEffects({ makeup: p.values }).makeup, p.values, p.id);
  });

  await t("the background is kept; the rest only for this visit, unless asked", () => {
    assert.equal(store.saveEffects(glam, "sunday"), true);
    assert.deepEqual(store.loadEffects("sunday"), glam, "from the join screen into the room");
    assert.ok(!Array.from(local.m.values()).some((v) => v.includes('"head":"crown"')), "nothing of the look is stored unasked");
    browser(true);
    assert.deepEqual(store.loadEffects("sunday"), { ...S.EFFECTS_OFF, background: glam.background }, "next time");
    store.saveEffects(glam, "sunday");
    store.setKeepsLook(true, glam, "sunday");
    browser(true);
    assert.deepEqual(store.loadEffects("sunday"), glam, "asked to keep it");
    store.setKeepsLook(false, glam, "sunday");
    browser(true);
    assert.deepEqual(store.loadEffects("sunday").makeup, S.MAKEUP_OFF, "and to stop");
  });

  await t("a background saved before Video Effects is still there, and still written", () => {
    local.setItem("nc:background-mode", JSON.stringify({ type: "preset", key: "library" }));
    assert.deepEqual(store.loadEffects("sunday").background, { type: "preset", key: "library" });
    local.setItem("nc:background-mode", JSON.stringify({ type: "blur" }));
    assert.deepEqual(store.loadEffects("sunday").background, { type: "blur", amount: 55 });
    local.setItem("nc:background-mode", JSON.stringify({ type: "custom" }));
    local.setItem("nc:bg-custom-image:sunday", "data:image/jpeg;base64,AAAA");
    assert.deepEqual(store.loadEffects("sunday").background, { type: "custom", id: store.OLD_ID, fit: "cover" });
    assert.deepEqual(store.loadEffects("monday").background, { type: "none" }, "another meeting's picture is not shown");

    store.saveEffects({ ...S.EFFECTS_OFF, background: { type: "preset", key: "office" } }, "sunday");
    assert.deepEqual(JSON.parse(local.getItem("nc:background-mode")!), { type: "preset", key: "office" });
    store.saveEffects(glam, "sunday");
    assert.deepEqual(JSON.parse(local.getItem("nc:background-mode")!), { type: "none" }, "one the older version does not have");
    assert.equal(local.getItem("nc:bg-custom-image:sunday"), "data:image/jpeg;base64,AAAA", "the old picture is not touched");
  });

  await t("an uploaded picture is used only in its own meeting", () => {
    const mine: S.EffectsSettings = { ...S.EFFECTS_OFF, background: { type: "custom", id: "pic-1", fit: "contain" } };
    store.saveEffects(mine, "sunday");
    assert.deepEqual(store.loadEffects("sunday").background, mine.background);
    assert.deepEqual(store.loadEffects("monday").background, { type: "none" });
  });

  await t("storage that is full says so and breaks nothing", () => {
    local.full = true;
    session.full = true;
    assert.equal(store.saveEffects(glam, "sunday"), false);
    assert.deepEqual(store.loadEffects("sunday"), S.EFFECTS_OFF);
    assert.equal(store.saveLook("Sunday Service", glam), null);
  });

  await t("my looks: saved, replaced by name, deleted, and no more than twenty", () => {
    assert.equal(store.saveLook("  ", glam), null);
    const [a] = store.saveLook("Sunday Service", glam)!;
    assert.deepEqual(store.loadLooks(), [{ id: a.id, name: "Sunday Service", settings: glam }]);
    const again = store.saveLook("sunday service", S.EFFECTS_OFF)!;
    assert.equal(again.length, 1);
    assert.equal(again[0].id, a.id);
    assert.deepEqual(again[0].settings, S.EFFECTS_OFF);
    for (let i = 1; i < store.MAX_LOOKS; i++) assert.ok(store.saveLook(`Look ${i}`, glam));
    assert.equal(store.saveLook("One more", glam), null);
    assert.equal(store.deleteLook(a.id).length, store.MAX_LOOKS - 1);
  });

  await t("favourites come and go; recently used is newest first, once each", () => {
    assert.deepEqual(store.toggleFavourite("lens:crown"), ["lens:crown"]);
    assert.deepEqual(store.toggleFavourite("bg:office"), ["bg:office", "lens:crown"]);
    assert.deepEqual(store.toggleFavourite("lens:crown"), ["bg:office"]);
    assert.deepEqual(store.noteRecent(glam), ["bg:boardroom", "lens:crown"]);
    assert.deepEqual(store.noteRecent({ ...S.EFFECTS_OFF, look: { id: "warm", amount: 80 } }), ["look:warm", "bg:boardroom", "lens:crown"]);
    assert.deepEqual(store.noteRecent(glam), ["bg:boardroom", "lens:crown", "look:warm"]);
  });

  await t("a picture that cannot be used is refused in plain words", () => {
    const ok = { type: "image/png", size: 1000 };
    assert.equal(store.pictureProblem(ok, { width: 1280, height: 720 }), null);
    assert.match(store.pictureProblem({ type: "image/svg+xml", size: 10 })!, /JPG, PNG or WebP/);
    assert.match(store.pictureProblem({ type: "application/pdf", size: 10 })!, /JPG, PNG or WebP/);
    assert.match(store.pictureProblem({ type: "image/jpeg", size: 16 * 1024 * 1024 })!, /over 15 MB/);
    assert.match(store.pictureProblem(ok, { width: 100, height: 100 })!, /too small/);
    assert.match(store.pictureProblem(ok, { width: 20_000, height: 1000 })!, /too large/);
  });

  /* ---- the outline ---- */

  const W = 256;
  const box = (m: Uint8Array, x: number, y: number, w: number, h: number, v = 255) => {
    for (let j = y; j < y + h; j++) m.fill(v, j * W + x, j * W + x + w);
  };
  await t("a stray patch of the room is dropped; a second person is not", () => {
    const m = new Uint8Array(W * W);
    box(m, 80, 60, 90, 196);
    box(m, 220, 200, 14, 14);
    box(m, 10, 100, 45, 156);
    dropPatches(m, W, W);
    assert.equal(m[207 * W + 227], 0, "the patch");
    assert.equal(m[150 * W + 120], 255, "the person");
    assert.equal(m[180 * W + 30], 255, "the person beside them");
    const nobody = new Uint8Array(W * W);
    dropPatches(nobody, W, W);
    assert.ok(nobody.every((v) => v === 0));
  });

  await t("an edge that wavers is eased; someone moving is followed at once", () => {
    const before = Uint8Array.from([100, 0, 255]);
    const next = Uint8Array.from([120, 255, 0]);
    steady(next, before);
    assert.ok(next[0] > 100 && next[0] < 120);
    assert.equal(next[1], 255);
    assert.equal(next[2], 0);
  });

  /* ---- automatic quality ---- */

  await t("a slow computer steps down soon, and up again only after a steady while", () => {
    const q = new S.AutoQuality("balanced");
    let now = 0;
    const run = (ms: number, seconds: number) => {
      const seen: string[] = [];
      for (const end = now + seconds * 1000; now < end; now += 100) if (q.sample(ms, now)) seen.push(q.level);
      return seen;
    };
    assert.deepEqual(run(60, 1), [], "one slow second is nothing");
    assert.deepEqual(run(60, 1), ["saver"]);
    assert.deepEqual(run(60, 10), [], "there is nothing below");
    assert.deepEqual(run(10, 9), []);
    assert.deepEqual(run(10, 2), ["balanced"]);
    assert.deepEqual(run(60, 3), ["saver"], "it did not fit after all");
    assert.deepEqual(run(10, 60), [], "so it is not tried again for a while");
  });

  await t("a slow camera is not a slow computer", () => {
    assert.equal(S.lateness(40, 0, "balanced"), 33, "none missed: not slow");
    assert.equal(S.lateness(40, 0.5, "balanced"), 40, "every other one missed: slow");
    assert.equal(S.lateness(9, 0, "high"), 9);
    const q = new S.AutoQuality("balanced");
    const run = (ms: number, missed: number, from: number, to: number) => {
      for (let now = from; now < to; now += 100) q.sample(S.lateness(ms, missed, q.level), now);
      return q.level;
    };
    assert.equal(run(40, 0.02, 0, 60_000), "balanced");
    assert.equal(run(40, 0.5, 60_000, 63_000), "saver");
    assert.equal(run(40, 0.02, 63_000, 75_000), "balanced", "and not left there for good");
  });

  finished = true;
  console.log(`\n${n} checks passed`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
