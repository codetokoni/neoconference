/**
 * Smoke test for what Video Effects remembers and works out (src/lib/effects):
 * the settings, what is kept in the browser, the outline and the automatic
 * quality. The drawing itself is checked in tests/unit/effects-engine.spec.ts.
 */
import assert from "node:assert/strict";
import { faceAt, People, steady } from "../effects/outline";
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
  /** The person at the camera, and something (or somebody) beside them. */
  const two = (o: { beside?: boolean; neck?: number } = {}) => {
    const m = new Uint8Array(W * W);
    box(m, 80, 60, 90, 196);
    if (o.beside !== false) box(m, 190, 100, 50, 156);
    if (o.neck) box(m, 170, 150, 20, 60, o.neck);
    return m;
  };
  const at = (m: Uint8Array, x: number, y: number) => m[y * W + x];
  const ME = [120, 150] as const;
  const BESIDE = [215, 180] as const;
  /** A face 40 high, its nose here. */
  const face = (x: number, y: number) => faceAt(x / W, y / W, 40, W, W);
  const faceBeside = [face(215, 120)];

  await t("what stands beside the person goes unless a face was seen in it; the person always stays", () => {
    const people = new People();
    const thing = two();
    people.keep(thing, W, W, [], 0);
    assert.equal(at(thing, ...BESIDE), 0, "the jacket on the chair");
    assert.equal(at(thing, ...ME), 255, "the person, whose own face was not seen either");
    assert.ok(people.asking, "worth looking for a face there");
    const somebody = two();
    people.keep(somebody, W, W, faceBeside, 500);
    assert.equal(at(somebody, ...BESIDE), 255, "the person beside them");
    for (let now = 1000; now < 200_000; now += 500) {
      const down = two();
      people.keep(down, W, W, now < 40_000 ? [] : faceBeside, now);
      assert.equal(at(down, ...BESIDE), 255, `looking down at ${now}`);
      assert.ok(people.asking, "and still looked at, so that they are not forgotten");
    }
    // Gone for over a minute, and what is there now is a thing again.
    const left = two();
    for (let now = 200_000; now < 262_000; now += 500) {
      left.set(two());
      people.keep(left, W, W, [], now);
    }
    assert.equal(at(left, ...BESIDE), 0, "a minute after the last face");
    const alone = two({ beside: false });
    people.keep(alone, W, W, [], 263_000);
    assert.equal(people.asking, false, "nothing to ask about");
  });

  await t("something bigger than the person does not take their place once their face is seen", () => {
    const people = new People();
    const chair = () => {
      const m = new Uint8Array(W * W);
      box(m, 20, 60, 90, 196);
      box(m, 140, 40, 100, 216);
      return m;
    };
    people.keep(chair(), W, W, [], 0);
    const m = chair();
    people.keep(m, W, W, [face(65, 90)], 500);
    assert.equal(at(m, 65, 150), 255, "the person");
    assert.equal(at(m, 190, 150), 0, "the high chair");
    // Much smaller, and it is somebody further back: the one at the camera stays as well.
    const far = two();
    new People().keep(far, W, W, faceBeside, 0);
    assert.equal(at(far, ...ME), 255);
  });

  await t("two of a size with no face to be seen: it is the same one all the time", () => {
    const people = new People();
    for (let i = 0; i < 20; i++) {
      const m = new Uint8Array(W * W);
      box(m, 20, 60 + (i % 2) * 12, 90, 196 - (i % 2) * 12);
      box(m, 140, 66, 90, 190);
      people.keep(m, W, W, [], i * 50);
      assert.equal(at(m, 65, 150), 255, `picture ${i}`);
      assert.equal(at(m, 185, 150), 0, `picture ${i}`);
    }
  });

  await t("a faint or a thin neck does not join a thing to the person", () => {
    for (const neck of [140, 165]) {
      const m = two({ neck });
      new People().keep(m, W, W, [], 0);
      assert.equal(at(m, ...BESIDE), 0, `a neck of ${neck}`);
      assert.equal(at(m, ...ME), 255);
    }
    const thin = two();
    box(thin, 170, 150, 20, 7);
    new People().keep(thin, W, W, [], 0);
    assert.equal(at(thin, ...BESIDE), 0, "a strap");
  });

  await t("somebody beside the person may move about without looking up", () => {
    const people = new People();
    const walk = (x: number, faces: ReturnType<typeof face>[], now: number) => {
      const m = new Uint8Array(W * W);
      box(m, 4, 60, 80, 196);
      box(m, x, 120, 24, 136);
      people.keep(m, W, W, faces, now);
      return at(m, x + 12, 200);
    };
    walk(100, [faceAt(112 / W, 130 / W, 14, W, W)], 0);
    for (let x = 100; x <= 228; x += 4) assert.equal(walk(x, [], (x - 99) * 300), 255, `at ${x}`);
  });

  await t("a thing run together with the person does not borrow their face", () => {
    const people = new People();
    for (let now = 0; now < 3000; now += 100) people.keep(two({ neck: 255 }), W, W, [face(125, 100)], now);
    const m = two();
    people.keep(m, W, W, [face(125, 100)], 3000);
    assert.equal(at(m, ...ME), 255);
    assert.equal(at(m, ...BESIDE), 0);
  });

  await t("a family across the room all stay, and nobody comes and goes as they move a little", () => {
    const people = new People();
    /** Two of them, the nearer one this wide; a lamp; no face to be found. */
    const room = (wide: number, now: number) => {
      const m = new Uint8Array(W * W);
      box(m, 40, 128, wide, 128);
      box(m, 150, 156, 50, 100);
      box(m, 220, 20, 16, 24);
      people.keep(m, W, W, [], now);
      assert.equal(at(m, 50, 200), 255, "the nearer one");
      assert.equal(at(m, 228, 32), 0, "the lamp");
      return at(m, 175, 220);
    };
    assert.equal(room(72, 0), 255, "a seventh of the picture");
    for (let i = 1; i < 20; i++) assert.equal(room(i % 2 ? 88 : 80, i * 50), 255, `picture ${i}`);
    assert.equal(room(104, 1000), 0, "come near, where a face would be found");
    assert.equal(room(88, 1050), 0, "and no further back than before");
    assert.equal(room(72, 1100), 255);
    people.reset();
    assert.equal(room(88, 1150), 0, "another camera begins afresh");
  });

  await t("the app keeps and hides exactly the same (OutlineTest.kt has the same scenes and the same sum)", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    const people = new People();
    let sum = 0;
    for (let i = 0; i < 400; i++) {
      const [w, h] = i % 50 < 25 ? [256, 144] : [256, 256];
      const m = new Uint8Array(w * h);
      for (let b = 3 + next(4); b > 0; b--) {
        const [x, y, v] = [next(w - 8), next(h - 8), 60 + next(196)];
        const [bw, bh] = [4 + next(Math.min(110, w - x - 4)), 4 + next(Math.min(130, h - y - 4))];
        for (let j = y; j < y + bh; j++) m.fill(v, j * w + x, j * w + x + bw);
      }
      const faces = next(3) ? Array.from({ length: next(3) }, () => faceAt(next(1000) / 1000, next(1000) / 1000, 10 + next(60), w, h)) : null;
      if (i % 90 === 89) people.reset();
      people.keep(m, w, h, faces, i * 700);
      for (let p = 0; p < m.length; p++) sum = (sum * 31 + m[p]) % 1000003;
      sum = (sum * 31 + (people.asking ? 1 : 0)) % 1000003;
    }
    assert.equal(sum, 369728);
  });

  await t("without a face finder everybody stays, and a stray patch still goes", () => {
    const m = two();
    box(m, 20, 200, 14, 14);
    new People().keep(m, W, W, null, 0);
    assert.equal(at(m, ...BESIDE), 255);
    assert.equal(at(m, 27, 207), 0, "the patch");
  });

  await t("nothing faint is left where nobody is, and the person's own soft edge is", () => {
    const m = two({ beside: false });
    box(m, 10, 100, 40, 100, 60);
    box(m, 76, 60, 4, 196, 80);
    new People().keep(m, W, W, [], 0);
    assert.equal(at(m, 30, 150), 0, "a wisp of the room");
    assert.equal(at(m, 77, 150), 80, "the edge");
    const nobody = new Uint8Array(W * W).fill(50);
    new People().keep(nobody, W, W, [], 0);
    assert.ok(nobody.every((v) => v === 0));
  });

  await t("a hand held up stays; once it has not moved for a while it is a thing", () => {
    const people = new People();
    const hand = (now: number) => {
      const m = two({ beside: false });
      box(m, 200, 40, 32, 50);
      people.keep(m, W, W, [], now);
      return at(m, 216, 60);
    };
    people.keep(two({ beside: false }), W, W, [], 0);
    assert.equal(hand(100), 255);
    assert.equal(hand(2000), 255);
    assert.equal(hand(4000), 0);
    assert.equal(hand(4100), 0, "and does not blink back");
  });

  await t("an arm joined at a thin wrist stays; a thing just hidden and then leant against does not", () => {
    const joined = () => {
      const m = two({ beside: false });
      box(m, 170, 150, 20, 7);
      box(m, 190, 130, 40, 50);
      return m;
    };
    const faint = joined();
    box(faint, 170, 150, 20, 7, 140);
    new People().keep(faint, W, W, [], 0);
    assert.equal(at(faint, 210, 150), 0, "a faint bridge is no wrist");
    const arm = joined();
    new People().keep(arm, W, W, [], 0);
    assert.equal(at(arm, 210, 150), 255, "the arm");
    const people = new People();
    const apart = two({ beside: false });
    box(apart, 190, 130, 40, 50);
    people.keep(apart, W, W, [], 0);
    assert.equal(at(apart, 210, 150), 0, "the bag");
    const leant = joined();
    people.keep(leant, W, W, [], 3000);
    assert.equal(at(leant, 210, 150), 0, "the bag, leant against");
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
