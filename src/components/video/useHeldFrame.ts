"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/** How often a tile's picture is looked at. */
const SAMPLE_MS = 1000;
/** Bad looks in a row before the last good picture is put up instead. */
const BAD_SAMPLES = 2;

/**
 * Each participant's last good picture, by stream id, kept for the life of
 * the page. A tile is rebuilt when its person drops off the queue and comes
 * back, and the copy inside the old tile went with it (Careen, 19 Dec 2026).
 */
const saved = new Map<string, HTMLCanvasElement>();

function copyInto(to: HTMLCanvasElement, from: CanvasImageSource, w: number, h: number) {
  if (to.width !== w) to.width = w;
  if (to.height !== h) to.height = h;
  to.getContext("2d")?.drawImage(from, 0, 0, w, h);
}

/**
 * Whether a small thumbnail (RGBA bytes) shows a picture: not black and not
 * one flat colour. A phone that is locked or has the page in the background
 * sends black or a single grey; a real camera picture has some light and
 * some detail.
 */
export function isPicture(rgba: Uint8ClampedArray | Uint8Array): boolean {
  const n = Math.floor(rgba.length / 4);
  if (!n) return false;
  let sum = 0;
  let sq = 0;
  for (let i = 0; i < n * 4; i += 4) {
    const y = (rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000;
    sum += y;
    sq += y * y;
  }
  const mean = sum / n;
  const spread = Math.sqrt(Math.max(0, sq / n - mean * mean));
  return mean >= 12 && spread >= 4;
}

/**
 * Keeps a tile's last good picture up when the live one goes black.
 *
 * Phones stop sending their camera when locked or when the join page is in
 * the background, and come back when unlocked; between the two the screen
 * would show black. Once a second the video is checked; each good picture is
 * copied into `holdRef` (a canvas laid over the video), and after two bad
 * looks in a row, or as soon as the stream itself is gone, `true` comes back
 * so the tile shows that copy instead. The next good picture takes over again.
 * With `key` (the stream id) the picture outlives the tile: a person who
 * drops off the queue and comes back gets their last picture straight away.
 */
export function useHeldFrame(
  videoRef: RefObject<HTMLVideoElement | null>,
  holdRef: RefObject<HTMLCanvasElement | null>,
  live: boolean,
  key?: string,
): boolean {
  const [held, setHeld] = useState(false);
  const hasGood = useRef(false);
  const bad = useRef(0);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const probe = document.createElement("canvas");
    probe.width = 32;
    probe.height = 24;
    const g = probe.getContext("2d", { willReadFrequently: true });
    if (!g) return;

    // A picture saved by an earlier tile for this person.
    const earlier = key ? saved.get(key) : undefined;
    if (earlier && !hasGood.current && holdRef.current) {
      copyInto(holdRef.current, earlier, earlier.width, earlier.height);
      hasGood.current = true;
      if (!live) setHeld(true);
    }

    const tick = () => {
      const v = videoRef.current;
      const hold = holdRef.current;
      if (!v || !hold) return;
      let good = false;
      if (live && v.videoWidth > 0 && v.readyState >= 2) {
        try {
          g.drawImage(v, 0, 0, probe.width, probe.height);
          good = isPicture(g.getImageData(0, 0, probe.width, probe.height).data);
        } catch {
          return;
        }
      }
      if (good) {
        copyInto(hold, v, v.videoWidth, v.videoHeight);
        if (key) {
          let keep = saved.get(key);
          if (!keep) {
            keep = document.createElement("canvas");
            saved.set(key, keep);
          }
          copyInto(keep, hold, hold.width, hold.height);
        }
        hasGood.current = true;
        bad.current = 0;
        setHeld(false);
      } else {
        bad.current += 1;
        if (hasGood.current && (!live || bad.current >= BAD_SAMPLES)) setHeld(true);
      }
    };

    tick();
    const t = setInterval(tick, SAMPLE_MS);
    return () => clearInterval(t);
  }, [videoRef, holdRef, live, key]);

  return held;
}
