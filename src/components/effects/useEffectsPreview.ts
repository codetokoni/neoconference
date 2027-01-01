'use client';

// Draws a set of choices over the camera on a canvas only this person sees.
//
// While effects are already being sent, the same engine draws both pictures,
// so the camera is worked on once. Otherwise an engine of its own reads the
// camera without sending anything anywhere.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { videoEffects, type ControllerState } from '@/lib/effects/controller';
import { EffectsEngine, type EngineStatus } from '@/lib/effects/engine';
import type { EffectsSettings } from '@/lib/effects/settings';

export const useVideoEffects = (): ControllerState => useSyncExternalStore(videoEffects.subscribe, videoEffects.getState, videoEffects.getState);

/**
 * `camera`: the camera's own picture, before effects; null draws nothing.
 * Returns how the drawing is going, and a way to try again.
 */
export function useEffectsPreview(canvas: HTMLCanvasElement | null, camera: MediaStreamTrack | null, settings: EffectsSettings): { status: EngineStatus | null; retry: () => void } {
  const [own, setOwn] = useState<EngineStatus | null>(null);
  const engine = useRef<EffectsEngine | null>(null);
  const latest = useRef(settings);
  latest.current = settings;
  const { status, mode, applied } = useVideoEffects();
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (!canvas || !camera || camera.readyState === 'ended') return;
    const sending = videoEffects.rawCamera() === camera ? videoEffects.liveEngine() : null;
    setLive(!!sending);
    const e = sending ?? new EffectsEngine(videoEffects.loadPicture, setOwn);
    engine.current = e;
    e.setPreview(latest.current, canvas);
    if (!sending) {
      e.setMode(videoEffects.getState().mode);
      e.start(camera, { output: false });
    }
    return () => {
      engine.current = null;
      if (sending) sending.setPreview(null);
      else e.stop();
      setOwn(null);
    };
    // `applied`: applying can put an engine on the camera, or take it off.
  }, [canvas, camera, applied]);

  useEffect(() => {
    if (canvas) engine.current?.setPreview(settings, canvas);
  }, [settings, canvas]);
  useEffect(() => {
    if (!live) engine.current?.setMode(mode);
  }, [mode, live]);

  return { status: camera ? (live ? status : own) : null, retry: () => engine.current?.retry() };
}
