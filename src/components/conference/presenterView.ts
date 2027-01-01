// src/components/conference/presenterView.ts
//
// Presenter View: a shared screen with its presenter's own camera beside it.
// The rules, kept apart from React and LiveKit so the browser tests run them
// as they are (tests/unit/presenter-view.spec.ts).
//
//   whose face     the camera of the very participant whose screen it is:
//                  same identity, source "camera", current publication. Never
//                  by name (two people may share one), place in the gallery or
//                  who is speaking.
//   which share    one at a time. The one being watched stays until it ends;
//                  among several, staff first, then who came in first, so
//                  every screen (a late joiner's too) picks the same one.
//   the gallery    someone who went back to the gallery during a share stays
//                  there, whoever speaks, also when that share drops and
//                  returns with a reconnect.
//   after a share  what was enlarged before it comes back, if still there.
//
// The layout is each viewer's own and never leaves their browser.

import { pinRoleOf } from './rolePins';

/* ------------------------------------------------------------------ */
/*  Which share, and what comes after it                               */
/* ------------------------------------------------------------------ */

/** A shared screen that may be shown on this screen. */
export interface ShareInfo {
  sid: string;
  identity: string;
  metadata?: string | null;
  /** When the presenter came in (ms); 0 when unknown. */
  joinedAt: number;
}

/** What is enlarged on this screen: a person's camera or a shared screen. */
export interface Pin {
  identity: string;
  source: 'camera' | 'screen_share';
  sid?: string;
}

const STAFF_RANK = { owner: 0, host: 1, moderator: 2 } as const;

/** Shares in the one order every screen agrees on. */
export function orderShares(shares: readonly ShareInfo[], ownerUserId?: string | null): ShareInfo[] {
  const rank = (s: ShareInfo) => {
    const role = pinRoleOf(s, ownerUserId);
    return role ? STAFF_RANK[role] : 3;
  };
  return [...shares].sort((a, b) => rank(a) - rank(b) || a.joinedAt - b.joinedAt || (a.identity < b.identity ? -1 : a.identity > b.identity ? 1 : 0) || (a.sid < b.sid ? -1 : 1));
}

/** How long a dropped share may take to come back and still be the same one. */
export const SAME_SHARE_MS = 20_000;
/** A share ending this soon after the stage let go of it was being watched until it ended. */
export const LET_GO_MS = 1_500;
/** The ended share's tile may clear the stage just after the next thing took it; no person is this quick. */
export const CLEARED_BY_TILE_MS = 400;

export interface StageMemory {
  /** The shares there were last time: sid → identity. */
  known: Map<string, string>;
  /** Presenters whose share ended while this viewer was not watching it: until when. */
  dismissed: Map<string, number>;
  /** What was enlarged before a share took its place. */
  before: Pin | null;
  /** The share enlarged until now or a moment ago, and since when it is not (null: it still is). */
  watched: { share: Pin; leftAt: number | null } | null;
  /** What took over from a share that ended, and when. */
  next: { move: StageMove; at: number } | null;
}

export const newStageMemory = (): StageMemory => ({ known: new Map(), dismissed: new Map(), before: null, watched: null, next: null });

export type StageMove = { to: 'stay' } | { to: 'share'; sid: string } | { to: 'pin'; pin: Pin } | { to: 'gallery' };

/**
 * What to enlarge now that the shares are these, `focus` being enlarged.
 * Updates `memory`. "stay" means leave this viewer's view alone.
 */
export function nextStage(
  memory: StageMemory,
  input: {
    shares: readonly ShareInfo[];
    focus: Pin | null;
    ownerUserId?: string | null;
    /** Whether a remembered camera can still be shown. */
    canShow: (pin: Pin) => boolean;
    now: number;
  },
): StageMove {
  const { shares, focus, ownerUserId, canShow, now } = input;
  const ordered = orderShares(shares, ownerUserId);
  const bySid = new Set(shares.map((s) => s.sid));
  const hadShares = memory.known.size > 0;
  const next = memory.next;
  if (next && !focus && now - next.at <= CLEARED_BY_TILE_MS) {
    memory.next = null;
    const { move } = next;
    const still = move.to === 'share' ? bySid.has(move.sid) : move.to === 'pin' && canShow(move.pin);
    if (still) {
      memory.known = new Map(shares.map((s) => [s.sid, s.identity]));
      return move;
    }
  }
  const takeOver = (move: StageMove): StageMove => {
    memory.next = move.to === 'gallery' ? null : { move, at: now };
    return move;
  };

  let watching = focus?.source === 'screen_share' ? focus : null;
  // LiveKit's tile lets go of a share the moment it stops arriving, a little
  // before the share leaves the list. An empty stage is "back to the gallery"
  // only if that share goes on; if it ends at once, it was still watched.
  if (watching) memory.watched = { share: watching, leftAt: null };
  else if (focus) memory.watched = null;
  else if (memory.watched) {
    memory.watched.leftAt ??= now;
    if (now - memory.watched.leftAt > LET_GO_MS) memory.watched = null;
    else if (!bySid.has(memory.watched.share.sid ?? '')) {
      watching = memory.watched.share;
      memory.watched = null;
    }
  }

  // Shares that ended while this viewer was looking at something else: if
  // the same person's comes straight back (a reconnect), it is not news.
  for (const [sid, identity] of memory.known) {
    if (!bySid.has(sid) && watching?.sid !== sid) memory.dismissed.set(identity, now + SAME_SHARE_MS);
  }
  for (const [identity, until] of memory.dismissed) if (until < now) memory.dismissed.delete(identity);
  const fresh = ordered.filter((s) => !memory.known.has(s.sid) && !memory.dismissed.has(s.identity));
  const continuing = shares.some((s) => memory.known.has(s.sid));
  memory.known = new Map(shares.map((s) => [s.sid, s.identity]));

  if (watching) {
    if (watching.sid && bySid.has(watching.sid)) return { to: 'stay' };
    // It ended. The same presenter's new one first (republished), then
    // another that is on, then what was here before.
    const ended = watching.identity;
    const other = ordered.find((s) => s.identity === ended) ?? ordered[0];
    if (other) return takeOver({ to: 'share', sid: other.sid });
    const before = memory.before;
    memory.before = null;
    return takeOver(before && canShow(before) ? { to: 'pin', pin: before } : { to: 'gallery' });
  }

  // Not watching a share: only the first new one takes the stage. While
  // others are already on, this viewer has chosen not to watch.
  if (fresh.length > 0 && !(hadShares && continuing)) {
    memory.before = focus;
    return { to: 'share', sid: fresh[0].sid };
  }
  return { to: 'stay' };
}

/* ------------------------------------------------------------------ */
/*  The presenter's own camera                                         */
/* ------------------------------------------------------------------ */

interface CameraPub {
  isMuted?: boolean;
  trackSid?: string;
}
interface CameraRef {
  participant: { identity: string };
  source: string;
  publication?: CameraPub;
}

/**
 * The camera to show beside this person's screen, or null when there is none
 * to show (off, hidden, not sent, or not permitted here): then the share has
 * the room. A camera that is on but not received yet counts: asking for it is
 * what brings it (bigMeetingSubscriptions.ts), not the other way round.
 */
export function presenterCamera<T extends CameraRef>(
  tracks: readonly T[],
  presenter: string | undefined,
  hidden: (identity: string) => boolean,
): T | null {
  if (!presenter || hidden(presenter)) return null;
  const cam = tracks.find((t) => t.participant.identity === presenter && t.source === 'camera' && !!t.publication);
  return cam && !cam.publication?.isMuted ? cam : null;
}

/* ------------------------------------------------------------------ */
/*  Layouts, each viewer's own                                         */
/* ------------------------------------------------------------------ */

export type PresenterLayout = 'side' | 'floating' | 'content' | 'focus';
export const PRESENTER_LAYOUTS: { id: PresenterLayout; label: string; hint: string }[] = [
  { id: 'side', label: 'Side by side', hint: 'The screen with the presenter beside it' },
  { id: 'floating', label: 'Floating camera', hint: 'The screen full size, the presenter in a small window you can move' },
  { id: 'focus', label: 'Presenter focus', hint: 'The presenter large, the screen small' },
  { id: 'content', label: 'Content only', hint: 'Just the screen' },
];

export type FloatShape = 'rectangle' | 'rounded' | 'circle';
export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

export interface FloatPlace {
  /** The tile's centre and width as parts of the stage (0–1), so it keeps its place at any size. */
  x: number;
  y: number;
  w: number;
  shape: FloatShape;
}

export interface PresenterPrefs {
  layout: PresenterLayout;
  /** The share's part of the width, side by side. */
  split: number;
  float: FloatPlace;
}

export const SPLIT_MIN = 0.55;
export const SPLIT_MAX = 0.85;
export const FLOAT_DEFAULT: FloatPlace = { x: 1, y: 1, w: 0.22, shape: 'rounded' };
export const PREFS_DEFAULT: PresenterPrefs = { layout: 'side', split: 0.78, float: FLOAT_DEFAULT };

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);

export function cleanPrefs(raw: unknown): PresenterPrefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as { layout?: unknown; split?: unknown; float?: unknown };
  const f = (r.float && typeof r.float === 'object' ? r.float : {}) as Partial<Record<keyof FloatPlace, unknown>>;
  return {
    layout: PRESENTER_LAYOUTS.some((l) => l.id === r.layout) ? (r.layout as PresenterLayout) : PREFS_DEFAULT.layout,
    split: clamp(num(r.split, PREFS_DEFAULT.split), SPLIT_MIN, SPLIT_MAX),
    float: {
      x: clamp(num(f.x, FLOAT_DEFAULT.x), 0, 1),
      y: clamp(num(f.y, FLOAT_DEFAULT.y), 0, 1),
      w: clamp(num(f.w, FLOAT_DEFAULT.w), 0.08, 0.6),
      shape: f.shape === 'rectangle' || f.shape === 'circle' ? f.shape : 'rounded',
    },
  };
}

const PREFS_KEY = 'nc:presenter-view';

export function loadPrefs(): PresenterPrefs {
  try {
    return cleanPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) || 'null'));
  } catch {
    return PREFS_DEFAULT;
  }
}

export function savePrefs(p: PresenterPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(p));
  } catch {
    /* full or private: the choice lasts for this visit */
  }
}

/* ------------------------------------------------------------------ */
/*  Where the floating camera is                                       */
/* ------------------------------------------------------------------ */

export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Size {
  left: number;
  top: number;
}

export const FLOAT_MARGIN = 12;
const FLOAT_MIN_W = 96;
/** Let go this near a corner and it goes into it. */
export const SNAP_PX = 72;

/** The tile's box in the stage: always wholly inside it, whatever the stage's size. */
export function floatRect(p: FloatPlace, stage: Size): Rect {
  const ratio = p.shape === 'circle' ? 1 : 16 / 9;
  const roomW = Math.max(0, stage.width - 2 * FLOAT_MARGIN);
  const roomH = Math.max(0, stage.height - 2 * FLOAT_MARGIN);
  const width = Math.min(Math.max(p.w * stage.width, FLOAT_MIN_W), roomW, roomH * ratio);
  const height = width / ratio;
  return {
    width,
    height,
    left: clamp(p.x * stage.width - width / 2, FLOAT_MARGIN, FLOAT_MARGIN + Math.max(0, roomW - width)),
    top: clamp(p.y * stage.height - height / 2, FLOAT_MARGIN, FLOAT_MARGIN + Math.max(0, roomH - height)),
  };
}

/** The place for a tile put at this left/top. */
export function placeAt(p: FloatPlace, stage: Size, left: number, top: number): FloatPlace {
  const r = floatRect(p, stage);
  if (!stage.width || !stage.height) return p;
  return {
    ...p,
    x: clamp((left + r.width / 2) / stage.width, 0, 1),
    y: clamp((top + r.height / 2) / stage.height, 0, 1),
  };
}

export const CORNERS: Record<Corner, { x: number; y: number; label: string }> = {
  'top-left': { x: 0, y: 0, label: 'Top left' },
  'top-right': { x: 1, y: 0, label: 'Top right' },
  'bottom-left': { x: 0, y: 1, label: 'Bottom left' },
  'bottom-right': { x: 1, y: 1, label: 'Bottom right' },
};

/** Into the corner it was let go near, else where it is. */
export function snapToCorner(p: FloatPlace, stage: Size): FloatPlace {
  const r = floatRect(p, stage);
  for (const c of Object.values(CORNERS)) {
    const at = floatRect({ ...p, x: c.x, y: c.y }, stage);
    if (Math.hypot(at.left - r.left, at.top - r.top) <= SNAP_PX) return { ...p, x: c.x, y: c.y };
  }
  return p;
}

/** Moving and resizing from the keyboard: the new place, or null for a key that is not ours. */
export function floatKey(p: FloatPlace, stage: Size, key: string): FloatPlace | null {
  const r = floatRect(p, stage);
  const step = 24;
  if (key === 'ArrowLeft') return placeAt(p, stage, r.left - step, r.top);
  if (key === 'ArrowRight') return placeAt(p, stage, r.left + step, r.top);
  if (key === 'ArrowUp') return placeAt(p, stage, r.left, r.top - step);
  if (key === 'ArrowDown') return placeAt(p, stage, r.left, r.top + step);
  if (key === '+' || key === '=') return { ...p, w: clamp(r.width / (stage.width || 1) + 0.03, 0.08, 0.6) };
  if (key === '-' || key === '_') return { ...p, w: clamp(r.width / (stage.width || 1) - 0.03, 0.08, 0.6) };
  if (key === 'Home') return { ...FLOAT_DEFAULT, shape: p.shape };
  return null;
}
