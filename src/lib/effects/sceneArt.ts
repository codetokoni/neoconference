// src/lib/effects/sceneArt.ts
//
// Lenses that fill the picture: hearts, sparkles, confetti and balloons. Drawn
// by this code. Where each piece is comes only from the time, so nothing is
// kept between pictures and every restart looks the same.

type C = CanvasRenderingContext2D;

export interface SceneSprite {
  art: number;
  /** 0–1 of the picture; size in picture heights. */
  x: number;
  y: number;
  size: number;
  turn: number;
  /** Turning over: 1 facing, 0 edge on. */
  squash: number;
  shown: number;
}

/** Always the same number for the same piece. */
const rnd = (i: number, k: number) => {
  const v = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return v - Math.floor(v);
};
const fadeEnds = (t: number) => Math.min(1, t / 0.15, (1 - t) / 0.2);

const RED = ['#ff4d6d', '#ff758f', '#e11d48', '#fb7185'];
const PARTY = ['#22d3ee', '#facc15', '#fb7185', '#a78bfa', '#34d399', '#fb923c'];

interface Scene {
  arts: number;
  draw(art: number, c: C): void;
  at(time: number): SceneSprite[];
}

export const SCENE_ART: Record<string, Scene> = {
  hearts: {
    arts: 4,
    draw(art, c) {
      const g = c.createRadialGradient(-0.15, -0.2, 0.02, 0, 0, 0.6);
      g.addColorStop(0, '#ffd1da');
      g.addColorStop(0.4, RED[art]);
      g.addColorStop(1, RED[(art + 2) % 4]);
      c.beginPath();
      c.moveTo(0, 0.42);
      c.bezierCurveTo(-0.68, -0.04, -0.34, -0.55, 0, -0.17);
      c.bezierCurveTo(0.34, -0.55, 0.68, -0.04, 0, 0.42);
      c.fillStyle = g;
      c.fill();
    },
    at: (time) =>
      Array.from({ length: 16 }, (_, i) => {
        const t = (time / (6 + rnd(i, 1) * 4) + rnd(i, 2)) % 1;
        return {
          art: i % 4,
          // More at the sides than over the face.
          x: (i % 2 ? 0.03 + rnd(i, 3) * 0.27 : 0.7 + rnd(i, 3) * 0.27) + Math.sin(time * 1.3 + i) * 0.015,
          y: 1.08 - t * 1.2,
          size: 0.05 + rnd(i, 4) * 0.055,
          turn: Math.sin(time * 1.1 + i * 2) * 0.25,
          squash: 1,
          shown: fadeEnds(t) * 0.95,
        };
      }),
  },
  sparkles: {
    arts: 1,
    draw(_art, c) {
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 0.5);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.25, 'rgba(255,240,190,0.55)');
      g.addColorStop(1, 'rgba(255,225,150,0)');
      c.fillStyle = g;
      c.beginPath();
      c.arc(0, 0, 0.2, 0, Math.PI * 2);
      c.fill();
      c.beginPath();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const r = i % 2 ? 0.055 : i % 4 ? 0.3 : 0.49;
        c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      c.closePath();
      c.fillStyle = '#fffdf2';
      c.fill();
    },
    at: (time) =>
      Array.from({ length: 22 }, (_, i) => {
        const beat = time / (1.6 + rnd(i, 1) * 1.8) + rnd(i, 2);
        const t = beat % 1;
        const n = Math.floor(beat);
        return {
          art: 0,
          x: rnd(i + n * 31, 3),
          y: rnd(i + n * 17, 4) * 0.95,
          size: (0.03 + rnd(i, 5) * 0.065) * (0.5 + 0.5 * Math.sin(t * Math.PI)),
          turn: t * 0.6,
          squash: 1,
          shown: Math.sin(t * Math.PI),
        };
      }),
  },
  confetti: {
    arts: 6,
    draw(art, c) {
      c.fillStyle = PARTY[art];
      c.beginPath();
      if (art % 3 === 2) c.arc(0, 0, 0.34, 0, Math.PI * 2);
      else c.rect(-0.42, art % 3 ? -0.15 : -0.26, 0.84, art % 3 ? 0.3 : 0.52);
      c.fill();
    },
    at: (time) =>
      Array.from({ length: 46 }, (_, i) => {
        const t = (time / (4 + rnd(i, 1) * 3.5) + rnd(i, 2)) % 1;
        return {
          art: i % 6,
          x: rnd(i, 3) + Math.sin(time * 1.7 + i) * 0.02,
          y: -0.05 + t * 1.1,
          size: 0.018 + rnd(i, 4) * 0.018,
          turn: time * (0.8 + rnd(i, 5) * 1.8) + i,
          squash: 0.25 + 0.75 * Math.abs(Math.sin(time * (1.5 + rnd(i, 6) * 2) + i)),
          shown: 0.95,
        };
      }),
  },
  balloons: {
    arts: 5,
    draw(art, c) {
      c.strokeStyle = 'rgba(255,255,255,0.65)';
      c.lineWidth = 0.008;
      c.beginPath();
      c.moveTo(0, 0.12);
      c.bezierCurveTo(-0.06, 0.25, 0.06, 0.35, 0, 0.49);
      c.stroke();
      const g = c.createRadialGradient(-0.1, -0.28, 0.01, 0, -0.18, 0.34);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.25, PARTY[art]);
      g.addColorStop(1, PARTY[art]);
      c.fillStyle = g;
      c.beginPath();
      c.ellipse(0, -0.18, 0.23, 0.29, 0, 0, Math.PI * 2);
      c.fill();
      c.beginPath();
      c.moveTo(-0.035, 0.145);
      c.lineTo(0.035, 0.145);
      c.lineTo(0, 0.095);
      c.closePath();
      c.fillStyle = PARTY[art];
      c.fill();
    },
    at: (time) =>
      Array.from({ length: 8 }, (_, i) => ({
        art: i % 5,
        // Bunched at the two sides, never over the face.
        x: (i % 2 ? 0.07 + rnd(i, 1) * 0.13 : 0.8 + rnd(i, 1) * 0.13) + Math.sin(time * 0.7 + i * 1.7) * 0.01,
        y: 0.24 + rnd(i, 2) * 0.3 + Math.sin(time * 0.9 + i) * 0.015,
        size: 0.32 + rnd(i, 3) * 0.12,
        turn: Math.sin(time * 0.8 + i) * 0.06,
        squash: 1,
        shown: 0.96,
      })),
  },
};

export const sceneSprites = (id: string, time: number): SceneSprite[] => SCENE_ART[id]?.at(time) ?? [];

export function drawSceneArt(id: string, art: number, c: C, size: number): void {
  c.save();
  c.translate(size / 2, size / 2);
  c.scale(size, size);
  SCENE_ART[id]?.draw(art, c);
  c.restore();
}
