import { expect, test } from "@playwright/test";
import { openBench, startBench, type Bench } from "./effectsHarness";
import type { Fx } from "./effectsPage";

/**
 * Video Effects, checked on the picture that would be sent (effectsPage.ts
 * reads the outgoing track). The drawn person stands in front of a wall of two
 * colours nobody has, so any of the room getting out is counted.
 */

type W = { __fx: Fx };
let bench: Bench;
test.describe.configure({ mode: "parallel" });
// With the graphics card where there is one, as people's browsers have.
test.use({ video: "off", trace: "off", launchOptions: { args: process.platform === "win32" ? ["--use-angle=d3d11", "--enable-gpu"] : [] } });
test.beforeEach(async ({ page }) => {
  bench = await startBench();
  await openBench(page, bench);
});
test.afterEach(async () => bench.close());

/** The edge of the outline is soft, so a little of what touches the person shows. */
const EDGE = 0.05;

test.describe("a protected background", () => {
  test("no picture with the room in it goes out, from the first one on", async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { __fx: f } = window as unknown as W;
      const cam = f.camera();
      const e = new f.EffectsEngine(f.pictures as never);
      e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" } }));
      e.start(cam.track, { output: true });
      const w = f.watch(e.output!);
      await f.until(() => w.seen.length > 0);
      const loading = e.status.person;
      await f.until(() => e.status.person === "ready");
      const before = w.seen.length;
      await f.settle(w, 1000, 12);
      const walls = w.seen.map((s) => s.wall);
      const face = f.average(w.last, 0.5, 0.42);
      return { loading, before, first: Math.max(...walls.slice(0, before)), after: Math.max(...walls.slice(before)), n: walls.length, face, corner: f.average(w.last, 0.05, 0.1) };
    });
    // Pictures were sent while the model was still loading, and none had the room in it.
    expect(r.loading).toBe("loading");
    expect(r.before).toBeGreaterThan(0);
    expect(r.first).toBe(0);
    expect(r.after).toBeLessThan(EDGE);
    expect(r.n - r.before).toBeGreaterThan(8);
    // And then the person, on the chosen colour.
    expect(r.face[0]).toBeGreaterThan(r.face[2] + 40);
    [14, 116, 144].forEach((v, i) => expect(Math.abs(r.corner[i] - v)).toBeLessThan(6));
  });

  test("nor after the camera is changed, or in the way other browsers do it", async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { __fx: f } = window as unknown as W;
      const s = f.merge({ background: { type: "preset", key: "boardroom" } });
      const out: number[] = [];
      const e = new f.EffectsEngine(f.pictures as never);
      e.setSettings(s);
      const go = async (person: boolean) => {
        const cam = f.camera({ person });
        e.start(cam.track, { output: true });
        const w = f.watch(e.output!);
        await f.until(() => w.seen.length > 12);
        out.push(Math.max(...w.seen.map((x) => x.wall)));
        cam.stop();
      };
      await go(true);
      await f.until(() => e.status.person === "ready");
      await go(false);
      await go(true);
      // Safari and Firefox have neither of these.
      const g = globalThis as unknown as Record<string, unknown>;
      const [P, G] = [g.MediaStreamTrackProcessor, g.MediaStreamTrackGenerator];
      g.MediaStreamTrackGenerator = undefined;
      await go(true);
      g.MediaStreamTrackGenerator = G;
      return { out, had: !!P };
    });
    expect(r.had).toBe(true);
    expect(r.out).toHaveLength(4);
    r.out.forEach((w) => expect(w).toBeLessThan(EDGE));
  });

  test("when the person cannot be found, only the background goes out, and trying again works", async ({ page }) => {
    bench.broken.push("selfie_segmenter");
    const r = await page.evaluate(async () => {
      const { __fx: f } = window as unknown as W;
      const cam = f.camera();
      const e = new f.EffectsEngine(f.pictures as never);
      e.setSettings(f.merge({ background: { type: "blur", amount: 25 }, lenses: { scene: "hearts" } as never }));
      e.start(cam.track, { output: true });
      const w = f.watch(e.output!);
      await f.until(() => e.status.person === "failed");
      const n = w.seen.length;
      await f.settle(w, 600, 8);
      // A light blur was asked for, but nothing may be made out: neighbouring
      // squares of the wall (a twelfth of the picture) are one colour now.
      const cell = 1 / 12;
      const [a, b] = [5.5, 6.5].map((x) => f.average(w.last, (x * cell * 9) / 16, 5.5 * cell));
      return { more: w.seen.length - n, wall: Math.max(...w.seen.map((x) => x.wall)), contrast: Math.max(...a.map((v, i) => Math.abs(v - b[i]))) };
    });
    expect(r.contrast).toBeLessThan(15);
    expect(r.more).toBeGreaterThan(5);
    expect(r.wall).toBe(0);
    bench.broken.length = 0;
    const again = await page.evaluate(async () => {
      const { __fx: f } = window as unknown as W;
      const cam = f.camera();
      const e = new f.EffectsEngine(f.pictures as never);
      e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" } }));
      e.start(cam.track, { output: true });
      e.retry();
      await f.until(() => e.status.person === "ready");
      return e.status.person;
    });
    expect(again).toBe("ready");
  });

  test("a browser that cannot draw sends a plain card, not the camera", async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { __fx: f } = window as unknown as W;
      for (const C of [HTMLCanvasElement, OffscreenCanvas]) {
        const real = C.prototype.getContext as (...a: unknown[]) => unknown;
        (C.prototype as unknown as Record<string, unknown>).getContext = function (this: unknown, kind: string, ...a: unknown[]) {
          return kind === "webgl2" ? null : real.call(this, kind, ...a);
        };
      }
      const cam = f.camera();
      const e = new f.EffectsEngine(f.pictures as never);
      e.setSettings(f.merge({ background: { type: "blur", amount: 55 } }));
      e.start(cam.track, { output: true });
      const w = f.watch(e.output!);
      await f.until(() => w.seen.length > 5);
      return { supported: e.status.supported, wall: Math.max(...w.seen.map((x) => x.wall)), face: f.average(w.last, 0.5, 0.42) };
    });
    expect(r.supported).toBe(false);
    expect(r.wall).toBe(0);
    expect(Math.max(...r.face)).toBeLessThan(50);
  });

  test("a blur is as strong at every quality", async ({ page }) => {
    const r = await page.evaluate(async () => {
      const { __fx: f } = window as unknown as W;
      const cam = f.camera({ person: false }, 1280, 720);
      const e = new f.EffectsEngine(f.pictures as never);
      e.setSettings(f.merge({ background: { type: "blur", amount: 55 } }));
      e.start(cam.track, { output: true });
      const w = f.watch(e.output!);
      await f.until(() => e.status.person === "ready");
      /** How different neighbouring squares of the wall still are, 0–255. */
      const contrast = () => {
        const c = w.last;
        const cell = 1 / 12;
        const a = f.average(c, (5.5 * cell * 9) / 16, 5.5 * cell);
        const b = f.average(c, (6.5 * cell * 9) / 16, 5.5 * cell);
        return Math.max(...a.map((v, i) => Math.abs(v - b[i])));
      };
      const out: Record<string, number> = {};
      for (const m of ["high", "balanced", "saver"] as const) {
        e.setMode(m);
        await f.settle(w);
        out[m] = contrast();
      }
      e.setSettings(f.merge({ background: { type: "blur", amount: 25 } }));
      await f.settle(w);
      out.light = contrast();
      return out;
    });
    // Squares of a twelfth of the picture: gone at medium, still there at light.
    for (const m of ["high", "balanced", "saver"]) expect(r[m], m).toBeLessThan(40);
    expect(Math.max(r.high, r.balanced, r.saver) - Math.min(r.high, r.balanced, r.saver)).toBeLessThan(12);
    expect(r.light).toBeGreaterThan(r.saver + 30);
  });
});

test("a face that cannot be followed takes only the makeup and lenses away", async ({ page }) => {
  bench.broken.push("face_landmarker");
  const r = await page.evaluate(async () => {
    const { __fx: f } = window as unknown as W;
    const cam = f.camera();
    const e = new f.EffectsEngine(f.pictures as never);
    e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" }, lenses: { eyes: "sunglasses" } as never, look: { id: "mono", amount: 100 } }));
    e.start(cam.track, { output: true });
    const w = f.watch(e.output!);
    await f.until(() => e.status.face === "failed" && e.status.person === "ready");
    await f.settle(w);
    return { corner: f.average(w.last, 0.05, 0.1), face: f.average(w.last, 0.5, 0.42) };
  });
  // The background and the colour look go on.
  expect(r.corner[2]).toBeGreaterThan(r.corner[0] + 80);
  expect(Math.max(...r.face) - Math.min(...r.face)).toBeLessThan(6);
  expect(r.face[0]).toBeGreaterThan(80);
});

test("choices change on the same track, and lipstick stays off the teeth", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { __fx: f } = window as unknown as W;
    const cam = f.camera({ mouthOpen: 1 }, 960, 540);
    const e = new f.EffectsEngine(f.pictures as never);
    // One quality throughout: a slow computer steps down, and that changes every colour a little.
    e.setMode("balanced");
    const off = f.merge({ touchUp: { exposure: 51 } as never });
    e.setSettings(off);
    e.start(cam.track, { output: true });
    const id = e.output!.id;
    const w = f.watch(e.output!);
    // Of the drawn face: x, y in its own units (drawnPerson.ts).
    const at = (x: number, y: number) => f.average(w.last, 0.5 + (x * 0.5 * 9) / 16, 0.45 + y * 0.5, 0.004);
    const read = () => ({ lip: at(0, 0.253), teeth: at(0, 0.3), forehead: at(0, -0.3) });
    await f.settle(w);
    const bare = read();
    e.setSettings(f.merge({ makeup: { lipstick: { shade: "red", amount: 100 } } as never }));
    await f.until(() => e.status.face === "ready");
    await f.settle(w, 900, 10);
    const made = read();
    e.setSettings(off);
    await f.settle(w);
    return { bare, made, back: read(), same: e.output!.id === id };
  });
  const moved = (a: number[], b: number[]) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));
  expect(r.same).toBe(true);
  // Redder than it was, next to its own green and blue.
  expect(r.made.lip[0] - r.made.lip[1]).toBeGreaterThan(r.bare.lip[0] - r.bare.lip[1] + 25);
  expect(moved(r.made.teeth, r.bare.teeth)).toBeLessThan(14);
  expect(moved(r.made.forehead, r.bare.forehead)).toBeLessThan(5);
  expect(moved(r.back.lip, r.bare.lip)).toBeLessThan(5);
});

// A slow camera as well: the next picture comes late in the time the last one's face is looked for.
for (const every of [33, 240]) test(`makeup stays on, however long a computer takes to find the face: a picture every ${every} ms`, async ({ page }) => {
  const r = await page.evaluate(async (every) => {
    const { __fx: f } = window as unknown as W;
    const cam = f.camera({}, 640, 360, every);
    const e = new f.EffectsEngine(f.pictures as never);
    e.setMode("balanced");
    e.setSettings(f.merge({ makeup: { lipstick: { shade: "red", amount: 100 } } as never }));
    e.start(cam.track, { output: true });
    const x = e as unknown as { finders: { face: { find: (...a: unknown[]) => Promise<unknown> } }; tracker: { at: (...a: unknown[]) => { shown: number }[] } };
    await f.until(() => e.status.face === "ready");
    const face = x.finders.face;
    const find = face.find.bind(face);
    let open = 0;
    Object.defineProperty(face, "busy", { get: () => open > 0 });
    face.find = async (...a) => {
      open++;
      const found = await find(...a);
      await f.wait(400);
      open--;
      return found;
    };
    const at = x.tracker.at.bind(x.tracker);
    const shown: number[] = [];
    x.tracker.at = (...a) => {
      const faces = at(...a);
      shown.push(faces[0]?.shown ?? 0);
      return faces;
    };
    await f.until(() => shown.length >= 16);
    return shown.slice(8);
  }, every);
  // From when it has faded in: every picture has all of it.
  expect(Math.min(...r), JSON.stringify(r)).toBe(1);
});

test("touch up does not whiten: every skin tone keeps its own colour", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { __fx: f } = window as unknown as W;
    const cam = f.camera({}, 960, 540);
    const e = new f.EffectsEngine(f.pictures as never);
    const none = f.merge({ look: { id: "natural", amount: 1 } });
    e.setSettings(none);
    e.start(cam.track, { output: true });
    const w = f.watch(e.output!);
    const cheek = () => f.average(w.last, 0.5 + (0.2 * 0.5 * 9) / 16, 0.45 + 0.02 * 0.5, 0.02);
    const out: { skin: string; preset: string; before: number[]; after: number[] }[] = [];
    for (const skin of ["#f1cdb4", "#c98f6b", "#8a5a3c", "#4a2e20"]) {
      cam.set({ skin });
      e.setSettings(none);
      await f.settle(w, 300);
      const before = cheek();
      for (const [preset, touchUp, foundation] of [
        ["Professional", { smooth: 35, blemish: 35, light: 30, underEye: 35, sharpness: 20 }, 0],
        ["Soft Touch + foundation", { smooth: 55, blemish: 45, light: 20, underEye: 30, glow: 25 }, 100],
      ] as const) {
        e.setSettings(f.merge({ touchUp: touchUp as never, makeup: { foundation } as never }));
        await f.until(() => e.status.face === "ready");
        await f.settle(w, 500, 8);
        out.push({ skin, preset, before, after: cheek() });
      }
    }
    return out;
  });
  expect(r).toHaveLength(8);
  for (const { skin, preset, before, after } of r) {
    const sum = (v: number[]) => v[0] + v[1] + v[2];
    const why = `${skin} ${preset}: ${before.map(Math.round)} → ${after.map(Math.round)}`;
    // Lit a little; never to another tone.
    expect(sum(after) / sum(before), why).toBeGreaterThan(0.93);
    expect(sum(after) / sum(before), why).toBeLessThan(1.22);
    // The balance of red, green and blue is the person's own.
    before.forEach((v, i) => expect(Math.abs(after[i] / sum(after) - v / sum(before)), why).toBeLessThan(0.025));
  }
});

test("nothing chosen: the camera goes out as it is, and no model is fetched", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { __fx: f } = window as unknown as W;
    const cam = f.camera();
    const e = new f.EffectsEngine(f.pictures as never);
    e.setSettings(f.EFFECTS_OFF);
    e.start(cam.track, { output: true });
    const w = f.watch(e.output!);
    await f.until(() => w.seen.length > 5);
    const [wall, drawn] = [w.seen[5].wall, e.drawn];
    e.setSettings(f.merge({ look: { id: "cool", amount: 100 } }));
    await f.wait(300);
    return { wall, drawn };
  });
  expect(r.wall).toBeGreaterThan(0.3);
  // Handed on, not drawn again: it costs nothing.
  expect(r.drawn).toBe(0);
  expect(bench.asked.filter((a) => /models|mediapipe|worker/.test(a))).toEqual([]);
});

test("a private preview is drawn from the draft, and is never what is sent", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { __fx: f } = window as unknown as W;
    const cam = f.camera();
    const e = new f.EffectsEngine(f.pictures as never);
    e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" } }));
    e.start(cam.track, { output: true });
    const w = f.watch(e.output!);
    const mine = document.createElement("canvas");
    e.setPreview(f.merge({ background: { type: "colour", colour: "#7f1d1d" }, look: { id: "mono", amount: 100 } }), mine);
    await f.until(() => e.status.person === "ready");
    await f.settle(w);
    const sent = { corner: f.average(w.last, 0.05, 0.1), face: f.average(w.last, 0.5, 0.42) };
    const seen = { corner: f.average(mine, 0.05, 0.1), face: f.average(mine, 0.5, 0.42) };
    // A preview without a background shows the room to this person, not to the others.
    e.setPreview(f.EFFECTS_OFF, mine);
    const from = w.seen.length;
    await f.settle(w);
    return { sent, seen, bare: f.average(mine, 0.03, 0.04), out: Math.max(...w.seen.slice(from).map((x) => x.wall)) };
  });
  expect(r.sent.corner[2]).toBeGreaterThan(120);
  expect(r.sent.face[0]).toBeGreaterThan(r.sent.face[2] + 40);
  expect(r.seen.corner[0]).toBeGreaterThan(110);
  expect(Math.abs(r.seen.face[0] - r.seen.face[2])).toBeLessThan(6);
  expect(Math.max(...r.bare)).toBeGreaterThan(200);
  expect(r.out).toBeLessThan(EDGE);
});

for (const slowFace of [false, true])
  test(`the next picture is begun before the last is finished, and each goes out with its own outline${slowFace ? ": also when a face takes long" : ""}`, async ({ page }) => {
    const r = await page.evaluate(async (slowFace) => {
      const { __fx: f } = window as unknown as W;
      // Ten pictures a second. Finding takes 60 ms and the rest 55, and both more on a busy computer: too slow one after the other.
      const cam = f.camera({}, 640, 360, 100);
      let n = 0;
      const moving = setInterval(() => cam.set({ x: n++ % 2 ? 0.3 : 0.7 }), 100);
      const e = new f.EffectsEngine(f.pictures as never);
      const x = e as unknown as { finish: (...a: unknown[]) => Promise<unknown>; finders: unknown; warm: () => void };
      const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
      let asked = 0;
      let most = 0;
      let open = 0;
      x.warm = () => {};
      x.finders = {
        person: {
          state: "ready",
          close: () => {},
          // Everything that is not the wall, in the very picture it was given.
          find: async (b: ImageBitmap) => {
            asked++;
            const [width, height] = [b.width, b.height];
            Object.assign(c.canvas, { width, height });
            c.drawImage(b, 0, 0);
            b.close();
            const d = c.getImageData(0, 0, width, height).data;
            const wall = (i: number) => (d[i] > 150 && d[i + 2] > 150 && d[i + 1] < 110) || (d[i + 1] > 150 && d[i] < 110 && d[i + 2] < 110);
            const mask = Uint8Array.from({ length: width * height }, (_, i) => (wall(i * 4) ? 0 : 255));
            await f.wait(60);
            return { kind: "person", mask, width, height };
          },
        },
      };
      // The next picture's person is found while this one still waits for its face.
      let busy = false;
      if (slowFace)
        Object.assign(x.finders as object, {
          face: {
            state: "ready",
            close: () => {},
            get busy() {
              return busy;
            },
            find: async (b: ImageBitmap) => {
              b.close();
              busy = true;
              await f.wait(230);
              busy = false;
              return { kind: "face", points: new Float32Array(0), faces: 0 };
            },
          },
        });
      const finish = x.finish.bind(e);
      x.finish = async (...a) => {
        most = Math.max(most, ++open);
        const drawn = await finish(...a);
        await f.wait(55);
        open--;
        return drawn;
      };
      e.setMode("balanced");
      e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" }, ...(slowFace ? { lenses: { eyes: "sunglasses" } as never } : {}) }));
      e.start(cam.track, { output: true });
      const w = f.watch(e.output!);
      await f.until(() => w.seen.length > 40);
      clearInterval(moving);
      return { missed: e.missed, asked, most, walls: w.seen.map((s) => s.wall), person: f.average(w.last, 0.5, 0.95) };
    }, slowFace);
    if (!slowFace) expect(r.missed, JSON.stringify(r)).toBeLessThan(0.1);
    // They are drawn one after the other all the same.
    expect(r.most).toBe(1);
    // Half the picture away from where the one before or after was.
    expect(Math.max(...r.walls)).toBeLessThan(EDGE);
  });

test("somebody beside the person stays in the picture once their face is seen, and no shape without one does", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { __fx: f } = window as unknown as W;
    const [me, other] = [f.camera(), f.camera({ skin: "#8a5a3c" })];
    const both = document.createElement("canvas");
    Object.assign(both, { width: 640, height: 360 });
    const c = both.getContext("2d")!;
    let faceless = true;
    const timer = setInterval(() => {
      c.drawImage(me.canvas, 140, 0, 360, 360, 0, 0, 360, 360);
      c.drawImage(other.canvas, 180, 0, 280, 360, 360, 0, 280, 360);
      // A head of hair and no face: as sure a person to the finder as the other one.
      if (!faceless) return;
      c.fillStyle = "#1d1512";
      c.beginPath();
      c.ellipse(500, 158, 78, 100, 0, 0, Math.PI * 2);
      c.fill();
    }, 33);
    const e = new f.EffectsEngine(f.pictures as never);
    e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" } }));
    e.start(both.captureStream(30).getVideoTracks()[0], { output: true });
    const w = f.watch(e.output!);
    await f.until(() => e.status.person === "ready");
    await f.settle(w, 1500, 20);
    const look = () => ({ me: f.average(w.last, 180 / 640, 0.42), body: f.average(w.last, 500 / 640, 0.93), head: f.average(w.last, 500 / 640, 0.42) });
    const inside = e as unknown as { people: { asking: boolean }; finders: { face?: { state: string } } };
    await f.until(() => inside.people.asking);
    // Until a face has been looked for, the biggest shape is the one that
    // stays, and on a busy computer that can be the head of hair.
    await f.until(() => inside.finders.face?.state === "ready");
    await f.settle(w, 1200, 15);
    const turned = look();
    faceless = false;
    await f.settle(w, 3000, 30);
    const somebody = look();
    clearInterval(timer);
    return { turned, somebody, face: e.status.face };
  });
  const wall = [14, 116, 144];
  const isWall = (c: number[]) => Math.max(...c.map((v, i) => Math.abs(v - wall[i]))) < 12;
  const why = JSON.stringify({ turned: r.turned, somebody: r.somebody });
  expect(isWall(r.turned.me), why).toBe(false);
  expect(isWall(r.turned.body), why).toBe(true);
  expect(isWall(r.turned.head), why).toBe(true);
  expect(isWall(r.somebody.me), why).toBe(false);
  expect(isWall(r.somebody.body), why).toBe(false);
  expect(isWall(r.somebody.head), why).toBe(false);
  // Looking for faces to tell them apart is not an effect of the person's own.
  expect(r.face).toBe("off");
});

test("a computer busy loading a finder is not a slow computer", async ({ page }) => {
  const r = await page.evaluate(async () => {
    const { __fx: f } = window as unknown as W;
    const cam = f.camera({}, 320, 180, 33);
    const e = new f.EffectsEngine(f.pictures as never);
    let turn: Promise<unknown> = Promise.resolve();
    const face = { state: "loading", busy: true, close: () => {} };
    Object.assign(e, { warm: () => {}, finders: { person: { state: "ready", close: () => {} }, face }, findPerson: () => (turn = turn.then(() => f.wait(60))) });
    e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" } }));
    e.start(cam.track, { output: true });
    await f.until(() => e.drawn > 70);
    const loading = { level: e.status.level, missed: e.missed };
    face.state = "ready";
    await f.until(() => e.status.level === "saver");
    return loading;
  });
  expect(r.missed).toBeGreaterThan(0.1);
  expect(r.level).toBe("balanced");
});

/** A finder that needs 45 ms, whatever the computer: only the camera differs. */
for (const way of ["straight from the camera", "in the way other browsers do it"]) {
  test(`automatic quality goes down for pictures missed, not for a slow camera: ${way}`, async ({ page }) => {
    const levels = await page.evaluate(async (direct) => {
      const { __fx: f } = window as unknown as W;
      if (!direct) delete (window as unknown as Record<string, unknown>).MediaStreamTrackProcessor;
      const out: { level: string; missed: number; ms: number }[] = [];
      for (const every of [150, 33]) {
        const cam = f.camera({}, 320, 180, every);
        const e = new f.EffectsEngine(f.pictures as never);
        // One at a time, as the finder is.
        let turn: Promise<unknown> = Promise.resolve();
        Object.assign(e, { warm: () => {}, finders: { person: { state: "ready", close: () => {} } }, findPerson: () => (turn = turn.then(() => f.wait(45))) });
        e.setSettings(f.merge({ background: { type: "colour", colour: "#0e7490" } }));
        e.start(cam.track, { output: true });
        await f.until(() => e.drawn > 90 || e.status.level === "saver");
        out.push({ level: e.status.level, missed: e.missed, ms: e.ms });
        e.stop();
        cam.stop();
      }
      return out;
    }, way === "straight from the camera");
    expect(levels[0].ms, JSON.stringify(levels)).toBeGreaterThan(40);
    expect(levels.map((l) => l.level), JSON.stringify(levels)).toEqual(["balanced", "saver"]);
  });
}
