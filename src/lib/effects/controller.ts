// src/lib/effects/controller.ts
//
// The one owner of the camera's processor. Everything that changes how the
// camera looks goes through here: the join screen, the panel in the room, a
// camera turned on, switched or published again after a reconnect.
//
// The processor is given to LiveKit as part of how cameras are opened
// (videoCaptureDefaults), so it is on the camera BEFORE the camera is
// published: a protected background never follows a glimpse of the room.
// With every effect off there is no processor at all, and the camera is sent
// as it always was.

import { Track, type LocalVideoTrack, type Room, type TrackProcessor, type VideoProcessorOptions } from 'livekit-client';
import { presetPicture } from './backgroundArt';
import { getPicture, loadEffects, loadPerformance, noteRecent, saveEffects, savePerformance } from './effectsStore';
import { EffectsEngine, type EngineStatus, type LoadPicture } from './engine';
import { backgroundActive, effectNeeds, EFFECTS_OFF, type EffectsSettings, type PerformanceMode } from './settings';

export const PROCESSOR_NAME = 'neo-effects';

/** LiveKit's side of an engine. */
export class EffectsProcessor implements TrackProcessor<Track.Kind.Video, VideoProcessorOptions> {
  name = PROCESSOR_NAME;
  processedTrack?: MediaStreamTrack;
  constructor(readonly engine: EffectsEngine) {}
  async init(o: VideoProcessorOptions): Promise<void> {
    this.engine.start(o.track, { output: true });
    this.processedTrack = this.engine.output;
  }
  restart = (o: VideoProcessorOptions): Promise<void> => this.init(o);
  async destroy(): Promise<void> {
    this.engine.stop();
    this.processedTrack = undefined;
  }
}

export interface ControllerState {
  applied: EffectsSettings;
  mode: PerformanceMode;
  status: EngineStatus;
}

export class EffectsController {
  slug = '';
  state: ControllerState = { applied: EFFECTS_OFF, mode: 'auto', status: { supported: true, person: 'off', face: 'off', picture: 'off', level: 'balanced' } };
  private room: Room | null = null;
  private processor: EffectsProcessor | null = null;
  private listeners = new Set<() => void>();
  private queue: Promise<unknown> = Promise.resolve();

  subscribe = (f: () => void): (() => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  getState = (): ControllerState => this.state;
  private change(c: Partial<ControllerState>): void {
    this.state = { ...this.state, ...c };
    this.listeners.forEach((f) => f());
  }

  /** The background picture for this meeting. */
  loadPicture: LoadPicture = async (b) => {
    if (b.type === 'preset') {
      const c = await presetPicture(b.key);
      return { picture: c, width: c.width, height: c.height };
    }
    if (b.type !== 'custom') return null;
    const p = await getPicture(b.id, this.slug);
    if (!p) return null;
    const img = await createImageBitmap(p.blob);
    return { picture: img, width: img.width, height: img.height };
  };

  /** The meeting being joined: brings back what was chosen for it. */
  open(slug: string): void {
    if (this.slug === slug) return;
    this.slug = slug;
    this.change({ applied: loadEffects(slug), mode: loadPerformance() });
  }

  private newProcessor(): EffectsProcessor {
    const engine = new EffectsEngine(this.loadPicture, (status) => {
      if (this.processor?.engine === engine) this.change({ status });
    });
    engine.setSettings(this.state.applied);
    engine.setMode(this.state.mode);
    return new EffectsProcessor(engine);
  }

  attach(room: Room): () => void {
    this.room = room;
    this.setDefault();
    // A camera already up without it (the room was made before the choice).
    void this.sync();
    return () => {
      if (this.room === room) this.room = null;
    };
  }

  private camera(): LocalVideoTrack | null {
    return (this.room?.localParticipant?.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined) ?? null;
  }
  /** For the preview: the camera now sent, before any effect. */
  rawCamera(): MediaStreamTrack | null {
    const t = this.camera();
    if (!t || t.isMuted) return null;
    const raw = (t as unknown as { _mediaStreamTrack?: MediaStreamTrack })._mediaStreamTrack ?? t.mediaStream?.getVideoTracks()[0];
    return raw?.readyState === 'live' ? raw : null;
  }
  /** The engine others' picture comes from, while there is one. */
  liveEngine(): EffectsEngine | null {
    return this.processor && this.camera()?.getProcessor() === (this.processor as unknown) && !this.camera()?.isMuted ? this.processor.engine : null;
  }

  private setDefault(): void {
    const d = this.room?.options.videoCaptureDefaults;
    if (!d) return;
    if (effectNeeds(this.state.applied).any) {
      this.processor ??= this.newProcessor();
      d.processor = this.processor;
    } else d.processor = undefined;
  }

  /** Puts the processor on the camera, or takes it off. One at a time, newest choice wins. */
  private sync(): Promise<void> {
    const step = this.queue.then(async () => {
      const cam = this.camera();
      const want = effectNeeds(this.state.applied).any;
      if (!cam) return;
      const has = cam.getProcessor();
      if (want && has !== (this.processor as unknown)) {
        this.processor ??= this.newProcessor();
        await cam.setProcessor(this.processor as never);
      } else if (!want && has) {
        await cam.stopProcessor();
        // The next look starts with a fresh one: LiveKit ends the old for good.
        this.processor = null;
        this.setDefault();
        this.change({ status: { ...this.state.status, person: 'off', face: 'off', picture: 'off' } });
      }
    });
    this.queue = step.catch((e) => console.warn('[effects] camera:', e));
    return step;
  }

  /**
   * Uses these choices from now on: on the camera if it is on, and on every
   * camera opened later. Never turns a camera on. False: could not be kept
   * for next time (it is used all the same).
   */
  async apply(s: EffectsSettings): Promise<boolean> {
    const kept = saveEffects(s, this.slug);
    noteRecent(s);
    this.change({ applied: s });
    this.processor?.engine.setSettings(s);
    this.setDefault();
    await this.sync();
    return kept;
  }

  setMode(mode: PerformanceMode): void {
    savePerformance(mode);
    this.change({ mode });
    this.processor?.engine.setMode(mode);
  }

  retry(): void {
    this.processor?.engine.retry();
  }

  /** Sending without a background, only when the person says so. */
  withoutBackground(): Promise<boolean> {
    return this.apply({ ...this.state.applied, background: { type: 'none' } });
  }

  protecting(): boolean {
    return backgroundActive(this.state.applied.background);
  }
}

export const videoEffects = new EffectsController();
