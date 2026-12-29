// src/lib/effects/faceGeometry.ts
//
// From a face's landmarks to where things go: the skin (never the eyes,
// brows, lips or the inside of the mouth), each kind of makeup, and where a
// lens sits. Follows the shape of the face, not the colour of the skin, so
// it is the same on every skin tone.
//
// Pure: landmarks in, triangles and places out. Positions are 0–1 of the
// picture, y down, as the finder gives them.

import { LANDMARKS } from './finder';
import type { LensSlot } from './settings';

/* ---- MediaPipe's face mesh: which numbers are which part ---- */

export const OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
/** The outer and inner edge of the lips, point against point. */
export const LIPS_OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 409, 270, 269, 267, 0, 37, 39, 40, 185];
export const LIPS_INNER = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308, 415, 310, 311, 312, 13, 82, 81, 80, 191];

interface Side {
  upperLid: number[];
  lowerLid: number[];
  /** The fold above the upper lid, against its points. */
  fold: number[];
  browUpper: number[];
  browLower: number[];
  underNear: number[];
  underFar: number[];
  /** Between the side of the nose and the ear, under the cheekbone. */
  cheek: [number, number];
  cheekbone: [number, number];
}
const RIGHT: Side = {
  upperLid: [33, 246, 161, 160, 159, 158, 157, 173, 133],
  lowerLid: [33, 7, 163, 144, 145, 153, 154, 155, 133],
  fold: [130, 247, 30, 29, 27, 28, 56, 190, 243],
  browUpper: [70, 63, 105, 66, 107],
  browLower: [46, 53, 52, 65, 55],
  underNear: [25, 110, 24, 23, 22, 26, 112],
  underFar: [31, 228, 229, 230, 231, 232, 233],
  cheek: [205, 123],
  cheekbone: [117, 116],
};
const LEFT: Side = {
  upperLid: [263, 466, 388, 387, 386, 385, 384, 398, 362],
  lowerLid: [263, 249, 390, 373, 374, 380, 381, 382, 362],
  fold: [359, 467, 260, 259, 257, 258, 286, 414, 463],
  browUpper: [300, 293, 334, 296, 336],
  browLower: [276, 283, 282, 295, 285],
  underNear: [255, 339, 254, 253, 252, 256, 341],
  underFar: [261, 448, 449, 450, 451, 452, 453],
  cheek: [425, 352],
  cheekbone: [346, 345],
};
export const SIDES = [RIGHT, LEFT];
const NOSE_BRIDGE = [168, 6, 197, 195, 5];

type P = [number, number];

/** One face, steadied. `points`: x, y, z for each landmark. */
export interface TrackedFace {
  id: number;
  points: Float32Array;
  /** 0–1: fades in when found and out when lost, never a hard cut. */
  shown: number;
}

/* ------------------------------------------------------------------ */
/* Keeping faces steady, and each one itself                            */
/* ------------------------------------------------------------------ */

const FADE_IN_MS = 180;
const FADE_OUT_MS = 260;
/** Lost for this long, its place is not kept any more. */
const FORGET_MS = 500;

interface Kept extends TrackedFace {
  speed: Float32Array;
  seenAt: number;
  updatedAt: number;
}

const centre = (p: Float32Array): P => [p[1 * 3], p[1 * 3 + 1]];
const spanOf = (p: Float32Array): number => Math.hypot(p[454 * 3] - p[234 * 3], p[454 * 3 + 1] - p[234 * 3 + 1]);

/**
 * Follows faces from one look to the next. Someone leaning in front, or the
 * finder listing two people the other way round, never moves a hat from one
 * head to the other: each face goes on from the nearest one before it.
 * Points are smoothed more when still (no shimmer) and less when moving (no lag):
 * the "one euro" filter.
 */
export class FaceTracker {
  private faces: Kept[] = [];
  private nextId = 1;

  update(points: Float32Array, count: number, now: number): void {
    const found: Float32Array[] = [];
    for (let f = 0; f < count; f++) found.push(points.subarray(f * LANDMARKS * 3, (f + 1) * LANDMARKS * 3));
    const free = new Set(this.faces);
    // Nearest pairs first, so two faces cannot both claim one place.
    const pairs = found
      .flatMap((p, i) => this.faces.map((k) => ({ i, k, d: Math.hypot(centre(p)[0] - centre(k.points)[0], centre(p)[1] - centre(k.points)[1]) })))
      .sort((a, b) => a.d - b.d);
    const taken = new Set<number>();
    for (const { i, k, d } of pairs) {
      if (taken.has(i) || !free.has(k) || d > Math.max(spanOf(k.points), 0.05) * 1.2) continue;
      taken.add(i);
      free.delete(k);
      this.follow(k, found[i], now);
    }
    found.forEach((p, i) => {
      if (taken.has(i)) return;
      this.faces.push({ id: this.nextId++, points: Float32Array.from(p), speed: new Float32Array(p.length), shown: 0, seenAt: now, updatedAt: now });
    });
  }

  private follow(k: Kept, p: Float32Array, now: number): void {
    const dt = Math.max(0.001, Math.min(0.25, (now - k.updatedAt) / 1000));
    const span = Math.max(spanOf(k.points), 0.02);
    const alphaFor = (cutoff: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));
    const aSpeed = alphaFor(1);
    for (let i = 0; i < p.length; i++) {
      // In face widths, so a small face far away is steadied the same.
      const v = (p[i] - k.points[i]) / dt / span;
      k.speed[i] += aSpeed * (v - k.speed[i]);
      k.points[i] += alphaFor(1.8 + 9 * Math.abs(k.speed[i])) * (p[i] - k.points[i]);
    }
    k.seenAt = k.updatedAt = now;
  }

  /** The faces to draw now. Called for every picture, looked at or not. */
  at(now: number, dt: number, everyMs = 0): TrackedFace[] {
    const lost = 120 + everyMs;
    this.faces = this.faces.filter((k) => now - k.seenAt < FORGET_MS || k.shown > 0);
    for (const k of this.faces) {
      const here = now - k.seenAt <= lost;
      k.shown = Math.max(0, Math.min(1, k.shown + (here ? dt / FADE_IN_MS : -dt / FADE_OUT_MS)));
    }
    return this.faces.filter((k) => k.shown > 0);
  }

  reset(): void {
    this.faces = [];
  }
}

/* ------------------------------------------------------------------ */
/* Triangles for the masks                                              */
/* ------------------------------------------------------------------ */

/** What each part is drawn into: two pictures of four parts each. */
export const PARTS = ['skin', 'lips', 'blush', 'underEye', 'eyeshadow', 'eyeliner', 'brows', 'highlighter'] as const;
export type Part = (typeof PARTS)[number];

/** x, y, strength for each corner, three corners a triangle. */
export type Triangles = number[];
export interface FaceShapes {
  add: Record<Part, Triangles>;
  /** Taken out of the skin: eyes, brows, lips and mouth. */
  notSkin: Triangles;
}

const at = (f: Float32Array, i: number): P => [f[i * 3], f[i * 3 + 1]];
const mix = (a: P, b: P, t: number): P => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const corner = (out: Triangles, p: P, s: number) => out.push(p[0], p[1], s);

/** Between two lines of points; `closed` joins the ends (the lips). */
function strip(out: Triangles, a: P[], b: P[], sa: number | number[], sb: number | number[], closed = false): void {
  const n = a.length;
  const s = (v: number | number[], i: number) => (typeof v === 'number' ? v : v[i]);
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    corner(out, a[i], s(sa, i));
    corner(out, b[i], s(sb, i));
    corner(out, a[j], s(sa, j));
    corner(out, a[j], s(sa, j));
    corner(out, b[i], s(sb, i));
    corner(out, b[j], s(sb, j));
  }
}

function fan(out: Triangles, middle: P, edge: P[], sMiddle: number, sEdge: number): void {
  edge.forEach((p, i) => {
    corner(out, middle, sMiddle);
    corner(out, p, sEdge);
    corner(out, edge[(i + 1) % edge.length], sEdge);
  });
}

/** Soft round patch along `along`; `aspect` is the picture's width over height. */
function patch(out: Triangles, c: P, along: P, aspect: number, wide: number): void {
  const len = Math.hypot(along[0] * aspect, along[1]) || 1e-6;
  // Right angles in pixels, not in 0–1 of a picture that is not square.
  const u: P = [along[0], along[1]];
  const v: P = [((-along[1] / len) * len * wide) / aspect, ((along[0] * aspect) / len) * len * wide];
  const ring = (k: number): P[] =>
    Array.from({ length: 16 }, (_, i) => {
      const t = (i / 16) * 2 * Math.PI;
      return [c[0] + k * (Math.cos(t) * u[0] + Math.sin(t) * v[0]), c[1] + k * (Math.cos(t) * u[1] + Math.sin(t) * v[1])];
    });
  const inner = ring(0.5);
  fan(out, c, inner, 1, 0.6);
  strip(out, inner, ring(1), 0.6, 0, true);
}

const mean = (pts: P[]): P => [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length];
const scaled = (pts: P[], c: P, k: number): P[] => pts.map((p) => mix(c, p, k));

export function faceShapes(points: Float32Array, aspect: number): FaceShapes {
  const add = Object.fromEntries(PARTS.map((p) => [p, [] as Triangles])) as Record<Part, Triangles>;
  const notSkin: Triangles = [];
  const all = (ids: number[]) => ids.map((i) => at(points, i));
  const oval = all(OVAL);
  const mid = mean(oval);

  // Skin: full inside, fading out over the edge of the face.
  const inner = scaled(oval, mid, 0.86);
  fan(add.skin, mid, inner, 1, 1);
  strip(add.skin, inner, scaled(oval, mid, 1.01), 1, 0, true);

  const outer = all(LIPS_OUTER);
  const mouth = all(LIPS_INNER);
  // Only between the edges of the lips. An open mouth keeps a little further
  // from the inner edge: it is softened later, and must not reach the teeth.
  const far = (a: P, b: P) => Math.hypot((a[0] - b[0]) * aspect, a[1] - b[1]);
  const open = Math.min(1, far(mouth[5], mouth[15]) / Math.max(1e-4, far(outer[5], mouth[5])));
  strip(add.lips, outer, mouth.map((p, i) => mix(p, outer[i], 0.24 * open)), 1, 1, true);
  fan(notSkin, mean(outer), scaled(outer, mean(outer), 1.06), 1, 1);

  for (const s of SIDES) {
    const upper = all(s.upperLid);
    const lower = all(s.lowerLid);
    const eye = [...upper, ...lower.slice(1, -1).reverse()];
    const eyeMid = mean(eye);
    fan(notSkin, eyeMid, scaled(eye, eyeMid, 1.12), 1, 1);
    const browU = all(s.browUpper);
    const browL = all(s.browLower);
    strip(notSkin, browU, browL, 1, 1);
    strip(add.brows, browU, browL, 0.75, 1);

    // Eyeshadow: from the lid, over the fold, fading before the brow.
    const fold = all(s.fold);
    const browAlong = upper.map((_, i) => {
      const t = (i / (upper.length - 1)) * (browL.length - 1);
      const k = Math.min(browL.length - 2, Math.floor(t));
      return mix(browL[k], browL[k + 1], t - k);
    });
    const top = fold.map((p, i) => mix(p, browAlong[i], 0.5));
    const ends = upper.map((_, i) => (i === upper.length - 1 ? 0.35 : 1));
    strip(add.eyeshadow, upper, fold, ends, ends.map((e) => e * 0.85));
    strip(add.eyeshadow, fold, top, ends.map((e) => e * 0.85), 0);

    // Eyeliner: along the upper lashes, thicker towards the outer corner.
    const eyeWide = Math.hypot((upper[0][0] - upper[8][0]) * aspect, upper[0][1] - upper[8][1]);
    const line = upper.map((p, i): P => {
      const f = fold[i];
      const d = Math.hypot((f[0] - p[0]) * aspect, f[1] - p[1]) || 1e-6;
      const thick = eyeWide * (0.075 - 0.05 * (i / (upper.length - 1)));
      return mix(p, f, Math.min(1, thick / d));
    });
    strip(add.eyeliner, upper, line, 1, 0.8);

    const near = all(s.underNear);
    const far = all(s.underFar);
    const between = near.map((p, i) => mix(p, far[i], 0.5));
    strip(add.underEye, near, between, 0.3, 1);
    strip(add.underEye, between, far, 1, 0);

    const [c0, c1] = [at(points, s.cheek[0]), at(points, s.cheek[1])];
    patch(add.blush, mix(c0, c1, 0.45), [(c1[0] - c0[0]) * 0.8, (c1[1] - c0[1]) * 0.8], aspect, 0.62);
    const [b0, b1] = [at(points, s.cheekbone[0]), at(points, s.cheekbone[1])];
    patch(add.highlighter, mix(b0, b1, 0.35), [(b1[0] - b0[0]) * 1.1, (b1[1] - b0[1]) * 1.1], aspect, 0.4);
  }
  const nose = all(NOSE_BRIDGE);
  const w = Math.hypot((at(points, 133)[0] - at(points, 362)[0]) * aspect, at(points, 133)[1] - at(points, 362)[1]) * 0.09;
  strip(add.highlighter, nose, nose.map((p): P => [p[0] - w / aspect, p[1]]), 0.8, 0);
  strip(add.highlighter, nose, nose.map((p): P => [p[0] + w / aspect, p[1]]), 0.8, 0);
  return { add, notSkin };
}

/* ------------------------------------------------------------------ */
/* Where a lens sits                                                    */
/* ------------------------------------------------------------------ */

/**
 * A flat picture held to the face: its middle, and where one unit to the
 * right and one unit up go. A unit is the face's width, so art is drawn once
 * and fits every face; turning the head turns (and narrows) it.
 */
export interface LensPlace {
  x: number;
  y: number;
  right: P;
  up: P;
}

const at3 = (f: Float32Array, i: number, aspect: number): [number, number, number] => [f[i * 3] * aspect, f[i * 3 + 1], f[i * 3 + 2] * aspect];

export function lensPlace(points: Float32Array, slot: Exclude<LensSlot, 'scene'>, aspect: number): LensPlace {
  // The face's own axes, in units of the picture's height.
  const r = at3(points, 454, aspect);
  const l = at3(points, 234, aspect);
  const topP = at3(points, 10, aspect);
  const chin = at3(points, 152, aspect);
  const across = [r[0] - l[0], r[1] - l[1], r[2] - l[2]];
  const width = Math.hypot(...across) || 1e-6;
  const height = [topP[0] - chin[0], topP[1] - chin[1], topP[2] - chin[2]];
  const tall = Math.hypot(...height) || 1e-6;
  const right: P = [across[0] / aspect, across[1]];
  const k = width / tall;
  const up: P = [(height[0] * k) / aspect, height[1] * k];
  const mid = (a: P, b: P): P => mix(a, b, 0.5);
  const anchor: P =
    slot === 'eyes'
      ? mix(mid(mean([at(points, 33), at(points, 133)]), mean([at(points, 362), at(points, 263)])), at(points, 168), 0.35)
      : slot === 'head'
        ? at(points, 10)
        : at(points, 4);
  return { x: anchor[0], y: anchor[1], right, up };
}
