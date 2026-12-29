'use client';

// Video Effects: one panel for everything that changes how the camera looks,
// on the join screen and in the meeting. Beside the meeting on a computer,
// from the bottom on a phone.
//
// What is chosen here is a draft, drawn only on this person's own preview.
// "Apply" uses it for the camera; closing any other way forgets it. Opening
// the panel never turns a camera on, and applying on the join screen (or with
// the camera off) only keeps the look for when it is on.

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Ban, Star, Trash2, Upload, X } from 'lucide-react';
import { videoEffects } from '@/lib/effects/controller';
import {
  addPicture,
  deleteLook,
  deletePicture,
  keepsLook,
  listPictures,
  loadFavourites,
  loadLooks,
  loadRecent,
  LOOK_NAMES,
  MAX_LOOKS,
  PICTURE_TYPES,
  saveLook,
  setKeepsLook,
  toggleFavourite,
  type MyLook,
  type SavedPicture,
} from '@/lib/effects/effectsStore';
import {
  activeGroups,
  BACKGROUND_PRESETS,
  backgroundActive,
  BLUR_LEVELS,
  COLOUR_BACKGROUNDS,
  EFFECTS_OFF,
  effectNeeds,
  LENSES,
  LENSES_OFF,
  LOOKS,
  MAKEUP_OFF,
  MAKEUP_PRESETS,
  sameEffects,
  SHADES,
  TOUCH_UP_OFF,
  TOUCH_UP_PRESETS,
  type Background,
  type EffectsSettings,
  type LensCategory,
  type Makeup,
  type PerformanceMode,
  type ShadedKey,
  type TouchUp,
} from '@/lib/effects/settings';
import { BlobThumb, LensThumb, LookThumb, PresetThumb } from './EffectThumbs';
import { useEffectsPreview, useVideoEffects } from './useEffectsPreview';
import './video-effects.css';

type Tab = 'looks' | 'background' | 'touch' | 'makeup' | 'lenses' | 'colour';
const TABS: { id: Tab; label: string }[] = [
  { id: 'background', label: 'Background' },
  { id: 'touch', label: 'Touch up' },
  { id: 'makeup', label: 'Makeup' },
  { id: 'lenses', label: 'Lenses' },
  { id: 'colour', label: 'Colour' },
  { id: 'looks', label: 'My looks' },
];
const TOUCH: { key: keyof TouchUp; label: string; hint?: string }[] = [
  { key: 'smooth', label: 'Skin smoothing', hint: 'Keeps the texture of your skin' },
  { key: 'blemish', label: 'Blemishes' },
  { key: 'light', label: 'Face light' },
  { key: 'underEye', label: 'Under the eyes' },
  { key: 'glow', label: 'Soft glow' },
  { key: 'lowLight', label: 'Low light' },
  { key: 'sharpness', label: 'Sharpness' },
  { key: 'exposure', label: 'Brightness' },
  { key: 'temperature', label: 'Cooler or warmer' },
];
const SHADED: { key: ShadedKey; label: string }[] = [
  { key: 'lipstick', label: 'Lipstick' },
  { key: 'blush', label: 'Blush' },
  { key: 'eyeshadow', label: 'Eyeshadow' },
  { key: 'eyeliner', label: 'Eyeliner' },
];
const PLAIN: { key: 'gloss' | 'brows' | 'foundation' | 'highlighter'; label: string }[] = [
  { key: 'gloss', label: 'Lip gloss' },
  { key: 'brows', label: 'Eyebrows' },
  { key: 'foundation', label: 'Foundation' },
  { key: 'highlighter', label: 'Highlighter' },
];
const CATEGORIES: { id: LensCategory; label: string }[] = [
  { id: 'professional', label: 'Professional' },
  { id: 'lifestyle', label: 'Lifestyle' },
  { id: 'fun', label: 'Fun' },
  { id: 'celebration', label: 'Celebration' },
];
const MODES: { id: PerformanceMode; label: string }[] = [
  { id: 'auto', label: 'Automatic' },
  { id: 'high', label: 'High quality (up to 1080p)' },
  { id: 'balanced', label: 'Balanced (up to 720p)' },
  { id: 'saver', label: 'Power saving' },
];
const LEVEL_WORDS = { high: 'high quality', balanced: 'balanced', saver: 'power saving' } as const;
const COLOUR_NAMES: Record<string, string> = { '#0b1d2a': 'Midnight', '#f4f6f8': 'White', '#0e7490': 'Teal', '#1d4d3a': 'Forest', '#4c1d5f': 'Purple', '#7f1d1d': 'Wine', '#00b140': 'Green screen' };

/** On top of whatever fills the screen: only the full-screen element shows then. */
export function useTopLayer(): HTMLElement | null {
  const [at, setAt] = useState<HTMLElement | null>(null);
  useEffect(() => {
    const look = () => {
      const f = document.fullscreenElement as HTMLElement | null;
      setAt(f && f.tagName !== 'VIDEO' ? f : document.body);
    };
    look();
    document.addEventListener('fullscreenchange', look);
    return () => document.removeEventListener('fullscreenchange', look);
  }, []);
  return at;
}

function Slider({ label, hint, value, onChange, middle }: { label: string; hint?: string; value: number; onChange: (v: number) => void; middle?: boolean }) {
  const id = useId();
  return (
    <div className="neo-fx-slider">
      <label htmlFor={id}>
        {label}
        {hint ? <small>{hint}</small> : null}
      </label>
      <output htmlFor={id}>{middle ? (value > 50 ? `+${value - 50}` : value - 50) : value}</output>
      <input id={id} type="range" min={0} max={100} value={value} data-middle={middle || undefined} style={{ ['--v' as string]: `${value}%` }} onChange={(e) => onChange(Number(e.target.value))} />
    </div>
  );
}

function Tile({ label, on, onClick, children, star, onStar, onDelete, shape }: { label: string; on?: boolean; onClick: () => void; children?: ReactNode; star?: boolean; onStar?: () => void; onDelete?: () => void; shape?: 'square' }) {
  return (
    <div className="neo-fx-tile" data-on={on ? 'true' : 'false'} data-shape={shape}>
      <button type="button" className="neo-fx-tile-main" aria-pressed={!!on} aria-label={label} onClick={onClick}>
        <span className="neo-fx-tile-art">{children}</span>
        <span className="neo-fx-tile-label">{label}</span>
      </button>
      {onStar ? (
        <button type="button" className="neo-fx-tile-star" aria-pressed={!!star} aria-label={star ? `Remove ${label} from favourites` : `Add ${label} to favourites`} onClick={onStar}>
          <Star aria-hidden width={14} height={14} fill={star ? 'currentColor' : 'none'} />
        </button>
      ) : null}
      {onDelete ? (
        <button type="button" className="neo-fx-tile-star" aria-label={`Delete ${label}`} onClick={onDelete}>
          <Trash2 aria-hidden width={14} height={14} />
        </button>
      ) : null}
    </div>
  );
}

export interface VideoEffectsPanelProps {
  open: boolean;
  onClose: () => void;
  /** Uploaded pictures are kept for this meeting. */
  slug: string;
  /** The camera now on, before any effect; null while it is off. */
  camera: MediaStreamTrack | null;
  /** The camera chosen, for a preview while it is off. */
  deviceId?: string;
  /** This person's whole screen is shared, so this panel can be seen. */
  wholeScreenShared?: boolean;
  onShareLess?: () => void;
}

export default function VideoEffectsPanel(p: VideoEffectsPanelProps) {
  const top = useTopLayer();
  const [draft, setDraft] = useState<EffectsSettings>(EFFECTS_OFF);
  // The draft is kept here, above the part that is drawn again when the
  // screen goes full. Each opening starts from what is used now.
  const was = useRef(false);
  if (p.open !== was.current) {
    was.current = p.open;
    if (p.open) setDraft(videoEffects.getState().applied);
  }
  if (!p.open || !top) return null;
  return createPortal(<Panel {...p} draft={draft} setDraft={setDraft} />, top);
}

function Panel({ onClose, slug, camera, deviceId, wholeScreenShared, onShareLess, draft, setDraft }: VideoEffectsPanelProps & { draft: EffectsSettings; setDraft: (f: EffectsSettings | ((s: EffectsSettings) => EffectsSettings)) => void }) {
  const { applied, mode } = useVideoEffects();
  const [tab, setTab] = useState<Tab>('background');
  const [canvas, setCanvas] = useState<HTMLCanvasElement | null>(null);
  const [mine, setMine] = useState<MediaStreamTrack | null>(null);
  const [comparing, setComparing] = useState(false);
  const [say, setSay] = useState('');
  const [pictures, setPictures] = useState<SavedPicture[]>([]);
  const [favourites, setFavourites] = useState<string[]>([]);
  const [recent, setRecent] = useState<string[]>([]);
  const [looks, setLooks] = useState<MyLook[]>([]);
  const [name, setName] = useState('');
  const [keep, setKeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const { status, retry } = useEffectsPreview(canvas, camera ?? mine, comparing ? EFFECTS_OFF : draft);

  useEffect(() => {
    let on = true;
    setFavourites(loadFavourites());
    setRecent(loadRecent());
    setLooks(loadLooks());
    setKeep(keepsLook());
    void listPictures(slug).then((l) => on && setPictures(l));
    return () => {
      on = false;
    };
  }, [slug]);

  // Focus goes in on opening and back on closing. The meeting beside it stays
  // usable, so it is not held in.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    const el = root.current;
    el?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close.current();
    };
    el?.addEventListener('keydown', onKey);
    return () => {
      el?.removeEventListener('keydown', onKey);
      if (from?.isConnected && from.getClientRects().length) from.focus();
    };
  }, []);

  // A camera opened only for this preview ends with it, and gives way to the real one.
  useEffect(() => {
    if (camera) setMine(null);
  }, [camera]);
  useEffect(() => () => mine?.stop(), [mine]);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const previewMine = async () => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, ...(deviceId ? { deviceId: { ideal: deviceId } } : { facingMode: 'user' }) } });
      const t = s.getVideoTracks()[0];
      if (alive.current) setMine(t);
      else t.stop();
    } catch {
      setSay('Your camera could not be opened. Check that this site may use it.');
    }
  };

  const set = useCallback((c: Partial<EffectsSettings>) => setDraft((s) => ({ ...s, ...c })), [setDraft]);
  const touch = (c: Partial<TouchUp>) => setDraft((s) => ({ ...s, touchUp: { ...s.touchUp, ...c } }));
  const makeup = (c: Partial<Makeup>) => setDraft((s) => ({ ...s, makeup: { ...s.makeup, ...c } }));
  const back = (b: Background) => set({ background: b });
  const lens = (id: string) => {
    const l = LENSES.find((x) => x.id === id);
    if (l) setDraft((s) => ({ ...s, lenses: { ...s.lenses, [l.slot]: s.lenses[l.slot] === id ? null : id } }));
  };
  const look = (id: string) => setDraft((s) => ({ ...s, look: { id, amount: s.look.id === 'original' ? 100 : s.look.amount } }));
  const star = (id: string) => setFavourites(toggleFavourite(id));

  const apply = async () => {
    setBusy(true);
    try {
      const kept = await videoEffects.apply(draft);
      if (kept) return onClose();
      setSay('Used now. This browser could not keep it for next time.');
    } catch (e) {
      console.warn('[effects] apply:', e);
      setSay('That could not be put on your camera. Try again, or turn your camera off and on.');
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  const upload = async (f: File | undefined) => {
    if (!f) return;
    const r = await addPicture(f, slug);
    if (!alive.current) return;
    if (!r.ok) return setSay(r.message);
    setPictures(await listPictures(slug));
    back({ type: 'custom', id: r.picture.id, fit: 'cover' });
    setSay(r.kept ? '' : 'This browser would not keep the picture, so it is here only until you close the page.');
  };
  const removePicture = async (id: string) => {
    await deletePicture(id, slug);
    if (!alive.current) return;
    setPictures(await listPictures(slug));
    setDraft((s) => (s.background.type === 'custom' && s.background.id === id ? { ...s, background: { type: 'none' } } : s));
    // Deleted means gone from the camera too, but never to the bare room behind it.
    const now = videoEffects.getState().applied;
    if (now.background.type === 'custom' && now.background.id === id) {
      await videoEffects.apply({ ...now, background: { type: 'blur', amount: BLUR_LEVELS.strong } });
      setSay('That picture was your background. Your background is now blurred.');
    }
  };

  const saveMine = () => {
    const next = saveLook(name, draft);
    if (!next) return setSay(name.trim() ? (looks.length >= MAX_LOOKS ? `You can keep ${MAX_LOOKS} looks. Delete one first.` : 'This browser could not keep the look.') : 'Give the look a name first.');
    setLooks(next);
    setName('');
    setSay('Look saved.');
  };

  const bg = draft.background;
  const needs = effectNeeds(draft);
  const groups = activeGroups(draft);
  const chosen = (id: string): boolean => {
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    if (kind === 'bg') return bg.type === 'preset' && bg.key === key;
    if (kind === 'lens') return Object.values(draft.lenses).includes(key);
    return draft.look.id === key;
  };
  /** One tile for a "lens:crown", "bg:office" or "look:warm", wherever it is shown. */
  const tile = (id: string) => {
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    const common = { on: chosen(id), star: favourites.includes(id), onStar: () => star(id) };
    if (kind === 'bg') {
      const b = BACKGROUND_PRESETS.find((x) => x.key === key);
      return b ? (
        <Tile key={id} label={b.label} onClick={() => back({ type: 'preset', key })} {...common}>
          <PresetThumb id={key} />
        </Tile>
      ) : null;
    }
    if (kind === 'lens') {
      const l = LENSES.find((x) => x.id === key);
      return l ? (
        <Tile key={id} label={l.label} shape="square" onClick={() => lens(key)} {...common}>
          <LensThumb id={key} />
        </Tile>
      ) : null;
    }
    const l = LOOKS.find((x) => x.id === key);
    return l ? (
      <Tile key={id} label={l.label} onClick={() => look(key)} {...common}>
        <LookThumb id={key} />
      </Tile>
    ) : null;
  };

  const tabKeys = (e: ReactKeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = TABS[(TABS.findIndex((t) => t.id === tab) + step + TABS.length) % TABS.length].id;
    setTab(next);
    root.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus();
  };
  const activeIn: Record<Tab, boolean> = {
    background: groups.includes('Background'),
    touch: groups.includes('Touch up'),
    makeup: groups.includes('Makeup'),
    lenses: groups.includes('Lenses'),
    colour: groups.includes('Colour look'),
    looks: false,
  };

  const seeing = camera ?? mine;
  const trouble = !seeing || !status ? null : !status.supported ? 'unsupported' : status.person === 'failed' ? 'person' : status.face === 'failed' ? 'face' : status.picture === 'failed' ? 'picture' : null;
  const loading = !!seeing && !trouble && ((needs.person && status?.person !== 'ready') || (needs.face && status?.face !== 'ready') || status?.picture === 'loading');

  return (
    <div className="neo-fx" role="dialog" aria-modal="false" aria-labelledby={titleId} ref={root} tabIndex={-1} data-neo-effects="">
      <header className="neo-fx-head">
        <h2 id={titleId}>Video effects</h2>
        <button type="button" className="neo-fx-icon" aria-label="Close without applying" onClick={onClose}>
          <X aria-hidden width={18} height={18} />
        </button>
      </header>

      {wholeScreenShared ? (
        <div className="neo-fx-warn" role="alert">
          <p>You are sharing your whole screen, so people can see this preview.</p>
          {onShareLess ? (
            <button type="button" onClick={onShareLess}>
              Share a window or tab instead
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="neo-fx-preview">
        {seeing ? (
          <>
            <canvas ref={setCanvas} aria-label="Your preview. Only you see it." role="img" />
            <span className="neo-fx-private">Only you see this</span>
            <button
              type="button"
              className="neo-fx-compare"
              aria-pressed={comparing}
              onPointerDown={() => setComparing(true)}
              onPointerUp={() => setComparing(false)}
              onPointerLeave={() => setComparing(false)}
              onPointerCancel={() => setComparing(false)}
              onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && !e.repeat && setComparing(true)}
              onKeyUp={() => setComparing(false)}
              onBlur={() => setComparing(false)}
            >
              {comparing ? 'Before' : 'Hold to compare'}
            </button>
            {loading ? <span className="neo-fx-loading">Getting effects ready…</span> : null}
          </>
        ) : (
          <div className="neo-fx-off">
            <p>Your camera is off. Applying a look does not turn it on.</p>
            <button type="button" onClick={() => void previewMine()}>
              Preview with my camera
            </button>
            <small>Only you will see it.</small>
          </div>
        )}
      </div>

      {trouble ? (
        <div className="neo-fx-warn" role="alert">
          <p>
            {trouble === 'unsupported'
              ? 'This browser cannot draw effects. With a background on, people would see a plain card instead of you.'
              : trouble === 'person'
                ? 'You could not be separated from your background, so only the background is shown.'
                : trouble === 'face'
                  ? 'Your face could not be followed. Touch up, makeup and lenses are left out for now.'
                  : 'That background picture could not be opened. A plain colour is used instead.'}
          </p>
          <button type="button" onClick={retry}>
            Try again
          </button>
        </div>
      ) : null}

      <div className="neo-fx-tabs" role="tablist" aria-label="Kinds of effect" onKeyDown={tabKeys}>
        {TABS.map((t) => (
          <button key={t.id} type="button" role="tab" data-tab={t.id} id={`${titleId}-${t.id}`} aria-selected={tab === t.id} aria-controls={`${titleId}-body`} tabIndex={tab === t.id ? 0 : -1} onClick={() => setTab(t.id)}>
            {t.label}
            {activeIn[t.id] ? <span className="neo-fx-dot" role="img" aria-label="(on)" /> : null}
          </button>
        ))}
      </div>

      <div className="neo-fx-body" role="tabpanel" id={`${titleId}-body`} aria-labelledby={`${titleId}-${tab}`}>
        {tab === 'background' ? (
          <>
            <div className="neo-fx-grid">
              <Tile label="None" on={bg.type === 'none'} onClick={() => back({ type: 'none' })}>
                <Ban aria-hidden width={22} height={22} />
              </Tile>
              {(['light', 'medium', 'strong'] as const).map((l) => (
                <Tile key={l} label={`${l[0].toUpperCase()}${l.slice(1)} blur`} on={bg.type === 'blur' && bg.amount === BLUR_LEVELS[l]} onClick={() => back({ type: 'blur', amount: BLUR_LEVELS[l] })}>
                  <span className="neo-fx-blur" data-level={l}>
                    <PresetThumb id="lounge" />
                  </span>
                </Tile>
              ))}
            </div>
            {bg.type === 'blur' ? <Slider label="Blur" value={bg.amount} onChange={(amount) => back({ type: 'blur', amount })} /> : null}
            <h3>Places</h3>
            <div className="neo-fx-grid">{BACKGROUND_PRESETS.map((b) => tile(`bg:${b.key}`))}</div>
            <h3>Your pictures</h3>
            <p className="neo-fx-note">Kept in this browser for this meeting. Your organisation&apos;s branded picture goes here.</p>
            <div className="neo-fx-grid">
              {pictures.map((x) => (
                <Tile key={x.id} label={x.name} on={bg.type === 'custom' && bg.id === x.id} onClick={() => back({ type: 'custom', id: x.id, fit: bg.type === 'custom' ? bg.fit : 'cover' })} onDelete={() => void removePicture(x.id)}>
                  <BlobThumb blob={x.blob} />
                </Tile>
              ))}
              <Tile label="Add picture" onClick={() => file.current?.click()}>
                <Upload aria-hidden width={22} height={22} />
              </Tile>
            </div>
            <input
              ref={file}
              type="file"
              hidden
              accept={PICTURE_TYPES.join(',')}
              data-neo-effects-file=""
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                void upload(f);
              }}
            />
            {bg.type === 'custom' ? (
              <>
                <div className="neo-fx-choice" role="group" aria-label="How the picture fits">
                  <button type="button" aria-pressed={bg.fit === 'cover'} onClick={() => back({ ...bg, fit: 'cover' })}>
                    Fill the frame
                  </button>
                  <button type="button" aria-pressed={bg.fit === 'contain'} onClick={() => back({ ...bg, fit: 'contain' })}>
                    Show all of it
                  </button>
                </div>
                <p className="neo-fx-note">Your preview is mirrored. Other people see words the right way round.</p>
              </>
            ) : null}
            <h3>Plain colour</h3>
            <div className="neo-fx-swatches">
              {COLOUR_BACKGROUNDS.map((c) => (
                <button key={c} type="button" style={{ background: c }} aria-label={COLOUR_NAMES[c] ?? c} title={COLOUR_NAMES[c]} aria-pressed={bg.type === 'colour' && bg.colour === c} onClick={() => back({ type: 'colour', colour: c })} />
              ))}
              <label className="neo-fx-anycolour">
                Other
                <input type="color" value={bg.type === 'colour' ? bg.colour : '#0e7490'} onChange={(e) => back({ type: 'colour', colour: e.target.value })} />
              </label>
            </div>
          </>
        ) : null}

        {tab === 'touch' ? (
          <>
            <div className="neo-fx-chips">
              <button type="button" aria-pressed={sameValues(draft.touchUp, TOUCH_UP_OFF)} onClick={() => touch(TOUCH_UP_OFF)}>
                Off
              </button>
              {TOUCH_UP_PRESETS.map((x) => (
                <button key={x.id} type="button" aria-pressed={sameValues(draft.touchUp, x.values)} onClick={() => touch(x.values)}>
                  {x.label}
                </button>
              ))}
            </div>
            {TOUCH.map((t) => (
              <Slider key={t.key} label={t.label} hint={t.hint} middle={t.key === 'exposure' || t.key === 'temperature'} value={draft.touchUp[t.key]} onChange={(v) => touch({ [t.key]: v })} />
            ))}
          </>
        ) : null}

        {tab === 'makeup' ? (
          <>
            <div className="neo-fx-chips">
              <button type="button" aria-pressed={sameValues(draft.makeup, MAKEUP_OFF)} onClick={() => makeup(MAKEUP_OFF)}>
                Off
              </button>
              {MAKEUP_PRESETS.map((x) => (
                <button key={x.id} type="button" aria-pressed={sameValues(draft.makeup, x.values)} onClick={() => makeup(x.values)}>
                  {x.label}
                </button>
              ))}
            </div>
            {SHADED.map(({ key, label }) => (
              <div key={key} className="neo-fx-shaded">
                <Slider label={label} value={draft.makeup[key].amount} onChange={(amount) => makeup({ [key]: { ...draft.makeup[key], amount } })} />
                <div className="neo-fx-swatches" role="group" aria-label={`${label} shade`}>
                  {SHADES[key].map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      style={{ background: s.hex }}
                      aria-label={s.label}
                      title={s.label}
                      aria-pressed={draft.makeup[key].shade === s.id && draft.makeup[key].amount > 0}
                      // Picking a shade shows it: at nothing, there is nothing to see.
                      onClick={() => makeup({ [key]: { shade: s.id, amount: draft.makeup[key].amount || 50 } })}
                    />
                  ))}
                </div>
              </div>
            ))}
            {PLAIN.map(({ key, label }) => (
              <Slider key={key} label={label} value={draft.makeup[key]} onChange={(v) => makeup({ [key]: v })} />
            ))}
          </>
        ) : null}

        {tab === 'lenses' ? (
          <>
            <p className="neo-fx-note">Wear one of each kind together: glasses, a hat, a mask and something in the air.</p>
            <div className="neo-fx-chips">
              <button type="button" aria-pressed={!Object.values(draft.lenses).some(Boolean)} onClick={() => set({ lenses: LENSES_OFF })}>
                Take everything off
              </button>
            </div>
            {CATEGORIES.map((c) => (
              <section key={c.id}>
                <h3>{c.label}</h3>
                <div className="neo-fx-grid" data-cols="4">
                  {LENSES.filter((l) => l.category === c.id).map((l) => tile(`lens:${l.id}`))}
                </div>
              </section>
            ))}
          </>
        ) : null}

        {tab === 'colour' ? (
          <>
            {draft.look.id !== 'original' ? <Slider label="Strength" value={draft.look.amount} onChange={(amount) => set({ look: { ...draft.look, amount } })} /> : null}
            <div className="neo-fx-grid">{LOOKS.map((l) => tile(`look:${l.id}`))}</div>
          </>
        ) : null}

        {tab === 'looks' ? (
          <>
            {looks.length ? (
              <ul className="neo-fx-looks">
                {looks.map((l) => (
                  <li key={l.id} data-on={sameEffects(l.settings, draft)}>
                    <button type="button" aria-pressed={sameEffects(l.settings, draft)} onClick={() => setDraft(l.settings)}>
                      <strong>{l.name}</strong>
                      <small>{activeGroups(l.settings).join(', ') || 'Everything off'}</small>
                    </button>
                    <button type="button" className="neo-fx-icon" aria-label={`Delete ${l.name}`} onClick={() => setLooks(deleteLook(l.id))}>
                      <Trash2 aria-hidden width={16} height={16} />
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="neo-fx-note">Save what you have chosen, and use it again with one click before you join.</p>
            )}
            <form
              className="neo-fx-save"
              onSubmit={(e) => {
                e.preventDefault();
                saveMine();
              }}
            >
              <label htmlFor={`${titleId}-name`}>Save these choices as</label>
              <input id={`${titleId}-name`} value={name} maxLength={40} list={`${titleId}-names`} placeholder={LOOK_NAMES[0]} onChange={(e) => setName(e.target.value)} />
              <datalist id={`${titleId}-names`}>
                {LOOK_NAMES.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              <button type="submit">Save</button>
            </form>
            {favourites.length ? (
              <>
                <h3>Favourites</h3>
                <div className="neo-fx-grid">{favourites.map(tile)}</div>
              </>
            ) : null}
            {recent.length ? (
              <>
                <h3>Recently used</h3>
                <div className="neo-fx-grid">{recent.map(tile)}</div>
              </>
            ) : null}
            <h3>On this device</h3>
            <label className="neo-fx-check">
              <input
                type="checkbox"
                checked={keep}
                onChange={(e) => {
                  setKeep(e.target.checked);
                  setKeepsLook(e.target.checked, applied, slug);
                }}
              />
              <span>
                Keep my touch up, makeup, lenses and colour for next time
                <small>Your background is always kept.</small>
              </span>
            </label>
            <label className="neo-fx-select">
              Quality
              <select value={mode} onChange={(e) => videoEffects.setMode(e.target.value as PerformanceMode)}>
                {MODES.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </label>
            {mode === 'auto' && status ? <p className="neo-fx-note">Using {LEVEL_WORDS[status.level]} now.</p> : null}
          </>
        ) : null}
      </div>

      <footer className="neo-fx-foot">
        <p role="status" aria-live="polite" className="neo-fx-say">
          {say || (groups.length ? `Chosen: ${groups.join(', ')}` : 'Everything is off')}
        </p>
        <button type="button" className="neo-fx-reset" onClick={() => setDraft(EFFECTS_OFF)} disabled={sameEffects(draft, EFFECTS_OFF)}>
          Reset all
        </button>
        <button type="button" className="neo-fx-cancel" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="neo-fx-apply" onClick={() => void apply()} disabled={busy || sameEffects(draft, applied)}>
          {busy ? 'Applying…' : 'Apply'}
        </button>
      </footer>
      {backgroundActive(applied.background) && !backgroundActive(bg) ? <p className="neo-fx-note neo-fx-bare">Applying shows the room behind you.</p> : null}
    </div>
  );
}

const sameValues = (a: object, b: object): boolean => JSON.stringify(a) === JSON.stringify({ ...a, ...b }) && JSON.stringify(b) === JSON.stringify({ ...b, ...a });
