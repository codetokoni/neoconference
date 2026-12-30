/** Runs in the browser for effects-engine.spec.ts (built by effectsHarness.ts). */
import { DRAWN, drawPerson, type Drawn } from "./drawnPerson";
import { EffectsEngine } from "../../src/lib/effects/engine";
import { presetPicture } from "../../src/lib/effects/backgroundArt";
import { cleanEffects, EFFECTS_OFF, type EffectsSettings } from "../../src/lib/effects/settings";

type RGB = [number, number, number];

/** A camera whose picture the test decides. */
function camera(first: Partial<Drawn> = {}, w = 640, h = 360, every = 33) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const c = canvas.getContext("2d")!;
  let now: Drawn = { ...DRAWN, ...first };
  let n = 0;
  const paint = () => {
    // A hair's breadth of movement, as a real camera always has.
    drawPerson(c, { ...now, x: now.x + (n++ % 2) * 0.0004 });
  };
  paint();
  const track = canvas.captureStream(30).getVideoTracks()[0];
  const timer = setInterval(paint, every);
  return {
    canvas,
    track,
    set: (o: Partial<Drawn>) => void (now = { ...now, ...o }),
    stop: () => {
      clearInterval(timer);
      track.stop();
    },
  };
}

/** Everything a track sends: each picture kept small, and the last one whole. */
function watch(track: MediaStreamTrack) {
  const last = document.createElement("canvas");
  const small = document.createElement("canvas");
  small.width = 64;
  small.height = 36;
  const s = small.getContext("2d", { willReadFrequently: true })!;
  const seen: { at: number; wall: number }[] = [];
  const P = (window as unknown as { MediaStreamTrackProcessor: new (o: { track: MediaStreamTrack }) => { readable: ReadableStream<VideoFrame> } }).MediaStreamTrackProcessor;
  const reader = new P({ track }).readable.getReader();
  void (async () => {
    for (;;) {
      const { value: f, done } = await reader.read();
      if (done || !f) return;
      if (last.width !== f.displayWidth) Object.assign(last, { width: f.displayWidth, height: f.displayHeight });
      last.getContext("2d")!.drawImage(f, 0, 0);
      s.drawImage(f, 0, 0, 64, 36);
      f.close();
      const d = s.getImageData(0, 0, 64, 36).data;
      // The wall's two colours are nobody's: any of either is the room showing.
      let wall = 0;
      for (let i = 0; i < d.length; i += 4) {
        const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
        if ((r > 200 && b > 200 && g < 70) || (g > 200 && r < 70 && b < 70)) wall++;
      }
      seen.push({ at: performance.now(), wall: wall / (64 * 36) });
    }
  })();
  return { last, seen, stop: () => reader.cancel() };
}

function average(c: HTMLCanvasElement, x: number, y: number, r = 0.01): RGB {
  const [w, h] = [c.width, c.height];
  const k = Math.max(1, Math.round(r * h));
  const d = c.getContext("2d")!.getImageData(Math.round(x * w - k), Math.round(y * h - k), 2 * k, 2 * k).data;
  const t: RGB = [0, 0, 0];
  for (let i = 0; i < d.length; i += 4) for (let j = 0; j < 3; j++) t[j] += d[i + j];
  return t.map((v) => v / (d.length / 4)) as RGB;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 30_000) => {
  const end = performance.now() + ms;
  while (!f()) {
    if (performance.now() > end) throw new Error(`waited too long for ${f}`);
    await wait(20);
  }
};
/** Until `n` more pictures have been sent, and `ms` have passed: a slow computer sends few. */
const settle = async (w: { seen: unknown[] }, ms = 500, n = 6) => {
  const from = w.seen.length;
  await Promise.all([wait(ms), until(() => w.seen.length >= from + n)]);
};
const merge = (o: Partial<EffectsSettings>): EffectsSettings => cleanEffects({ ...EFFECTS_OFF, ...o });
const pictures = async (b: { type: string; key?: string }) => {
  const c = await presetPicture(b.key!);
  return { picture: c, width: c.width, height: c.height };
};

const fx = { presetPicture, camera, watch, average, settle, wait, until, merge, pictures, EffectsEngine, EFFECTS_OFF };
export type Fx = typeof fx;
(window as unknown as { __fx: Fx }).__fx = fx;
