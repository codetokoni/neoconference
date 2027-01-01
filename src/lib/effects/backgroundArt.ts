// src/lib/effects/backgroundArt.ts
//
// Ready-made backgrounds. Three are photographs, under the Unsplash License:
// - office.jpg — Photo by Nastuh Abootalebi (unsplash.com/photos/rSpMla5RItA)
// - library.jpg — Photo by Robert | Visual Diary (unsplash.com/photos/grand-library-interior-with-tall-bookshelves-and-arched-windows-I9lIqAQGnu0)
// - gradient.jpg — Photo by Luke Chesser (unsplash.com/photos/blue-to-purple-gradient-eICUFSeirc0)
// The rest are rooms and landscapes drawn by this code, softly out of focus as
// a camera would see them: nothing to download and nothing to license.

import { BACKGROUND_PRESETS } from './settings';

type C = CanvasRenderingContext2D;
const W = 1280;
const H = 720;

const down = (c: C, y0: number, y1: number, ...stops: string[]) => {
  const g = c.createLinearGradient(0, y0, 0, y1);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  return g;
};
const across = (c: C, x0: number, x1: number, ...stops: string[]) => {
  const g = c.createLinearGradient(x0, 0, x1, 0);
  stops.forEach((s, i) => g.addColorStop(i / (stops.length - 1), s));
  return g;
};
const box = (c: C, x: number, y: number, w: number, h: number, fill: string | CanvasGradient) => {
  c.fillStyle = fill;
  c.fillRect(x, y, w, h);
};
const shape = (c: C, fill: string | CanvasGradient, pts: number[]) => {
  c.beginPath();
  for (let i = 0; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
  c.closePath();
  c.fillStyle = fill;
  c.fill();
};
const light = (c: C, x: number, y: number, r: number, colour: string, strength = 1) => {
  const g = c.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, `rgba(${colour},${0.85 * strength})`);
  g.addColorStop(0.35, `rgba(${colour},${0.3 * strength})`);
  g.addColorStop(1, `rgba(${colour},0)`);
  c.fillStyle = g;
  c.fillRect(x - r, y - r, r * 2, r * 2);
};
const plant = (c: C, x: number, y: number, s: number, dark = '#1f5138', pale = '#3c8259') => {
  shape(c, '#d8d2c6', [x - 34 * s, y, x + 34 * s, y, x + 25 * s, y + 78 * s, x - 25 * s, y + 78 * s]);
  for (let i = 0; i < 13; i++) {
    const a = -Math.PI / 2 + (i - 6) * 0.23;
    const len = (150 + (i % 3) * 35) * s;
    c.save();
    c.translate(x, y);
    c.rotate(a);
    c.beginPath();
    c.ellipse(len * 0.6, 0, len * 0.42, 15 * s, 0, 0, Math.PI * 2);
    c.fillStyle = i % 2 ? dark : pale;
    c.fill();
    c.restore();
  }
};
const skyline = (c: C, x: number, y: number, w: number, h: number) => {
  c.save();
  c.beginPath();
  c.rect(x, y, w, h);
  c.clip();
  box(c, x, y, w, h, down(c, y, y + h, '#a9cbe6', '#e6eef3', '#f3e7d6'));
  for (let i = 0; i < 16; i++) {
    const bw = w * (0.05 + ((i * 37) % 11) / 180);
    const bh = h * (0.22 + ((i * 53) % 17) / 34);
    box(c, x + (i / 16) * w, y + h - bh, bw, bh, i % 2 ? '#93a9bd' : '#b3c3d1');
  }
  c.restore();
};

const ART: Record<string, (c: C) => void> = {
  'modern-office'(c) {
    box(c, 0, 0, W, H, across(c, 0, W, '#e9e6e0', '#f5f3ef', '#dedad2'));
    for (let i = 0; i < 4; i++) {
      skyline(c, 60 + i * 205, 60, 190, 420);
      box(c, 60 + i * 205, 260, 190, 6, '#4a4f57');
    }
    box(c, 50, 480, 830, 14, '#c8c2b6');
    box(c, 0, 560, W, 160, down(c, 560, 720, '#b89c78', '#93775a'));
    // Shelves
    box(c, 930, 90, 300, 440, '#cdbfa8');
    for (let r = 0; r < 4; r++) {
      box(c, 942, 102 + r * 107, 276, 95, '#8d7a62');
      for (let b = 0; b < 9; b++) if ((b + r) % 4) box(c, 950 + b * 29, 124 + r * 107 + ((b * 7) % 18), 20, 73 - ((b * 7) % 18), ['#2f5d6e', '#c86f4a', '#e7dfd0', '#5b7553', '#394455'][(b + r) % 5]);
    }
    plant(c, 905, 480, 0.95);
    box(c, 140, 500, 620, 24, '#5d4a38');
    box(c, 170, 524, 16, 120, '#3b3026');
    box(c, 714, 524, 16, 120, '#3b3026');
    for (const x of [300, 560, 860]) light(c, x, 20, 240, '255,244,214', 0.8);
  },
  boardroom(c) {
    box(c, 0, 0, W, H, across(c, 0, W, '#3a2b20', '#5b4431', '#35271d'));
    for (let i = 0; i < 9; i++) box(c, i * 142 + 4, 40, 132, 430, across(c, i * 142, i * 142 + 140, '#6a4e37', '#7d5d42', '#5f4531'));
    box(c, 350, 110, 580, 290, '#0e1218');
    box(c, 362, 122, 556, 266, down(c, 122, 388, '#1b3a57', '#0f2236'));
    box(c, 0, 470, W, 250, down(c, 470, 720, '#2a211b', '#191411'));
    c.beginPath();
    c.ellipse(W / 2, 690, 620, 170, 0, 0, Math.PI * 2);
    c.fillStyle = across(c, 0, W, '#4a3323', '#a67c54', '#4a3323');
    c.fill();
    for (const [x, s] of [
      [150, 1],
      [330, 0.85],
      [950, 0.85],
      [1130, 1],
    ]) {
      c.beginPath();
      c.roundRect(x - 55 * s, 420, 110 * s, 170 * s, 24);
      c.fillStyle = '#15171b';
      c.fill();
    }
    for (let i = 0; i < 6; i++) light(c, 110 + i * 212, 30, 210, '255,222,170', 0.85);
  },
  studio(c) {
    box(c, 0, 0, W, H, down(c, 0, H, '#151a24', '#232b3b', '#10141c'));
    for (let i = 0; i < 26; i++) box(c, 90 + i * 43, 60, 24, 470, i % 2 ? '#1a2130' : '#1e2636');
    light(c, 220, 240, 420, '34,211,238', 0.55);
    light(c, 1060, 260, 440, '217,119,54', 0.5);
    for (const [x, col] of [
      [70, '#22d3ee'],
      [1196, '#f59e0b'],
    ] as [number, string][]) box(c, x, 90, 14, 430, col);
    box(c, 0, 560, W, 160, down(c, 560, 720, '#0c0f15', '#1b2230'));
    box(c, 420, 150, 440, 250, '#0a0d13');
    box(c, 430, 160, 420, 230, across(c, 430, 850, '#1d4e63', '#27395c', '#4a2f52'));
    light(c, 330, 30, 260, '255,255,255', 0.5);
    light(c, 950, 30, 260, '255,255,255', 0.5);
  },
  lounge(c) {
    box(c, 0, 0, W, H, across(c, 0, W, '#c9b9a3', '#e4d8c6', '#bfae98'));
    box(c, 90, 60, 360, 470, '#efe9df');
    skyline(c, 108, 78, 324, 434);
    box(c, 262, 78, 14, 434, '#efe9df');
    shape(c, 'rgba(250,246,238,0.85)', [60, 40, 170, 40, 130, 560, 60, 560]);
    shape(c, 'rgba(250,246,238,0.85)', [380, 40, 490, 40, 490, 560, 420, 560]);
    box(c, 640, 120, 250, 170, '#8b6b47');
    box(c, 654, 134, 222, 142, down(c, 134, 276, '#d58b5c', '#7a9aa1', '#2f5560'));
    box(c, 0, 580, W, 140, down(c, 580, 720, '#a98b6a', '#7f6448'));
    c.fillStyle = down(c, 380, 640, '#2f5d62', '#1c3c41');
    c.beginPath();
    c.roundRect(560, 380, 560, 190, 40);
    c.roundRect(520, 440, 120, 190, 36);
    c.roundRect(1040, 440, 120, 190, 36);
    c.roundRect(580, 500, 520, 120, 26);
    c.fill();
    c.fillStyle = '#d89b57';
    c.beginPath();
    c.roundRect(690, 430, 110, 100, 16);
    c.fill();
    box(c, 1186, 250, 8, 340, '#54483a');
    shape(c, '#f7e6c2', [1140, 170, 1240, 170, 1262, 260, 1118, 260]);
    light(c, 1190, 240, 320, '255,214,150', 0.9);
    plant(c, 510, 510, 0.85);
  },
  conference(c) {
    box(c, 0, 0, W, H, across(c, 0, W, '#dfe5ea', '#f1f4f6', '#d3dbe2'));
    skyline(c, 0, 70, 330, 420);
    for (let i = 0; i < 4; i++) box(c, i * 110, 70, 8, 420, '#7b8794');
    box(c, 430, 90, 520, 300, '#1c222b');
    box(c, 444, 104, 492, 272, down(c, 104, 376, '#e9eef3', '#cbd7e1'));
    box(c, 480, 140, 220, 20, '#0e7490');
    for (let i = 0; i < 5; i++) box(c, 520 + i * 74, 340 - [70, 110, 90, 140, 165][i], 44, [70, 110, 90, 140, 165][i], i % 2 ? '#22a2bb' : '#0e7490');
    box(c, 1010, 70, 270, 430, '#b98d5e');
    for (let i = 0; i < 10; i++) box(c, 1010 + i * 27, 70, 5, 430, '#8f6a43');
    box(c, 0, 500, W, 220, down(c, 500, 720, '#8a94a0', '#5d6772'));
    shape(c, across(c, 200, 1080, '#e9e3d8', '#ffffff', '#ddd5c7'), [330, 540, 950, 540, 1210, 720, 70, 720]);
    for (const x of [250, 1030]) {
      c.beginPath();
      c.roundRect(x - 60, 440, 120, 180, 26);
      c.fillStyle = '#23303d';
      c.fill();
    }
    for (const x of [420, 690, 960]) light(c, x, 10, 230, '255,255,255', 0.9);
  },
  hills(c) {
    box(c, 0, 0, W, H, down(c, 0, 480, '#5fa8d8', '#bfe0ee', '#fdf0d8'));
    light(c, 960, 170, 360, '255,244,205', 1);
    const ridge = (y: number, amp: number, k: number, fill: string | CanvasGradient) => {
      c.beginPath();
      c.moveTo(0, H);
      for (let x = 0; x <= W; x += 16) c.lineTo(x, y - Math.sin(x / k + y) * amp - Math.sin(x / (k * 0.37) + y * 2) * amp * 0.35);
      c.lineTo(W, H);
      c.fillStyle = fill;
      c.fill();
    };
    ridge(380, 60, 210, '#9dbbc4');
    ridge(440, 48, 170, '#7ba692');
    ridge(510, 40, 230, down(c, 450, 600, '#62995f', '#4b8150'));
    ridge(600, 34, 190, down(c, 560, 720, '#4c8a43', '#2f6233'));
    for (let i = 0; i < 22; i++) {
      const x = (i * 211) % W;
      const s = 0.6 + ((i * 7) % 5) / 6;
      shape(c, i % 2 ? '#2c5a33' : '#3a6e3c', [x, 560 - 70 * s, x + 24 * s, 590, x - 24 * s, 590]);
    }
  },
  seaside(c) {
    box(c, 0, 0, W, 400, down(c, 0, 400, '#3f97cf', '#a9d9ec', '#fff2dc'));
    light(c, 330, 330, 420, '255,232,190', 0.95);
    box(c, 0, 390, W, 190, down(c, 390, 580, '#2f8fae', '#57b6bf', '#9bd8d3'));
    for (let i = 0; i < 40; i++) box(c, (i * 173) % W, 400 + ((i * 41) % 170), 60 + ((i * 29) % 90), 2.5, 'rgba(255,255,255,0.32)');
    c.beginPath();
    c.moveTo(0, 580);
    c.bezierCurveTo(320, 545, 700, 625, W, 566);
    c.lineTo(W, H);
    c.lineTo(0, H);
    c.fillStyle = down(c, 560, 720, '#f1dfb9', '#d9bd8b');
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.85)';
    c.lineWidth = 9;
    c.beginPath();
    c.moveTo(0, 577);
    c.bezierCurveTo(320, 542, 700, 622, W, 563);
    c.stroke();
    c.strokeStyle = '#7a5a3a';
    c.lineWidth = 22;
    c.beginPath();
    c.moveTo(1130, 650);
    c.quadraticCurveTo(1100, 400, 1170, 200);
    c.stroke();
    for (let i = 0; i < 9; i++) {
      const a = Math.PI + (i - 1) * 0.5;
      c.save();
      c.translate(1170, 200);
      c.rotate(a);
      c.beginPath();
      c.moveTo(0, 0);
      c.quadraticCurveTo(110, -50, 230, 40);
      c.quadraticCurveTo(110, 0, 0, 0);
      c.fillStyle = i % 2 ? '#2f7a4d' : '#3f9760';
      c.fill();
      c.restore();
    }
  },
};

const isPhoto = (key: string) => !!BACKGROUND_PRESETS.find((p) => p.key === key)?.photo;

/** The picture for a ready-made background; `small` for the panel. */
export async function presetPicture(key: string, small = false): Promise<HTMLCanvasElement> {
  const out = document.createElement('canvas');
  out.width = small ? 240 : W;
  out.height = small ? 135 : H;
  const c = out.getContext('2d')!;
  if (isPhoto(key)) {
    const img = new Image();
    img.src = `/backgrounds/${key}.jpg`;
    await img.decode();
    const k = Math.max(out.width / img.naturalWidth, out.height / img.naturalHeight);
    c.drawImage(img, (out.width - img.naturalWidth * k) / 2, (out.height - img.naturalHeight * k) / 2, img.naturalWidth * k, img.naturalHeight * k);
    return out;
  }
  const full = document.createElement('canvas');
  full.width = W;
  full.height = H;
  ART[key]?.(full.getContext('2d')!);
  // Out of focus: down in steps and up again, as every browser can.
  const soft = document.createElement('canvas');
  soft.width = W / 4;
  soft.height = H / 4;
  const s = soft.getContext('2d')!;
  s.imageSmoothingQuality = 'high';
  s.drawImage(full, 0, 0, soft.width, soft.height);
  c.imageSmoothingQuality = 'high';
  c.drawImage(soft, 0, 0, out.width, out.height);
  return out;
}

export const DRAWN_PRESETS = Object.keys(ART);
