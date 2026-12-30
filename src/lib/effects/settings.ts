// src/lib/effects/settings.ts
//
// What someone has chosen in Video Effects: one object for every group
// (touch up, makeup, lenses, colour look, background), so one pipeline draws
// all of them and changing one never switches another off.
//
// The Android app keeps the same object in the same shape
// (mobile/lib/src/effects/effects_settings.dart): same keys, ranges, ids and
// presets, so a look is the same look on both.
//
// Pure: no React, no WebGL, no browser storage (that is effectsStore.ts).

/** 0–100. Exposure and temperature are centred: 50 leaves the picture alone. */
export interface TouchUp {
  smooth: number;
  blemish: number;
  light: number;
  underEye: number;
  glow: number;
  lowLight: number;
  sharpness: number;
  exposure: number;
  temperature: number;
}

export type ShadedKey = 'lipstick' | 'blush' | 'eyeshadow' | 'eyeliner';
export interface Shaded {
  shade: string;
  amount: number;
}

export interface Makeup {
  lipstick: Shaded;
  blush: Shaded;
  eyeshadow: Shaded;
  eyeliner: Shaded;
  gloss: number;
  brows: number;
  foundation: number;
  highlighter: number;
}

/** One lens per place, so a hat and glasses can be worn together. */
export type LensSlot = 'eyes' | 'head' | 'face' | 'scene';
export type Lenses = Record<LensSlot, string | null>;

export interface ColourLook {
  id: string;
  amount: number;
}

export type Background =
  | { type: 'none' }
  | { type: 'blur'; amount: number }
  | { type: 'preset'; key: string }
  /** The picture itself is kept per meeting (effectsStore.ts), never in here. */
  | { type: 'custom'; id: string; fit: 'cover' | 'contain' }
  | { type: 'colour'; colour: string };

export interface EffectsSettings {
  v: 1;
  touchUp: TouchUp;
  makeup: Makeup;
  lenses: Lenses;
  look: ColourLook;
  background: Background;
}

export type PerformanceMode = 'auto' | 'high' | 'balanced' | 'saver';

/* ------------------------------------------------------------------ */
/* Catalogue                                                           */
/* ------------------------------------------------------------------ */

export interface Shade {
  id: string;
  label: string;
  hex: string;
}

export const SHADES: Record<ShadedKey, Shade[]> = {
  lipstick: [
    { id: 'rose', label: 'Rose', hex: '#b4465a' },
    { id: 'nude', label: 'Nude', hex: '#a9675a' },
    { id: 'coral', label: 'Coral', hex: '#d5584a' },
    { id: 'red', label: 'Classic red', hex: '#b01428' },
    { id: 'berry', label: 'Berry', hex: '#7a1f46' },
    { id: 'plum', label: 'Plum', hex: '#5b1f3d' },
    { id: 'cocoa', label: 'Cocoa', hex: '#6b3428' },
    { id: 'pink', label: 'Pink', hex: '#d2608a' },
  ],
  blush: [
    { id: 'peach', label: 'Peach', hex: '#e08468' },
    { id: 'rose', label: 'Rose', hex: '#cf5f70' },
    { id: 'berry', label: 'Berry', hex: '#a63a58' },
    { id: 'terracotta', label: 'Terracotta', hex: '#b2563a' },
    { id: 'plum', label: 'Plum', hex: '#8a3a56' },
  ],
  eyeshadow: [
    { id: 'taupe', label: 'Taupe', hex: '#8a6a58' },
    { id: 'bronze', label: 'Bronze', hex: '#8c5a2c' },
    { id: 'gold', label: 'Gold', hex: '#b88a34' },
    { id: 'smoke', label: 'Smoke', hex: '#3b3842' },
    { id: 'plum', label: 'Plum', hex: '#5f3358' },
    { id: 'emerald', label: 'Emerald', hex: '#1f5c4c' },
    { id: 'navy', label: 'Navy', hex: '#273a66' },
  ],
  eyeliner: [
    { id: 'black', label: 'Black', hex: '#0c0b0d' },
    { id: 'brown', label: 'Brown', hex: '#38221a' },
    { id: 'navy', label: 'Navy', hex: '#16213f' },
  ],
};

export type LensCategory = 'professional' | 'lifestyle' | 'fun' | 'celebration';
export interface LensDef {
  id: string;
  label: string;
  slot: LensSlot;
  category: LensCategory;
}

/** All drawn by our own code (lensArt.ts): no third-party artwork. */
export const LENSES: LensDef[] = [
  { id: 'glasses-round', label: 'Round glasses', slot: 'eyes', category: 'professional' },
  { id: 'glasses-square', label: 'Square glasses', slot: 'eyes', category: 'professional' },
  { id: 'glasses-half', label: 'Half-rim glasses', slot: 'eyes', category: 'professional' },
  { id: 'sunglasses', label: 'Sunglasses', slot: 'eyes', category: 'lifestyle' },
  { id: 'aviators', label: 'Aviators', slot: 'eyes', category: 'lifestyle' },
  { id: 'glasses-heart', label: 'Heart glasses', slot: 'eyes', category: 'fun' },
  { id: 'fedora', label: 'Fedora', slot: 'head', category: 'lifestyle' },
  { id: 'beanie', label: 'Beanie', slot: 'head', category: 'lifestyle' },
  { id: 'crown', label: 'Crown', slot: 'head', category: 'celebration' },
  { id: 'party-hat', label: 'Birthday hat', slot: 'head', category: 'celebration' },
  { id: 'cat-ears', label: 'Cat ears', slot: 'head', category: 'fun' },
  { id: 'headphones', label: 'Headphones', slot: 'head', category: 'fun' },
  { id: 'masquerade', label: 'Masquerade mask', slot: 'face', category: 'fun' },
  { id: 'cat-face', label: 'Cat whiskers', slot: 'face', category: 'fun' },
  { id: 'hearts', label: 'Floating hearts', slot: 'scene', category: 'celebration' },
  { id: 'sparkles', label: 'Sparkles', slot: 'scene', category: 'celebration' },
  { id: 'confetti', label: 'Confetti', slot: 'scene', category: 'celebration' },
  { id: 'balloons', label: 'Birthday balloons', slot: 'scene', category: 'celebration' },
];

export const LOOKS: { id: string; label: string }[] = [
  { id: 'original', label: 'Original' },
  { id: 'natural', label: 'Natural' },
  { id: 'studio', label: 'Studio lighting' },
  { id: 'warm', label: 'Warm' },
  { id: 'cool', label: 'Cool' },
  { id: 'cinematic', label: 'Cinematic' },
  { id: 'portrait', label: 'Portrait' },
  { id: 'mono', label: 'Monochrome' },
  { id: 'vintage', label: 'Vintage' },
  { id: 'golden', label: 'Golden hour' },
  { id: 'contrast', label: 'High contrast' },
  { id: 'soft', label: 'Soft focus' },
];

/**
 * office, library and gradient are the photographs shipped before; the rest
 * are drawn by our own code (backgroundArt.ts).
 */
export const BACKGROUND_PRESETS: { key: string; label: string; photo?: boolean }[] = [
  { key: 'office', label: 'Office', photo: true },
  { key: 'library', label: 'Library', photo: true },
  { key: 'gradient', label: 'Gradient', photo: true },
  { key: 'modern-office', label: 'Modern office' },
  { key: 'boardroom', label: 'Boardroom' },
  { key: 'studio', label: 'Studio' },
  { key: 'lounge', label: 'Lounge' },
  { key: 'conference', label: 'Conference room' },
  { key: 'hills', label: 'Hills' },
  { key: 'seaside', label: 'Seaside' },
];

export const BLUR_LEVELS = { light: 25, medium: 55, strong: 90 } as const;
export const COLOUR_BACKGROUNDS = ['#0b1d2a', '#f4f6f8', '#0e7490', '#1d4d3a', '#4c1d5f', '#7f1d1d', '#00b140'];

/* ------------------------------------------------------------------ */
/* Off, and the ready-made looks                                       */
/* ------------------------------------------------------------------ */

export const TOUCH_UP_OFF: TouchUp = {
  smooth: 0,
  blemish: 0,
  light: 0,
  underEye: 0,
  glow: 0,
  lowLight: 0,
  sharpness: 0,
  exposure: 50,
  temperature: 50,
};

export const MAKEUP_OFF: Makeup = {
  lipstick: { shade: 'rose', amount: 0 },
  blush: { shade: 'peach', amount: 0 },
  eyeshadow: { shade: 'taupe', amount: 0 },
  eyeliner: { shade: 'black', amount: 0 },
  gloss: 0,
  brows: 0,
  foundation: 0,
  highlighter: 0,
};

export const LENSES_OFF: Lenses = { eyes: null, head: null, face: null, scene: null };

export const EFFECTS_OFF: EffectsSettings = {
  v: 1,
  touchUp: TOUCH_UP_OFF,
  makeup: MAKEUP_OFF,
  lenses: LENSES_OFF,
  look: { id: 'original', amount: 100 },
  background: { type: 'none' },
};

export const TOUCH_UP_PRESETS: { id: string; label: string; values: TouchUp }[] = [
  { id: 'natural', label: 'Natural', values: { ...TOUCH_UP_OFF, smooth: 25, blemish: 20, light: 15, underEye: 20 } },
  { id: 'professional', label: 'Professional', values: { ...TOUCH_UP_OFF, smooth: 35, blemish: 35, light: 30, underEye: 35, sharpness: 20 } },
  { id: 'studio-glow', label: 'Studio Glow', values: { ...TOUCH_UP_OFF, smooth: 45, blemish: 40, light: 50, underEye: 40, glow: 35 } },
  { id: 'soft-touch', label: 'Soft Touch', values: { ...TOUCH_UP_OFF, smooth: 55, blemish: 45, light: 20, underEye: 30, glow: 25 } },
  { id: 'executive', label: 'Executive', values: { ...TOUCH_UP_OFF, smooth: 20, blemish: 30, light: 35, underEye: 40, sharpness: 35 } },
  { id: 'radiant', label: 'Radiant', values: { ...TOUCH_UP_OFF, smooth: 40, blemish: 35, light: 45, underEye: 35, glow: 50, temperature: 56 } },
  { id: 'low-light', label: 'Low Light', values: { ...TOUCH_UP_OFF, smooth: 25, blemish: 15, light: 40, underEye: 25, lowLight: 70 } },
];

export const MAKEUP_PRESETS: { id: string; label: string; values: Makeup }[] = [
  {
    id: 'natural-look',
    label: 'Natural Look',
    values: { ...MAKEUP_OFF, lipstick: { shade: 'nude', amount: 35 }, blush: { shade: 'peach', amount: 25 }, brows: 20, foundation: 20 },
  },
  {
    id: 'business-ready',
    label: 'Business Ready',
    values: {
      ...MAKEUP_OFF,
      lipstick: { shade: 'rose', amount: 45 },
      blush: { shade: 'rose', amount: 25 },
      eyeshadow: { shade: 'taupe', amount: 25 },
      eyeliner: { shade: 'brown', amount: 30 },
      brows: 30,
      foundation: 30,
    },
  },
  {
    id: 'soft-glam',
    label: 'Soft Glam',
    values: {
      lipstick: { shade: 'pink', amount: 55 },
      blush: { shade: 'rose', amount: 40 },
      eyeshadow: { shade: 'bronze', amount: 45 },
      eyeliner: { shade: 'brown', amount: 45 },
      gloss: 40,
      brows: 35,
      foundation: 35,
      highlighter: 35,
    },
  },
  {
    id: 'evening-glam',
    label: 'Evening Glam',
    values: {
      lipstick: { shade: 'red', amount: 75 },
      blush: { shade: 'berry', amount: 40 },
      eyeshadow: { shade: 'smoke', amount: 60 },
      eyeliner: { shade: 'black', amount: 70 },
      gloss: 30,
      brows: 45,
      foundation: 40,
      highlighter: 45,
    },
  },
  {
    id: 'executive-look',
    label: 'Executive Look',
    values: {
      ...MAKEUP_OFF,
      lipstick: { shade: 'berry', amount: 40 },
      blush: { shade: 'terracotta', amount: 20 },
      eyeliner: { shade: 'black', amount: 30 },
      brows: 35,
      foundation: 30,
      highlighter: 15,
    },
  },
];

/* ------------------------------------------------------------------ */
/* Reading something stored, or sent by an older version               */
/* ------------------------------------------------------------------ */

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function clampAmount(v: unknown, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : fallback;
}

const HEX = /^#[0-9a-f]{6}$/i;

export function cleanBackground(raw: unknown): Background {
  const b = obj(raw);
  if (b.type === 'blur') return { type: 'blur', amount: clampAmount(b.amount, BLUR_LEVELS.medium) };
  if (b.type === 'preset' && BACKGROUND_PRESETS.some((p) => p.key === b.key)) return { type: 'preset', key: String(b.key) };
  if (b.type === 'custom' && typeof b.id === 'string' && b.id) return { type: 'custom', id: b.id.slice(0, 80), fit: b.fit === 'contain' ? 'contain' : 'cover' };
  if (b.type === 'colour' && typeof b.colour === 'string' && HEX.test(b.colour)) return { type: 'colour', colour: b.colour.toLowerCase() };
  return { type: 'none' };
}

/** Always a complete, in-range object: unknown keys dropped, missing ones off. */
export function cleanEffects(raw: unknown): EffectsSettings {
  const r = obj(raw);
  const t = obj(r.touchUp);
  const m = obj(r.makeup);
  const l = obj(r.lenses);
  const look = obj(r.look);
  const touchUp = Object.fromEntries(
    (Object.keys(TOUCH_UP_OFF) as (keyof TouchUp)[]).map((k) => [k, clampAmount(t[k], TOUCH_UP_OFF[k])]),
  ) as unknown as TouchUp;
  const shaded = (k: ShadedKey): Shaded => {
    const s = obj(m[k]);
    return { shade: SHADES[k].some((x) => x.id === s.shade) ? String(s.shade) : MAKEUP_OFF[k].shade, amount: clampAmount(s.amount) };
  };
  const lens = (slot: LensSlot): string | null => (LENSES.some((x) => x.slot === slot && x.id === l[slot]) ? String(l[slot]) : null);
  return {
    v: 1,
    touchUp,
    makeup: {
      lipstick: shaded('lipstick'),
      blush: shaded('blush'),
      eyeshadow: shaded('eyeshadow'),
      eyeliner: shaded('eyeliner'),
      gloss: clampAmount(m.gloss),
      brows: clampAmount(m.brows),
      foundation: clampAmount(m.foundation),
      highlighter: clampAmount(m.highlighter),
    },
    lenses: { eyes: lens('eyes'), head: lens('head'), face: lens('face'), scene: lens('scene') },
    look: { id: LOOKS.some((x) => x.id === look.id) ? String(look.id) : 'original', amount: clampAmount(look.amount, 100) },
    background: cleanBackground(r.background),
  };
}

/* ------------------------------------------------------------------ */
/* What a set of choices needs                                         */
/* ------------------------------------------------------------------ */

export const touchUpActive = (t: TouchUp): boolean => (Object.keys(TOUCH_UP_OFF) as (keyof TouchUp)[]).some((k) => t[k] !== TOUCH_UP_OFF[k]);
/** Parts of touch up that work on the skin or eyes, so they need the face found. */
const touchUpNeedsFace = (t: TouchUp): boolean => t.smooth > 0 || t.blemish > 0 || t.light > 0 || t.underEye > 0;
export const makeupActive = (m: Makeup): boolean =>
  m.lipstick.amount > 0 || m.blush.amount > 0 || m.eyeshadow.amount > 0 || m.eyeliner.amount > 0 || m.gloss > 0 || m.brows > 0 || m.foundation > 0 || m.highlighter > 0;
export const lensesActive = (l: Lenses): boolean => Object.values(l).some(Boolean);
export const lookActive = (l: ColourLook): boolean => l.id !== 'original' && l.amount > 0;
export const backgroundActive = (b: Background): boolean => b.type !== 'none' && !(b.type === 'blur' && b.amount === 0);

export interface EffectNeeds {
  /** Something is on, so frames go through the pipeline at all. */
  any: boolean;
  /** The face must be found (touch up on skin, makeup, worn lenses). */
  face: boolean;
  /** The person must be cut out: the background is protected. */
  person: boolean;
}

export function effectNeeds(s: EffectsSettings): EffectNeeds {
  const person = backgroundActive(s.background);
  const face = touchUpNeedsFace(s.touchUp) || makeupActive(s.makeup) || Boolean(s.lenses.eyes || s.lenses.head || s.lenses.face);
  return { any: person || face || touchUpActive(s.touchUp) || lensesActive(s.lenses) || lookActive(s.look), face, person };
}

/** A few words for the button and the active list: "Blur, Makeup". */
export function activeGroups(s: EffectsSettings): string[] {
  const out: string[] = [];
  if (backgroundActive(s.background)) out.push('Background');
  if (touchUpActive(s.touchUp)) out.push('Touch up');
  if (makeupActive(s.makeup)) out.push('Makeup');
  if (lensesActive(s.lenses)) out.push('Lenses');
  if (lookActive(s.look)) out.push('Colour look');
  return out;
}

export const sameEffects = (a: EffectsSettings, b: EffectsSettings): boolean => JSON.stringify(cleanEffects(a)) === JSON.stringify(cleanEffects(b));

/* ------------------------------------------------------------------ */
/* Performance                                                         */
/* ------------------------------------------------------------------ */

export interface QualityLevel {
  name: Exclude<PerformanceMode, 'auto'>;
  /** Tallest picture processed; a bigger camera picture is drawn at this. */
  maxHeight: number;
  /**
   * Least time between looks for the face, ms. The person has none: every
   * picture sent with a background has its own outline.
   */
  faceEveryMs: number;
  /** Skin smoothing and glow at full quality, or a lighter version. */
  fullSkin: boolean;
}

export const QUALITY: Record<Exclude<PerformanceMode, 'auto'>, QualityLevel> = {
  high: { name: 'high', maxHeight: 1080, faceEveryMs: 0, fullSkin: true },
  balanced: { name: 'balanced', maxHeight: 720, faceEveryMs: 45, fullSkin: true },
  saver: { name: 'saver', maxHeight: 360, faceEveryMs: 100, fullSkin: false },
};

/**
 * What automatic mode is told a picture took. Taking long is not being late: a
 * camera in a dim room gives a picture every 67 ms, and a computer that needs
 * 40 misses none. With none missed it does not go down, and from the lightest
 * it tries the next one up. `missed`: the share of pictures that came while the
 * one before was still being worked on. (The Android app has the same rule.)
 */
export const lateness = (ms: number, missed: number, level: Exclude<PerformanceMode, 'auto'>): number =>
  missed < 0.1 ? Math.min(ms, level === 'saver' ? 20 : 33) : ms;

/**
 * Automatic mode: from how long frames take, step down quickly when they do
 * not fit, and up again only after a long steady stretch, so it does not
 * swing. The background stays protected at every level: only sizes and how
 * often the face and person are looked for change, never whether.
 */
export class AutoQuality {
  private slowSince: number | null = null;
  private fastSince: number | null = null;
  private failedUpAt = -Infinity;
  private steppedUpAt = -Infinity;
  constructor(public level: Exclude<PerformanceMode, 'auto'> = 'balanced') {}

  /** `ms`: a smoothed time to process one frame. Returns true when the level changed. */
  sample(ms: number, now: number): boolean {
    const order: Exclude<PerformanceMode, 'auto'>[] = ['saver', 'balanced', 'high'];
    const i = order.indexOf(this.level);
    // Slower than 30 pictures a second; and room to spare for the next level up.
    if (ms > 33) {
      this.fastSince = null;
      this.slowSince ??= now;
      if (now - this.slowSince >= 1500 && i > 0) {
        // Going back down soon after going up: do not try that again for a while.
        if (now - this.steppedUpAt < 15_000) this.failedUpAt = now;
        this.level = order[i - 1];
        this.slowSince = null;
        return true;
      }
    } else if (ms < (this.level === 'saver' ? 24 : 12)) {
      this.slowSince = null;
      this.fastSince ??= now;
      if (now - this.fastSince >= 10_000 && i < order.length - 1 && now - this.failedUpAt > 120_000) {
        this.level = order[i + 1];
        this.fastSince = null;
        this.steppedUpAt = now;
        return true;
      }
    } else {
      this.slowSince = null;
      this.fastSince = null;
    }
    return false;
  }
}
