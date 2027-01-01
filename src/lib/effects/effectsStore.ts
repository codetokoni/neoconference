// src/lib/effects/effectsStore.ts
//
// What Video Effects remembers, all in this browser:
//
//   the background            always, as before; for every meeting
//   uploaded pictures         for the meeting they were uploaded in, as before
//   touch up, makeup, lenses, colour looks
//                             only for this visit, unless "Keep this look" is on
//   my looks, favourites, recently used, performance
//
// What was saved before Video Effects (nc:background-mode and
// nc:bg-custom-image:<meeting>) is read, kept, and still written, so nobody
// loses a background and going back a version finds it.

import { backgroundActive, BACKGROUND_PRESETS, cleanBackground, cleanEffects, EFFECTS_OFF, type Background, type EffectsSettings, type PerformanceMode } from './settings';

const OLD_MODE = 'nc:background-mode';
const OLD_PICTURE = 'nc:bg-custom-image:';
const OLD_PRESETS = ['office', 'library', 'gradient'];
const CHOSEN = 'nc:effects';
const KEEP = 'nc:effects-keep';
const LOOKS = 'nc:effects-looks';
const FAVOURITES = 'nc:effects-favourites';
const RECENT = 'nc:effects-recent';
const PERFORMANCE = 'nc:effects-performance';

/** The picture saved before there could be several. */
export const OLD_ID = 'saved';

type Where = 'localStorage' | 'sessionStorage';
function read(where: Where, key: string): unknown {
  try {
    const v = window[where].getItem(key);
    return v ? JSON.parse(v) : null;
  } catch {
    return null;
  }
}
/** False when the browser would not keep it (full, or storage is off). */
function write(where: Where, key: string, value: unknown): boolean {
  try {
    if (value === null) window[where].removeItem(key);
    else window[where].setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
const oldPicture = (slug: string): string | null => {
  try {
    return localStorage.getItem(OLD_PICTURE + slug);
  } catch {
    return null;
  }
};

/* ---- what is chosen ---- */

function oldBackground(slug: string): Background {
  const raw = read('localStorage', OLD_MODE) as { type?: string; key?: string } | null;
  if (raw?.type === 'custom') return oldPicture(slug) ? { type: 'custom', id: OLD_ID, fit: 'cover' } : { type: 'none' };
  if (raw?.type === 'blur') return { type: 'blur', amount: 55 };
  return cleanBackground(raw);
}

/** The look to join `slug` with. */
export function loadEffects(slug: string): EffectsSettings {
  if (typeof window === 'undefined') return EFFECTS_OFF;
  const kept = read('localStorage', CHOSEN) as { settings?: unknown; room?: string } | null;
  const visit = read('sessionStorage', CHOSEN) as { settings?: unknown; room?: string } | null;
  const latest = visit ?? kept;
  const s = cleanEffects(visit?.settings ?? (keepsLook() ? kept?.settings : null) ?? null);
  // An uploaded picture belongs to one meeting; the old key says what to use in another.
  let background = latest ? cleanEffects(latest.settings).background : oldBackground(slug);
  if (background.type === 'custom' && latest?.room !== slug) background = oldBackground(slug).type === 'custom' ? oldBackground(slug) : { type: 'none' };
  return { ...s, background };
}

/** Returns false when it could not be kept for next time. */
export function saveEffects(s: EffectsSettings, slug: string): boolean {
  if (typeof window === 'undefined') return false;
  const value = { settings: s, room: slug };
  write('sessionStorage', CHOSEN, value);
  const ok = write('localStorage', CHOSEN, keepsLook() ? value : { settings: { ...EFFECTS_OFF, background: s.background }, room: slug });
  const b = s.background;
  const old = b.type === 'blur' && backgroundActive(b) ? { type: 'blur' } : b.type === 'preset' && OLD_PRESETS.includes(b.key) ? b : b.type === 'custom' && b.id === OLD_ID ? { type: 'custom' } : { type: 'none' };
  write('localStorage', OLD_MODE, old);
  return ok;
}

export const keepsLook = (): boolean => typeof window !== 'undefined' && read('localStorage', KEEP) === true;
export function setKeepsLook(on: boolean, now: EffectsSettings, slug: string): void {
  write('localStorage', KEEP, on ? true : null);
  saveEffects(now, slug);
}

export function loadPerformance(): PerformanceMode {
  const v = typeof window === 'undefined' ? null : read('localStorage', PERFORMANCE);
  return v === 'high' || v === 'balanced' || v === 'saver' ? v : 'auto';
}
export const savePerformance = (m: PerformanceMode): boolean => write('localStorage', PERFORMANCE, m === 'auto' ? null : m);

/* ---- my looks ---- */

export interface MyLook {
  id: string;
  name: string;
  settings: EffectsSettings;
}
export const MAX_LOOKS = 20;
export const LOOK_NAMES = ['My Professional Look', 'Sunday Service', 'Business Meeting', 'Presentation Mode', 'Casual Meeting'];

export function loadLooks(): MyLook[] {
  const raw = typeof window === 'undefined' ? null : read('localStorage', LOOKS);
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l) => l && typeof l.id === 'string' && typeof l.name === 'string')
    .slice(0, MAX_LOOKS)
    .map((l) => ({ id: l.id, name: l.name.slice(0, 40), settings: cleanEffects(l.settings) }));
}

/** Saves (or replaces the one of the same name). Null when it could not be kept. */
export function saveLook(name: string, settings: EffectsSettings): MyLook[] | null {
  const clean = name.trim().slice(0, 40);
  if (!clean) return null;
  const now = loadLooks();
  const same = now.find((l) => l.name.toLowerCase() === clean.toLowerCase());
  const look = { id: same?.id ?? `look-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`, name: clean, settings: cleanEffects(settings) };
  const next = same ? now.map((l) => (l === same ? look : l)) : [...now, look];
  if (next.length > MAX_LOOKS) return null;
  return write('localStorage', LOOKS, next) ? next : null;
}
export function deleteLook(id: string): MyLook[] {
  const next = loadLooks().filter((l) => l.id !== id);
  write('localStorage', LOOKS, next);
  return next;
}

/* ---- favourites and recently used: "lens:crown", "bg:office", "look:warm" ---- */

const ids = (key: string): string[] => {
  const raw = typeof window === 'undefined' ? null : read('localStorage', key);
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
};
export const loadFavourites = (): string[] => ids(FAVOURITES);
export function toggleFavourite(id: string): string[] {
  const now = loadFavourites();
  const next = now.includes(id) ? now.filter((x) => x !== id) : [id, ...now].slice(0, 40);
  write('localStorage', FAVOURITES, next);
  return next;
}
export const loadRecent = (): string[] => ids(RECENT);
/** What a look uses goes to the front of the recent list, newest first. */
export function noteRecent(s: EffectsSettings): string[] {
  const used = [
    s.background.type === 'preset' && `bg:${s.background.key}`,
    ...Object.values(s.lenses).map((l) => l && `lens:${l}`),
    s.look.id !== 'original' && s.look.amount > 0 && `look:${s.look.id}`,
  ].filter((x): x is string => !!x);
  const next = [...used, ...loadRecent().filter((x) => !used.includes(x))].slice(0, 8);
  write('localStorage', RECENT, next);
  return next;
}

/* ------------------------------------------------------------------ */
/* Uploaded pictures                                                    */
/* ------------------------------------------------------------------ */

export interface SavedPicture {
  id: string;
  room: string;
  name: string;
  width: number;
  height: number;
  /** A picture file, or the old saved one as text. */
  blob: Blob;
  at: number;
}

export const MAX_PICTURES = 12;
export const PICTURE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_FILE_MB = 15;
const MIN_W = 320;
const MIN_H = 180;
const MAX_SIDE = 12_000;

/** Why a file cannot be used, in the words shown; null when it can. */
export function pictureProblem(file: { type: string; size: number }, size?: { width: number; height: number }): string | null {
  if (!PICTURE_TYPES.includes(file.type)) return 'Choose a JPG, PNG or WebP picture.';
  if (file.size > MAX_FILE_MB * 1024 * 1024) return `That picture is over ${MAX_FILE_MB} MB. Choose a smaller one.`;
  if (size && (size.width < MIN_W || size.height < MIN_H)) return `That picture is too small. It needs to be at least ${MIN_W} × ${MIN_H}.`;
  if (size && Math.max(size.width, size.height) > MAX_SIDE) return 'That picture is too large to open here. Choose a smaller one.';
  return null;
}

let db: Promise<IDBDatabase> | null = null;
/** Pictures the browser would not keep: here until the page is closed. */
const onlyNow = new Map<string, SavedPicture>();

function open(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('nc-effects', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('pictures', { keyPath: 'id' }).createIndex('room', 'room');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.onblocked = () => reject(new Error('blocked'));
  }).catch((e) => {
    db = null;
    throw e;
  });
  return db;
}
async function inStore<T>(mode: IDBTransactionMode, ask: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction('pictures', mode);
    const r = ask(t.objectStore('pictures'));
    // Kept only once the whole step is: a full disk fails here, not on the request.
    t.oncomplete = () => resolve(r.result);
    t.onerror = t.onabort = () => reject(t.error ?? r.error);
  });
}

async function oldAsPicture(slug: string): Promise<SavedPicture | null> {
  const url = oldPicture(slug);
  if (!url) return null;
  try {
    const blob = await (await fetch(url)).blob();
    return { id: OLD_ID, room: slug, name: 'Saved picture', width: 0, height: 0, blob, at: 0 };
  } catch {
    return null;
  }
}

export async function listPictures(slug: string): Promise<SavedPicture[]> {
  const old = await oldAsPicture(slug);
  const kept = await inStore('readonly', (s) => s.index('room').getAll(slug) as IDBRequest<SavedPicture[]>).catch(() => [] as SavedPicture[]);
  const now = Array.from(onlyNow.values()).filter((p) => p.room === slug);
  return [...(old ? [old] : []), ...[...kept, ...now].sort((a, b) => a.at - b.at)];
}

export async function getPicture(id: string, slug: string): Promise<SavedPicture | null> {
  if (id === OLD_ID) return oldAsPicture(slug);
  const p = onlyNow.get(id) ?? (await inStore('readonly', (s) => s.get(id) as IDBRequest<SavedPicture | undefined>).catch(() => undefined));
  // Another meeting's picture is never shown in this one.
  return p && p.room === slug ? p : null;
}

export async function deletePicture(id: string, slug: string): Promise<void> {
  if (id === OLD_ID) {
    try {
      localStorage.removeItem(OLD_PICTURE + slug);
    } catch {
      /* storage is off: there was nothing */
    }
    return;
  }
  onlyNow.delete(id);
  await inStore('readwrite', (s) => s.delete(id)).catch(() => {});
}

export type AddResult = { ok: true; picture: SavedPicture; kept: boolean } | { ok: false; message: string };

/** Checks a chosen file, makes it a sensible size and keeps it for this meeting. */
export async function addPicture(file: File, slug: string): Promise<AddResult> {
  const wrong = pictureProblem(file);
  if (wrong) return { ok: false, message: wrong };
  if ((await listPictures(slug)).length >= MAX_PICTURES) return { ok: false, message: `You can keep ${MAX_PICTURES} pictures for a meeting. Delete one first.` };
  let img: ImageBitmap;
  try {
    img = await createImageBitmap(file);
  } catch {
    return { ok: false, message: 'That file could not be opened as a picture.' };
  }
  const small = pictureProblem(file, img);
  if (small) {
    img.close();
    return { ok: false, message: small };
  }
  const k = Math.min(1, 1920 / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * k);
  c.height = Math.round(img.height * k);
  const x = c.getContext('2d')!;
  // Behind a logo with a see-through background.
  x.fillStyle = '#ffffff';
  x.fillRect(0, 0, c.width, c.height);
  x.drawImage(img, 0, 0, c.width, c.height);
  img.close();
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/jpeg', 0.9));
  if (!blob) return { ok: false, message: 'That file could not be opened as a picture.' };
  const picture: SavedPicture = {
    id: `pic-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    room: slug,
    name: file.name.replace(/\.[^.]*$/, '').slice(0, 40) || 'Picture',
    width: c.width,
    height: c.height,
    blob,
    at: Date.now(),
  };
  try {
    await inStore('readwrite', (s) => s.put(picture));
    return { ok: true, picture, kept: true };
  } catch {
    onlyNow.set(picture.id, picture);
    return { ok: true, picture, kept: false };
  }
}

export const KNOWN_PRESETS = BACKGROUND_PRESETS.map((p) => p.key);
