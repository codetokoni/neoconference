'use client';

// The small pictures in the Video Effects panel, drawn by the same code as
// the effects themselves, so what is on the button is what is worn.

import { memo, useEffect, useRef, useState } from 'react';
import { presetPicture } from '@/lib/effects/backgroundArt';
import { drawLens, LENS_ART } from '@/lib/effects/lensArt';
import { drawSceneArt } from '@/lib/effects/sceneArt';
import { LOOK_NUMBERS } from '@/lib/effects/shaders';

const small = new Map<string, Promise<HTMLCanvasElement>>();
const smallPreset = (key: string) => {
  let p = small.get(key);
  if (!p) {
    p = presetPicture(key, true);
    p.catch(() => small.delete(key));
    small.set(key, p);
  }
  return p;
};

export const PresetThumb = memo(function PresetThumb({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let on = true;
    smallPreset(id)
      .then((c) => on && ref.current?.getContext('2d')?.drawImage(c, 0, 0, 160, 90))
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [id]);
  return <canvas ref={ref} width={160} height={90} aria-hidden />;
});

export const LensThumb = memo(function LensThumb({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current?.getContext('2d');
    if (!c) return;
    c.clearRect(0, 0, 120, 120);
    if (LENS_ART[id]) return drawLens(id, c, 120);
    for (const [art, x, y, size] of [
      [0, 6, 14, 58],
      [1, 58, 4, 46],
      [2, 46, 58, 54],
    ]) {
      c.save();
      c.translate(x, y);
      drawSceneArt(id, art, c, size);
      c.restore();
    }
  }, [id]);
  return <canvas ref={ref} width={120} height={120} aria-hidden />;
});

/** A small scene with the look's own numbers on it (the sums in shaders.ts, colourLook). */
export const LookThumb = memo(function LookThumb({ id }: { id: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let on = true;
    smallPreset('seaside')
      .then((from) => {
        const c = ref.current?.getContext('2d');
        if (!on || !c) return;
        c.drawImage(from, 0, 0, 96, 54);
        const n = LOOK_NUMBERS[id] ?? LOOK_NUMBERS.original;
        const px = c.getImageData(0, 0, 96, 54);
        const d = px.data;
        for (let i = 0; i < d.length; i += 4) {
          const at = [0, 1, 2].map((k) => Math.pow(d[i + k] / 255, n.gamma) * n.gain[k] + n.lift[k] * (1 - d[i + k] / 255));
          const y = at[0] * 0.299 + at[1] * 0.587 + at[2] * 0.114;
          const [dx, dy] = [((i / 4) % 96) / 96 - 0.5, Math.floor(i / 4 / 96) / 54 - 0.5];
          const v = Math.max(0, Math.min(1, ((dx * dx + dy * dy) * 1.6 - 0.15) / 0.47));
          for (let k = 0; k < 3; k++) d[i + k] = 255 * ((y + (at[k] - y) * n.sat - 0.5) * n.contrast + 0.5) * (1 - n.vignette * v * v * (3 - 2 * v));
        }
        c.putImageData(px, 0, 0);
      })
      .catch(() => {});
    return () => {
      on = false;
    };
  }, [id]);
  return <canvas ref={ref} width={96} height={54} aria-hidden />;
});

export function BlobThumb({ blob }: { blob: Blob }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);
  // eslint-disable-next-line @next/next/no-img-element -- a picture held in this browser, not a file on the site
  return url ? <img src={url} alt="" /> : null;
}
