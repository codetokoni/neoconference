'use client';

// Video Effects on the join screen, over the camera preview: the preview
// shows the look that will be used, saved looks are one click, and the whole
// panel opens from here. Nothing is sent: there is no meeting yet.

import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { videoEffects } from '@/lib/effects/controller';
import { loadLooks, type MyLook } from '@/lib/effects/effectsStore';
import { effectNeeds, EFFECTS_OFF, sameEffects } from '@/lib/effects/settings';
import { useEffectsPreview, useVideoEffects } from './useEffectsPreview';
import VideoEffectsPanel from './VideoEffectsPanel';

export default function JoinEffects({ slug, camera, deviceId, videoClass }: { slug: string; camera: MediaStreamTrack | null; deviceId?: string; videoClass: string }) {
  const { applied } = useVideoEffects();
  const [open, setOpen] = useState(false);
  const [looks, setLooks] = useState<MyLook[]>([]);
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => videoEffects.open(slug), [slug]);
  useEffect(() => {
    if (!open) setLooks(loadLooks());
  }, [open]);
  const on = effectNeeds(applied).any;
  // One preview at a time: the panel has its own.
  useEffectsPreview(canvas, on && !open ? camera : null, applied);
  return (
    <>
      {camera && on ? <canvas ref={setCanvas} className={`absolute inset-0 ${videoClass}`} aria-hidden data-neo-join-preview="" /> : null}
      <div className="neo-fx-join">
        {looks.slice(0, 4).map((l) => {
          const using = sameEffects(l.settings, applied);
          return (
            <button key={l.id} type="button" aria-pressed={using} onClick={() => void videoEffects.apply(using ? EFFECTS_OFF : l.settings)}>
              {l.name}
            </button>
          );
        })}
        <button type="button" onClick={() => setOpen(true)}>
          <Sparkles aria-hidden width={15} height={15} />
          {on ? 'Video effects on' : 'Video effects'}
        </button>
      </div>
      <VideoEffectsPanel open={open} onClose={() => setOpen(false)} slug={slug} camera={camera} deviceId={deviceId} />
    </>
  );
}
