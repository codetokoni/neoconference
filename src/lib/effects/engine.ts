// src/lib/effects/engine.ts
//
// Takes a camera and gives back the picture with the chosen effects on it.
//
//   camera → (find the person, find the face) → draw everything at once → out
//
// One engine does every effect, so changing one never switches another off,
// and a change is drawn on the next picture without touching the camera.
//
// While a background is on, the camera's own picture is never sent: not while
// the model loads, not after a camera change or reconnect, not when finding
// the person fails. Until there is an outline for the very picture being
// drawn, only the background goes out (with a blur: everything blurred).
//
// Only the newest picture is taken, so a slow computer shows fewer pictures,
// never late ones. Where the browser hands pictures over one by one, the next
// is looked at while the last is still being finished: they go out in order,
// each with its own outline.

import { FaceTracker } from './faceGeometry';
import { LANDMARKS, MAX_FACES, personSize, type FinderKind } from './finder';
import { FinderClient } from './finderClient';
import { faceAt, People, steady, type FaceAt } from './outline';
import { effectsSupported, makeCanvas, pictureKey, Renderer, type Picture } from './renderer';
import { AutoQuality, backgroundActive, effectNeeds, EFFECTS_OFF, lateness, QUALITY, type Background, type EffectNeeds, type EffectsSettings, type PerformanceMode, type QualityLevel } from './settings';

export type PartState = 'off' | 'loading' | 'ready' | 'failed';
export interface EngineStatus {
  /** False: this browser cannot draw effects at all (no WebGL 2). */
  supported: boolean;
  person: PartState;
  face: PartState;
  picture: PartState;
  level: QualityLevel['name'];
}

export type LoadPicture = (b: Background) => Promise<{ picture: Picture; width: number; height: number } | null>;

/* Chrome and Edge hand camera pictures over directly; TypeScript does not know these yet. */
interface TrackReader {
  readable: ReadableStream<VideoFrame>;
}
type ReaderClass = new (o: { track: MediaStreamTrack; maxBufferSize?: number }) => TrackReader;
type WriterClass = new (o: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> };
const direct = (): { Reader: ReaderClass; Writer: WriterClass } | null => {
  const w = globalThis as unknown as { MediaStreamTrackProcessor?: ReaderClass; MediaStreamTrackGenerator?: WriterClass };
  return w.MediaStreamTrackProcessor && w.MediaStreamTrackGenerator && typeof VideoFrame !== 'undefined' ? { Reader: w.MediaStreamTrackProcessor, Writer: w.MediaStreamTrackGenerator } : null;
};

/** Power saving: fewer pictures. An outline is never stretched over a later picture. */
const SAVER_EVERY_MS = 55;
/** A picture handed over within this time had been waiting. */
const WAITING_MS = 3;
/** An answer missed now and then: the last outline is still good for this long. */
const OUTLINE_KEEPS_MS = 90;
/** How often to look for a face when only telling a person from a thing needs one. */
const WHO_EVERY_MS = 500;
/** A face seen this lately says who is there now. */
const FACES_KEEP_MS = 700;
/** A finder nobody needs any more is let go after this. */
const IDLE_MS = 30_000;

/** One run on one camera. Stopping or starting again makes the old one do nothing more. */
interface Run {
  over: boolean;
  end: (() => void)[];
}

interface Outline {
  mask: Uint8Array;
  width: number;
  height: number;
  at: number;
}
/** One picture being worked on. */
interface Job {
  picture: VideoFrame | HTMLVideoElement;
  width: number;
  height: number;
  began: number;
  level: QualityLevel;
  outline: Outline | null;
  /** Everything to be found in it has been. */
  found: Promise<unknown>;
}

/** Steady beats even while the tab is in the background, where timers and frames are held back. */
function metronome(ms: number, beat: () => void): () => void {
  try {
    const url = URL.createObjectURL(new Blob([`setInterval(()=>postMessage(0),${ms})`], { type: 'text/javascript' }));
    const w = new Worker(url);
    URL.revokeObjectURL(url);
    w.onmessage = beat;
    return () => w.terminate();
  } catch {
    const t = setInterval(beat, ms);
    return () => clearInterval(t);
  }
}

export class EffectsEngine {
  /** What others receive. Only while started with `output`. */
  output: MediaStreamTrack | undefined;
  status: EngineStatus = { supported: true, person: 'off', face: 'off', picture: 'off', level: 'balanced' };
  /** Smoothed time for one picture (ms), and pictures a second. */
  ms = 0;
  fps = 0;
  /** The share of the camera's pictures that came while the one before was still being worked on. */
  missed = 0;
  /** Pictures drawn since the start; tests and the panel read it. */
  drawn = 0;

  private settings: EffectsSettings = EFFECTS_OFF;
  private mode: PerformanceMode = 'auto';
  private auto = new AutoQuality('balanced');
  private preview: { settings: EffectsSettings; canvas: HTMLCanvasElement } | null = null;
  private run: Run | null = null;
  private renderer: Renderer | null = null;
  private rendererTries = 0;
  private finders: Partial<Record<FinderKind, FinderClient>> = {};
  private neededAt: Record<FinderKind, number> = { person: 0, face: 0 };
  private tracker = new FaceTracker();
  private lookedForFaceAt = -Infinity;
  /** The last outline found, and the last one drawn with: with two pictures at once they differ. */
  private lastFound: Outline | null = null;
  private lastShown: Outline | null = null;
  private personTurn: Promise<unknown> = Promise.resolve();
  private people = new People();
  private faces: FaceAt[] = [];
  private facesAt = -Infinity;
  private pictureLoads = new Map<string, PartState>();
  private lastDrawAt = 0;
  /** How many had been drawn when a finder was last seen loading. */
  private loadingAt = 0;
  private lastBeganAt = 0;
  private card: HTMLCanvasElement | null = null;

  constructor(
    private readonly loadPicture: LoadPicture,
    private readonly onStatus: (s: EngineStatus) => void = () => {},
  ) {}

  /* ---- choices ---- */

  setSettings(s: EffectsSettings): void {
    this.settings = s;
    this.warm();
  }

  setMode(m: PerformanceMode): void {
    this.mode = m;
    if (m === 'auto') this.auto = new AutoQuality('balanced');
    this.say({ level: this.level().name });
  }

  /** Draws `settings` on `canvas` too, for this person's eyes only. Null puts it away. */
  setPreview(settings: EffectsSettings | null, canvas?: HTMLCanvasElement | null): void {
    this.preview = settings && canvas ? { settings, canvas } : null;
    if (!this.preview) this.forgetPictures();
    this.warm();
  }

  /** After a failure: everything that failed is started afresh. */
  retry(): void {
    for (const k of ['person', 'face'] as const) {
      if (this.finders[k]?.state !== 'failed') continue;
      this.finders[k]!.close();
      delete this.finders[k];
    }
    this.pictureLoads.forEach((s, k) => s === 'failed' && this.pictureLoads.delete(k));
    if (this.renderer?.lost) this.dropRenderer();
    this.rendererTries = 0;
    this.say({ supported: true });
    this.warm();
  }

  private level(): QualityLevel {
    return QUALITY[this.mode === 'auto' ? this.auto.level : this.mode];
  }

  /** Everything either picture needs. */
  private needs(): EffectNeeds {
    const a = this.output ? effectNeeds(this.settings) : { any: false, face: false, person: false };
    const b = this.preview ? effectNeeds(this.preview.settings) : { any: false, face: false, person: false };
    return { any: a.any || b.any || !!this.preview, face: a.face || b.face, person: a.person || b.person };
  }

  private say(change: Partial<EngineStatus>): void {
    const next = { ...this.status, ...change };
    if (JSON.stringify(next) === JSON.stringify(this.status)) return;
    this.status = next;
    this.onStatus(next);
  }

  /** Starts what the choices need as soon as they are made, not at the next picture. */
  private warm(): void {
    if (!this.run) return;
    const needs = this.needs();
    const now = performance.now();
    for (const k of ['person', 'face'] as const) {
      if (needs[k] || (k === 'face' && needs.person && this.people.asking)) {
        this.neededAt[k] = now;
        this.finders[k] ??= new FinderClient(k, () => this.tell());
      } else if (this.finders[k] && now - this.neededAt[k] > IDLE_MS) {
        this.finders[k]!.close();
        delete this.finders[k];
      }
    }
    this.picture(this.settings.background);
    if (this.preview) this.picture(this.preview.settings.background);
    this.tell(needs);
  }

  private tell(needs = this.needs()): void {
    const state = (k: FinderKind): PartState => (needs[k] ? (this.finders[k]?.state ?? 'loading') : 'off');
    const bg = this.preview?.settings.background ?? this.settings.background;
    const picture = bg.type === 'preset' || bg.type === 'custom' ? (this.pictureLoads.get(pictureKey(bg)) ?? 'loading') : 'off';
    this.say({ person: state('person'), face: state('face'), picture, level: this.level().name });
  }

  private picture(bg: Background): void {
    if (bg.type !== 'preset' && bg.type !== 'custom') return;
    const key = pictureKey(bg);
    const state = this.pictureLoads.get(key);
    if (state === 'loading' || state === 'failed' || (state === 'ready' && this.renderer?.hasPicture(key))) return;
    if (!this.renderer || this.renderer.lost) return;
    this.pictureLoads.set(key, 'loading');
    const renderer = this.renderer;
    this.loadPicture(bg)
      .then((p) => {
        if (!p) throw new Error('no picture');
        if (this.renderer !== renderer || renderer.lost) return void this.pictureLoads.delete(key);
        renderer.setPicture(key, p.picture, p.width, p.height);
        this.pictureLoads.set(key, 'ready');
      })
      .catch((e) => {
        console.warn('[effects] background picture:', e);
        this.pictureLoads.set(key, 'failed');
      })
      .finally(() => this.tell());
  }

  /** Trying ten backgrounds must not leave ten in the graphics memory. */
  private forgetPictures(): void {
    const bg = this.settings.background;
    const key = bg.type === 'preset' || bg.type === 'custom' ? pictureKey(bg) : '';
    this.renderer?.keepPictures(new Set([key]));
    Array.from(this.pictureLoads.keys()).forEach((k) => k !== key && this.pictureLoads.get(k) === 'ready' && this.pictureLoads.delete(k));
  }

  /* ---- running ---- */

  /**
   * Starts on a camera (again, after a change). Never throws and never waits
   * for a model: with `output`, others get the protected picture from the
   * first one on.
   */
  start(track: MediaStreamTrack, o: { output: boolean }): void {
    this.halt();
    const run: Run = { over: false, end: [] };
    this.run = run;
    this.forgetPeople();
    this.lookedForFaceAt = -Infinity;
    this.ensureRenderer();
    const d = direct();
    if (d) this.runDirect(run, track, o.output, d);
    else this.runCanvas(run, track, o.output);
    this.warm();
  }

  private forgetPeople(): void {
    this.lastFound = this.lastShown = null;
    this.people.reset();
    this.faces = [];
    this.facesAt = -Infinity;
    this.tracker.reset();
  }

  private halt(): void {
    const run = this.run;
    this.run = null;
    if (run) {
      run.over = true;
      run.end.forEach((f) => {
        try {
          f();
        } catch {
          /* already gone */
        }
      });
    }
    this.output?.stop();
    this.output = undefined;
  }

  stop(): void {
    this.halt();
    for (const k of ['person', 'face'] as const) {
      this.finders[k]?.close();
      delete this.finders[k];
    }
    this.dropRenderer();
    this.rendererTries = 0;
    this.forgetPeople();
    this.fps = this.ms = this.missed = this.drawn = this.loadingAt = 0;
    this.say({ person: 'off', face: 'off', picture: 'off' });
  }

  private runDirect(run: Run, track: MediaStreamTrack, output: boolean, d: { Reader: ReaderClass; Writer: WriterClass }): void {
    let writer: WritableStreamDefaultWriter<VideoFrame> | null = null;
    if (output) {
      const out = new d.Writer({ kind: 'video' });
      this.output = out;
      writer = out.writable.getWriter();
      run.end.push(() => void writer!.close().catch(() => {}));
    }
    if (track.readyState === 'ended') return;
    const reader = new d.Reader({ track, maxBufferSize: 1 }).readable.getReader();
    run.end.push(() => void reader.cancel().catch(() => {}));
    const send = async (frame: VideoFrame, job: Job | 'as it is' | null, before: Promise<void>): Promise<void> => {
      await before;
      try {
        const drawn = await this.finish(run, job);
        if (run.over) return;
        if (drawn && writer) {
          const o = { timestamp: frame.timestamp ?? undefined, duration: frame.duration ?? undefined, alpha: 'discard' as const };
          await writer.write(drawn === 'as it is' ? frame.clone() : new VideoFrame(drawn as CanvasImageSource, o as VideoFrameInit));
        }
        if (drawn) this.showPreview();
      } catch (e) {
        if (run.over) return;
        console.warn('[effects] one picture failed:', e);
        await new Promise((r) => setTimeout(r, 50));
      } finally {
        frame.close();
      }
    };
    void (async () => {
      let last: Promise<void> = Promise.resolve();
      for (;;) {
        const asked = performance.now();
        const { value: frame, done } = await reader.read();
        if (done || !frame) return;
        // No wait: it was here already.
        this.came(performance.now() - asked < WAITING_MS);
        if (run.over) return frame.close();
        const before = last;
        last = send(frame, this.begin(frame, frame.displayWidth, frame.displayHeight), before);
        // Two at once, and in power saving one.
        await (this.level().name === 'saver' ? last : before);
      }
    })().catch((e) => !run.over && console.warn('[effects] reading the camera ended:', e));
  }

  /** Safari and Firefox: the camera in a hidden video, the result on a canvas that is sent. */
  private runCanvas(run: Run, track: MediaStreamTrack, output: boolean): void {
    let ctx: CanvasRenderingContext2D | null = null;
    if (output) {
      const canvas = document.createElement('canvas');
      const { width, height } = track.getSettings();
      canvas.width = width || 640;
      canvas.height = height || 360;
      ctx = canvas.getContext('2d', { alpha: false });
      // Something to send at once: a plain dark picture, never the camera's.
      ctx?.fillRect(0, 0, canvas.width, canvas.height);
      this.output = canvas.captureStream(30).getVideoTracks()[0];
    }
    if (track.readyState === 'ended') return;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    const play = () => void video.play().catch(() => {});
    play();
    let busy = false;
    let last = -1;
    let late = false;
    // Which picture it is. Firefox's clock runs on between two, so they are
    // counted; but not while the tab is hidden, when nobody is told of them.
    let count = 0;
    let countedAt = -Infinity;
    const counted = () => {
      if (run.over) return;
      count++;
      countedAt = performance.now();
      video.requestVideoFrameCallback(counted);
    };
    video.requestVideoFrameCallback?.(counted);
    const nth = () => (performance.now() - countedAt < 1000 ? count : video.currentTime);
    run.end.push(
      metronome(33, () => {
        if (run.over) return;
        if (busy) return void (late ||= nth() !== last);
        if (video.paused) play();
        if (video.readyState < 2 || !video.videoWidth || nth() === last) return;
        last = nth();
        this.came(late);
        late = false;
        busy = true;
        this.finish(run, this.begin(video, video.videoWidth, video.videoHeight))
          .then((drawn) => {
            if (!drawn || run.over) return;
            if (ctx) {
              const from = drawn === 'as it is' ? video : (drawn as HTMLCanvasElement);
              const [w, h] = drawn === 'as it is' ? [video.videoWidth, video.videoHeight] : [from.width, from.height];
              if (ctx.canvas.width !== w || ctx.canvas.height !== h) Object.assign(ctx.canvas, { width: w, height: h });
              ctx.drawImage(from, 0, 0, w, h);
            }
            this.showPreview();
          })
          .catch((e) => console.warn('[effects] one picture failed:', e))
          .finally(() => (busy = false));
      }),
      () => {
        video.pause();
        video.srcObject = null;
      },
    );
  }

  /** For each picture from the camera, whether it had to wait for the one before. */
  private came(late: boolean): void {
    this.missed += ((late ? 1 : 0) - this.missed) * 0.08;
  }

  /* ---- one picture ---- */

  private ensureRenderer(): Renderer | null {
    if (this.renderer && !this.renderer.lost) return this.renderer;
    if (this.renderer) this.dropRenderer();
    if (this.rendererTries >= 5 || !effectsSupported()) {
      this.say({ supported: false });
      return null;
    }
    this.rendererTries++;
    try {
      this.renderer = new Renderer();
    } catch (e) {
      console.warn('[effects] cannot draw here:', e);
      return this.ensureRenderer();
    }
    this.warm();
    return this.renderer;
  }

  private dropRenderer(): void {
    this.renderer?.destroy();
    this.renderer = null;
    this.pictureLoads.clear();
  }

  /** Where nothing can be drawn, a protected background is a plain dark card. */
  private plainCard(w: number, h: number): HTMLCanvasElement {
    const c = (this.card ??= document.createElement('canvas'));
    if (c.width !== w || c.height !== h) Object.assign(c, { width: w, height: h });
    const x = c.getContext('2d')!;
    x.fillStyle = '#0e131f';
    x.fillRect(0, 0, w, h);
    return c;
  }

  /** Starts looking for what is in a picture. Null to skip this one. */
  private begin(picture: VideoFrame | HTMLVideoElement, width: number, height: number): Job | 'as it is' | null {
    const began = performance.now();
    this.warm();
    const needs = this.needs();
    if (!needs.any) return 'as it is';
    const level = this.level();
    if (level.name === 'saver' && began - this.lastBeganAt < SAVER_EVERY_MS) return null;
    this.lastBeganAt = began;

    const job: Job = { picture, width, height, began, level, outline: null, found: Promise.resolve() };
    const finding: Promise<unknown>[] = [];
    if (needs.person && this.finders.person?.state === 'ready') finding.push(this.findPerson(job));
    const face = this.finders.face;
    const who = needs.person && this.people.asking;
    const every = needs.face ? level.faceEveryMs : WHO_EVERY_MS;
    // Still at the last picture's face: that one, moved along, does for this one.
    if ((needs.face || who) && face?.state === 'ready' && !face.busy && began - this.lookedForFaceAt >= every) {
      this.lookedForFaceAt = began;
      const looking = this.findFaces(job);
      if (needs.face) finding.push(looking);
      else looking.catch(() => {});
    }
    job.found = Promise.all(finding);
    // It is waited for in finish(), which may not have come to it yet.
    job.found.catch(() => {});
    return job;
  }

  /** The canvas to send, the camera's own picture when nothing is on, or null to skip this one. */
  private async finish(run: Run, job: Job | 'as it is' | null): Promise<Picture | 'as it is' | null> {
    if (!job || run.over) return null;
    // Nothing was on when it came; if something is now, the next one has it, but for what must be hidden.
    if (job === 'as it is') return backgroundActive(this.settings.background) ? null : job;
    await job.found;
    if (run.over) return null;
    const { picture, width, height, began, level } = job;

    const renderer = this.ensureRenderer();
    const protect = backgroundActive(this.settings.background);
    if (!renderer) return protect ? this.plainCard(width, height) : 'as it is';
    // By the shorter side: a phone held upright is not made smaller for being tall.
    const k = Math.min(1, level.maxHeight / Math.min(width, height));
    renderer.load(picture, Math.round((width * k) / 2) * 2, Math.round((height * k) / 2) * 2);
    const now = performance.now();
    const dt = Math.min(200, now - this.lastDrawAt);
    // Nothing older than this very picture, but for a rare missed answer.
    const outline = job.outline ?? (this.lastShown && began - this.lastShown.at <= OUTLINE_KEEPS_MS ? this.lastShown : null);
    const outlined = !!outline;
    if (job.outline) this.lastShown = job.outline;
    renderer.setPerson(outline?.mask ?? null, outline?.width ?? 0, outline?.height ?? 0);
    // A face has gone when it was looked for and not seen; time spent looking is not that.
    const looked = began - this.facesAt < FACES_KEEP_MS ? Math.min(began, this.facesAt) : began;
    renderer.setFaces(this.tracker.at(looked, dt, level.faceEveryMs));
    this.coverNow = !outlined;
    this.levelNow = level;
    if (this.output) renderer.draw(this.settings, { cover: protect && !outlined, now, fullSkin: level.fullSkin });
    if (renderer.lost) return null;

    this.drawn++;
    const took = performance.now() - began;
    this.ms = this.drawn > 10 ? this.ms * 0.92 + took * 0.08 : took;
    const gap = now - this.lastDrawAt;
    if (this.lastDrawAt && gap < 2000) this.fps = this.fps ? this.fps * 0.92 + (1000 / gap) * 0.08 : 1000 / gap;
    this.lastDrawAt = now;
    // Not the first few, nor while a finder loads: that says nothing about the rest.
    if (this.finders.person?.state === 'loading' || this.finders.face?.state === 'loading') this.loadingAt = this.drawn;
    if (this.mode === 'auto' && this.drawn - this.loadingAt > 20 && this.auto.sample(lateness(this.ms, this.missed, this.auto.level), now)) this.say({ level: this.auto.level });
    return renderer.canvas as Picture;
  }
  private coverNow = false;
  private levelNow: QualityLevel = QUALITY.balanced;

  /** After what is sent has been taken from the canvas, the same picture with the draft. */
  private showPreview(): void {
    const p = this.preview;
    const r = this.renderer;
    if (!p || !r || r.lost) return;
    r.draw(p.settings, { cover: backgroundActive(p.settings.background) && this.coverNow, now: performance.now(), fullSkin: this.levelNow.fullSkin });
    const from = r.canvas;
    if (p.canvas.width !== from.width || p.canvas.height !== from.height) Object.assign(p.canvas, { width: from.width, height: from.height });
    p.canvas.getContext('2d')?.drawImage(from as CanvasImageSource, 0, 0);
  }

  private async findPerson(job: Job): Promise<void> {
    const at = job.began;
    const size = personSize(job.width, job.height);
    const copying = createImageBitmap(job.picture, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'medium' });
    // The finder takes one at a time, and the outlines are steadied in order.
    const before = this.personTurn;
    const mine = (async () => {
      const small = await copying;
      await before;
      const r = await this.finders.person?.find(small, at);
      if (r?.kind !== 'person') return;
      const next: Outline = { mask: r.mask, width: r.width, height: r.height, at };
      // Without a face finder nobody can be told from a thing, and all stay.
      const faces = this.finders.face?.state === 'failed' ? null : at - this.facesAt < FACES_KEEP_MS ? this.faces : [];
      this.people.keep(next.mask, next.width, next.height, faces, at);
      const last = this.lastFound;
      if (last && at - last.at < 200) steady(next.mask, last.mask);
      this.lastFound = job.outline = next;
    })();
    this.personTurn = mine.catch(() => {});
    return mine;
  }

  private async findFaces({ picture, width, height, began: now }: Job): Promise<void> {
    const k = Math.min(1, 480 / Math.max(width, height));
    const small = await createImageBitmap(picture, { resizeWidth: Math.round(width * k), resizeHeight: Math.round(height * k), resizeQuality: 'medium' });
    const r = await this.finders.face?.find(small, now);
    if (r?.kind !== 'face') return;
    const one = LANDMARKS * 3;
    const faces = Array.from({ length: r.faces }, (_, f) => r.points.subarray(f * one, (f + 1) * one));
    // Forehead to chin, in the picture's own points.
    const tall = (p: Float32Array) => Math.hypot((p[152 * 3] - p[10 * 3]) * width, (p[152 * 3 + 1] - p[10 * 3 + 1]) * height);
    // By the nose.
    this.faces = faces.map((p) => faceAt(p[3], p[4], tall(p), width, height));
    this.facesAt = now;
    // The nearest ones are drawn on.
    const near = faces.length > MAX_FACES ? faces.sort((a, b) => tall(b) - tall(a)).slice(0, MAX_FACES) : faces;
    const points = new Float32Array(near.length * one);
    near.forEach((p, f) => points.set(p, f * one));
    this.tracker.update(points, near.length, now);
  }
}

export { makeCanvas };
