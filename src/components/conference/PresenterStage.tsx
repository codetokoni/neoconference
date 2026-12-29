'use client';

// Presenter View's stage: a shared screen with its presenter's camera
// (rules in presenterView.ts, looks in presenter-view.css).
//
// One structure for every layout, moved by CSS: changing layout, or the
// camera floating free, never rebuilds the videos, so nothing blinks.
// The share is always shown whole. The camera is always the presenter's own;
// while it is off, hidden or missing, the share takes its room.
//
// Computers and phones use the same stage; `compact` is the phone's: the
// share, its caption, then the camera in a strip below (beside it when the
// phone is held sideways).

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Check, LayoutPanelLeft, Maximize, Minimize } from 'lucide-react';
import {
  CORNERS,
  floatKey,
  floatRect,
  FLOAT_DEFAULT,
  loadPrefs,
  placeAt,
  PREFS_DEFAULT,
  PRESENTER_LAYOUTS,
  savePrefs,
  snapToCorner,
  SPLIT_MAX,
  SPLIT_MIN,
  type Corner,
  type FloatPlace,
  type FloatShape,
  type PresenterPrefs,
  type Size,
} from './presenterView';

/** This viewer's layout, kept in their browser. */
export function usePresenterPrefs(): [PresenterPrefs, (change: Partial<PresenterPrefs>) => void] {
  const [prefs, setPrefs] = useState<PresenterPrefs>(PREFS_DEFAULT);
  useEffect(() => setPrefs(loadPrefs()), []);
  const change = useCallback((c: Partial<PresenterPrefs>) => {
    setPrefs((p) => {
      const next = { ...p, ...c };
      savePrefs(next);
      return next;
    });
  }, []);
  return [prefs, change];
}

interface StageProps {
  /** Whose screen it is. */
  presenter: string;
  presenterName: string;
  share: ReactNode;
  /** Their camera's tile, or null when there is none to show. */
  camera: ReactNode | null;
  /** Everyone else, beside the share (side by side only). */
  others?: ReactNode | null;
  /** Under the share, on a phone. */
  caption?: ReactNode;
  compact?: boolean;
  prefs: PresenterPrefs;
  onPrefs: (change: Partial<PresenterPrefs>) => void;
}

export default function PresenterStage({ presenter, presenterName, share, camera, others = null, caption, compact = false, prefs, onPrefs }: StageProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setSize((s) => (s.width === el.clientWidth && s.height === el.clientHeight ? s : { width: el.clientWidth, height: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cam = prefs.layout === 'content' ? null : camera;
  // No face to show: the layouts that make room for one do not apply.
  const layout = cam ? prefs.layout : others && prefs.layout === 'side' ? 'side' : 'content';

  /* ---- the line between the screen and the side column ---- */
  const onSplitDown = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onSplitMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId) || !ref.current) return;
    const box = ref.current.getBoundingClientRect();
    onPrefs({ split: Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, (e.clientX - box.left) / box.width)) });
  };
  const onSplitKey = (e: KeyboardEvent) => {
    const d = e.key === 'ArrowLeft' ? -0.02 : e.key === 'ArrowRight' ? 0.02 : 0;
    if (!d) return;
    e.preventDefault();
    onPrefs({ split: Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, prefs.split + d)) });
  };

  const swap = layout === 'focus' ? () => onPrefs({ layout: 'side' }) : undefined;

  return (
    <div
      ref={ref}
      className="neo-stage"
      data-neo-stage="true"
      data-layout={layout}
      data-camera={cam ? 'on' : 'off'}
      data-others={others ? 'yes' : 'no'}
      data-compact={compact ? 'true' : undefined}
      // Big-meeting receiving asks for this person's camera (roomLayout.ts,
      // PRESENTER_WANTED); empty when this viewer chose the screen alone.
      data-neo-presenter={prefs.layout === 'content' ? '' : presenter}
      style={{ ['--neo-split' as string]: `${(prefs.split * 100).toFixed(2)}%` }}
    >
      <div className="neo-stage-share">
        {share}
        {swap ? <button type="button" className="neo-stage-swap" aria-label="Make the shared screen large again" onClick={swap} /> : null}
      </div>
      {caption}
      {layout === 'side' && !compact ? (
        <div
          className="neo-stage-split"
          role="separator"
          tabIndex={0}
          aria-label="Size of the shared screen"
          aria-orientation="vertical"
          aria-valuemin={Math.round(SPLIT_MIN * 100)}
          aria-valuemax={Math.round(SPLIT_MAX * 100)}
          aria-valuenow={Math.round(prefs.split * 100)}
          onPointerDown={onSplitDown}
          onPointerMove={onSplitMove}
          onKeyDown={onSplitKey}
        />
      ) : null}
      <div className="neo-stage-side">
        {cam ? (
          <CameraBox floating={layout === 'floating'} place={prefs.float} stage={size} name={presenterName} onPlace={(float) => onPrefs({ float })}>
            {cam}
          </CameraBox>
        ) : null}
        {others && layout === 'side' ? <div className="neo-stage-others">{others}</div> : null}
      </div>
    </div>
  );
}

/** The presenter's camera: in its panel, or floating where this viewer puts it. */
function CameraBox({
  floating,
  place,
  stage,
  name,
  onPlace,
  children,
}: {
  floating: boolean;
  place: FloatPlace;
  stage: Size;
  name: string;
  onPlace: (p: FloatPlace) => void;
  children: ReactNode;
}) {
  // Where it is while being dragged; put away (and kept) when let go.
  const [moving, setMoving] = useState<FloatPlace | null>(null);
  const from = useRef<{ x: number; y: number; left: number; top: number; w: number; resize: boolean; moved: boolean } | null>(null);
  const now = moving ?? place;
  const rect = floatRect(now, stage);

  if (!floating) {
    return (
      <div className="neo-stage-camera" data-neo-stage-camera="true">
        {children}
      </div>
    );
  }

  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    const resize = !!t.closest('[data-neo-resize]');
    // The tile's own buttons (menu, enlarge) are for pressing.
    if (!resize && t.closest('button, [role="menu"]')) return;
    // At once: a quick flick's first move is already outside a tile this small.
    e.currentTarget.setPointerCapture(e.pointerId);
    from.current = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, w: rect.width, resize, moved: false };
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const f = from.current;
    if (!f) return;
    const dx = e.clientX - f.x;
    const dy = e.clientY - f.y;
    if (!f.moved && Math.hypot(dx, dy) < 5) return;
    f.moved = true;
    if (f.resize) {
      // From the corner away from where it was put: its top left stays.
      const width = Math.max(96, f.w + dx);
      const w = Math.min(0.6, width / (stage.width || 1));
      const sized = { ...place, w };
      setMoving(placeAt(sized, stage, f.left, f.top));
    } else setMoving(placeAt(place, stage, f.left + dx, f.top + dy));
  };
  const up = () => {
    const f = from.current;
    from.current = null;
    if (moving) onPlace(f?.resize ? moving : snapToCorner(moving, stage));
    setMoving(null);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    const next = floatKey(place, stage, e.key);
    if (!next) return;
    e.preventDefault();
    onPlace(next);
  };

  return (
    <div
      className="neo-stage-camera"
      data-neo-stage-camera="true"
      data-floating="true"
      data-shape={now.shape}
      data-moving={moving ? 'true' : undefined}
      role="group"
      tabIndex={0}
      aria-label={`${name}'s camera. Drag to move it, or use the arrow keys; plus and minus change its size.`}
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onKeyDown={key}
    >
      {children}
      <span className="neo-stage-resize" data-neo-resize="true" aria-hidden />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/*  Choosing the layout                                                 */
/* ------------------------------------------------------------------ */

const SHAPES: { id: FloatShape; label: string }[] = [
  { id: 'rounded', label: 'Rounded' },
  { id: 'rectangle', label: 'Square corners' },
  { id: 'circle', label: 'Circle' },
];

/** On this viewer's screen only. In the stage, not on <body>, so it is there in fullscreen too. */
export function LayoutMenu({ prefs, onPrefs, up = false }: { prefs: PresenterPrefs; onPrefs: (c: Partial<PresenterPrefs>) => void; up?: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    const onDown = (e: Event) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);
  const onKey = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
      return;
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(box.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const current = PRESENTER_LAYOUTS.find((l) => l.id === prefs.layout)!;
  return (
    <div className="neo-layout-menu" ref={box} onKeyDown={onKey}>
      <button ref={button} type="button" className="neo-bar-btn" aria-haspopup="menu" aria-expanded={open} aria-label={`Layout: ${current.label}`} onClick={() => setOpen((v) => !v)}>
        <LayoutPanelLeft aria-hidden width={15} height={15} />
        <span>{current.label}</span>
      </button>
      {open ? (
        <div role="menu" aria-label="Layout on your screen" className="neo-layout-pop" data-up={up ? 'true' : undefined}>
          {PRESENTER_LAYOUTS.map((l) => (
            <button
              key={l.id}
              type="button"
              role="menuitemradio"
              aria-checked={prefs.layout === l.id}
              onClick={() => {
                onPrefs({ layout: l.id });
                if (l.id !== 'floating') setOpen(false);
              }}
            >
              <span className="neo-layout-tick">{prefs.layout === l.id ? <Check aria-hidden width={15} height={15} /> : null}</span>
              <span>
                <strong>{l.label}</strong>
                <small>{l.hint}</small>
              </span>
            </button>
          ))}
          {prefs.layout === 'floating' ? (
            <div className="neo-layout-float">
              <div role="group" aria-label="Put the camera in a corner" className="neo-layout-chips">
                {(Object.keys(CORNERS) as Corner[]).map((c) => (
                  <button key={c} type="button" role="menuitem" onClick={() => onPrefs({ float: { ...prefs.float, x: CORNERS[c].x, y: CORNERS[c].y } })}>
                    {CORNERS[c].label}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="The camera's shape" className="neo-layout-chips">
                {SHAPES.map((s) => (
                  <button key={s.id} type="button" role="menuitemradio" aria-checked={prefs.float.shape === s.id} onClick={() => onPrefs({ float: { ...prefs.float, shape: s.id } })}>
                    {s.label}
                  </button>
                ))}
                <button type="button" role="menuitem" onClick={() => onPrefs({ float: FLOAT_DEFAULT })}>
                  Reset
                </button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The stage alone on the whole screen, its bar and the presenter's camera with it. */
export function StageFullscreenButton() {
  const ref = useRef<HTMLButtonElement>(null);
  const [on, setOn] = useState(false);
  const [can, setCan] = useState(false);
  useEffect(() => {
    // Not on an iPhone: Safari there only makes a single video fullscreen.
    setCan(typeof document.documentElement.requestFullscreen === 'function' && document.fullscreenEnabled !== false);
    const read = () => setOn(!!document.fullscreenElement && !!ref.current && document.fullscreenElement.contains(ref.current));
    document.addEventListener('fullscreenchange', read);
    return () => document.removeEventListener('fullscreenchange', read);
  }, []);
  if (!can) return null;
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void ref.current?.closest<HTMLElement>('[data-neo-fullscreen]')?.requestFullscreen().catch(() => {});
  };
  return (
    <button ref={ref} type="button" className="neo-bar-btn neo-bar-icon" aria-label={on ? 'Exit fullscreen' : 'Fullscreen'} title={on ? 'Exit fullscreen' : 'Fullscreen'} onClick={toggle}>
      {on ? <Minimize aria-hidden width={15} height={15} /> : <Maximize aria-hidden width={15} height={15} />}
    </button>
  );
}
