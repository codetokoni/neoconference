"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAmsMultitrack } from "./useAmsMultitrack";
import { useStallRestart } from "./useStallRestart";
import PreviewPane, { type PreviewState } from "./PreviewPane";
import Spotlight from "./Spotlight";
import RosterPhoto from "./RosterPhoto";
import { SIMULCAST_MAIN, type FeaturedState } from "@/lib/simulcast";
import { fillGrid, pageOf } from "@/lib/fitGrid";

interface Participant {
  slot: number;
  name: string;
  code: string;
  streamId: string;
  live: boolean;
  claimed: boolean;
  /** Signed out by a moderator; nobody has joined with the code since. */
  signedOut?: boolean;
  meta?: Record<string, string>;
  /** Roster photo URL, when their roster row had a picture. */
  photo?: string;
}

interface RoomPayload {
  screen: number;
  screens: number;
  mainTrack: string;
  participants: Participant[];
  layout: { order: string[]; hidden: string[] };
  featured: FeaturedState | null;
}

/**
 * One tile — one AMS play session, opened directly on p.streamId.
 *
 * Group-play of the mainTrack (all 50 subtracks over one PC) was the
 * elegant idea, but AMS delivers group subtracks under generic slot names
 * that don't identify the publisher, and no combination of trackList,
 * position mapping, or active-track detection lets us tell whose stream
 * is whose. The featured player has always played its subject as a
 * single stream and worked. Do the same per tile, gated on p.live.
 *
 * Cost: one WebRTC connection per LIVE participant (not per roster
 * slot). Empty slots keep zero connections open.
 */
function Tile({
  p,
  featured,
  monitored,
  display = false,
  onOpen,
  onHide,
  onRemove,
  onDragStart,
  onDrop,
}: {
  p: Participant;
  featured: boolean;
  monitored: boolean;
  /** In display mode the tile is inert — no drag handle, no × button. */
  display?: boolean;
  onOpen: () => void;
  onHide: () => void;
  /** Stop their camera and free their code (the parent confirms first). */
  onRemove: () => void;
  onDragStart: () => void;
  onDrop: () => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  const [over, setOver] = useState(false);
  // Frames on screen: until then (no camera, connecting) the photo shows.
  const [playing, setPlaying] = useState(false);

  const enabled = p.live && Boolean(p.streamId);
  const { videoStream, restart, state, refusal } = useAmsMultitrack(p.streamId, enabled);
  useStallRestart(ref, enabled && state === "playing", restart);
  const serverBusy = enabled && refusal === "highResourceUsage";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (enabled && videoStream && el.srcObject !== videoStream) {
      el.srcObject = videoStream;
      el.play().catch(() => {});
    }
    if (!enabled || !videoStream) el.srcObject = null;
  }, [enabled, videoStream]);

  useEffect(() => {
    if (ref.current) ref.current.muted = !monitored;
  }, [monitored]);

  return (
    <div
      draggable={!display}
      onDragStart={display ? undefined : onDragStart}
      onDragOver={
        display
          ? undefined
          : (e) => {
              e.preventDefault();
              setOver(true);
            }
      }
      onDragLeave={display ? undefined : () => setOver(false)}
      onDrop={
        display
          ? undefined
          : (e) => {
              e.preventDefault();
              setOver(false);
              onDrop();
            }
      }
      // Click still opens the fullscreen Spotlight in display mode —
      // a moderator projecting the board can tap any participant to
      // open their individual feed for the room to see.
      onClick={onOpen}
      className={[
        // Tiles keep a comfortable 4:3 aspect at all sizes — auto-fitting
        // rows to viewport height (an earlier revision) squished tiles
        // into unreadable slivers as soon as a roster grew past 50.
        // The page scrolls now instead.
        // In display mode the tile fills the cell it is given instead:
        // the board sizes cells to cover the screen (src/lib/fitGrid.ts).
        "group relative overflow-hidden rounded border bg-[#16232B]",
        display ? "h-full w-full" : "aspect-[4/3]",
        display ? "cursor-pointer" : "cursor-grab",
        featured ? "border-amber-400 ring-1 ring-amber-400" : "border-white/10",
        over ? "ring-2 ring-emerald-400" : "",
      ].join(" ")}
    >
      <video
        ref={ref}
        data-stream-id={p.streamId}
        playsInline
        autoPlay
        muted
        onPlaying={() => setPlaying(true)}
        onEmptied={() => setPlaying(false)}
        className="h-full w-full object-cover"
      />

      {/* No video playing: their roster photo fills the tile, dimmed so it
          never reads as a live picture; the status sits on it in a pill. */}
      {!playing && p.photo && <RosterPhoto src={p.photo} name={p.name} fill className="opacity-60 grayscale-[35%]" />}
      {!p.live && (
        <span className="absolute inset-0 flex items-center justify-center">
          <span
            className={
              "font-mono text-[9px] uppercase tracking-[0.14em] " +
              (p.photo ? "rounded-sm bg-black/65 px-1.5 py-0.5 text-white/75" : "text-white/35")
            }
          >
            {p.signedOut ? "signed out" : p.claimed ? "joined, no camera" : "not joined"}
          </span>
        </span>
      )}
      {serverBusy && (
        <span className="absolute inset-0 flex items-center justify-center px-1 text-center font-mono text-[9px] uppercase tracking-[0.14em] text-amber-300/80">
          Video server busy · retrying
        </span>
      )}

      <span className="absolute left-1 top-0.5 font-mono text-[9.5px] text-white/70">
        {p.slot}
      </span>

      {featured && (
        <span className="absolute right-1 top-1 rounded-sm bg-amber-400 px-1 font-mono text-[8px] tracking-[0.1em] text-[#14100a]">
          ON AIR
        </span>
      )}

      {monitored && !featured && (
        <span className="absolute right-1 top-1 rounded-sm bg-emerald-500 px-1 font-mono text-[8px] tracking-[0.1em] text-white">
          MON
        </span>
      )}

      {!display && (
        <button
          type="button"
          aria-label={`Hide ${p.name}`}
          onClick={(e) => {
            e.stopPropagation();
            onHide();
          }}
          className="absolute right-0.5 top-0.5 hidden h-4 w-4 rounded-sm bg-black/60 text-[11px] leading-none text-white/80 group-hover:block focus:block"
        >
          ×
        </button>
      )}

      {!display && (
        <button
          type="button"
          aria-label={`Remove ${p.name}`}
          title="Remove: stop their camera and free their code"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="absolute left-0.5 bottom-5 hidden rounded-sm bg-rose-600/80 px-1 font-mono text-[8px] uppercase tracking-[0.1em] text-white group-hover:block focus:block"
        >
          Remove
        </button>
      )}

      <span className="absolute inset-x-0 bottom-0 flex items-center gap-1 bg-gradient-to-t from-black/90 to-transparent px-1.5 py-0.5 text-[10px] font-semibold text-white/90">
        {/* On camera, the video covers the tile: their photo goes by the name. */}
        {playing && <RosterPhoto src={p.photo} name={p.name} size={16} className="rounded-sm" />}
        <span className="min-w-0 truncate">{p.name}</span>
      </span>
    </div>
  );
}

export default function ControlRoom({
  room = SIMULCAST_MAIN,
  screen,
  display = false,
}: {
  room?: string;
  /**
   * When set to a screen number (1..20), the board shows only that
   * screen's block of participants (e.g. 1-50 for Screen 1) and
   * layout persistence writes to that screen's own bucket. When
   * unset, the board keeps its original "every participant across
   * every screen" behaviour under the :all layout bucket.
   */
  screen?: number;
  /**
   * Display mode. Strips every producer affordance — the on-air
   * strip, preview pane, hidden pills, drag/hide/click interactions
   * on tiles — so the grid is a clean projection of who is on and
   * off. For moderators putting the board on a physical screen for
   * the room to see, not for producing.
   */
  display?: boolean;
}) {
  const [data, setData] = useState<RoomPayload | null>(null);
  const [order, setOrder] = useState<string[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [monitor, setMonitor] = useState<string | null>(null);
  const [spot, setSpot] = useState<Participant | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  const dragId = useRef<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      // Camera board is unified — every participant across every screen
      // in one grid, same choice we made for the name board. Per-tile
      // WebRTC only opens on p.live, so empty slots stay free.
      const r = await fetch(
        `/api/video/room?room=${encodeURIComponent(room)}&screen=${screen ?? "all"}`,
        { cache: "no-store" },
      );
      const j = await r.json();
      if (!j.ok) {
        setErr(j.error === "forbidden" ? "You do not have control-room access." : "Could not load.");
        return;
      }
      setErr(null);
      setData(j);
      setOrder((prev) => (prev.length ? prev : j.layout.order));
      setHidden((prev) => (prev.length ? prev : j.layout.hidden));
    } catch {
      /* transient */
    }
  }, [room, screen]);

  useEffect(() => {
    load();
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [load]);

  // Preview state lives on the server (/api/video/preview) so multiple
  // operators agree on what is being checked. Poll faster than the room
  // load because a producer wants immediate feedback when a colleague
  // sends someone to preview from the queue board.
  const loadPreview = useCallback(async () => {
    try {
      const r = await fetch(`/api/video/preview?room=${encodeURIComponent(room)}`, {
        cache: "no-store",
      });
      const j = await r.json();
      if (j.ok) setPreview(j.preview ?? null);
    } catch {
      /* transient */
    }
  }, [room]);

  useEffect(() => {
    loadPreview();
    const t = setInterval(loadPreview, 3000);
    return () => clearInterval(t);
  }, [loadPreview]);

  // `/` focuses search (matches NameBoard, Gmail / GitHub muscle
  // memory). Skipped when the user is already typing in an input or
  // when Spotlight is open — its own shortcuts win.
  useEffect(() => {
    const isTypingElsewhere = () => {
      const el = document.activeElement as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !isTypingElsewhere() && !spot) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [spot]);

  const saveLayout = useCallback(
    async (nextOrder: string[], nextHidden: string[]) => {
      try {
        await fetch(
          `/api/video/room?room=${encodeURIComponent(room)}&screen=${screen ?? "all"}`,
          {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ order: nextOrder, hidden: nextHidden }),
          },
        );
      } catch {
        /* the operator still sees their arrangement; it just is not shared yet */
      }
    },
    [room, screen],
  );

  /* Memoised: a fresh [] each render would recompute every list below and
     churn all fifty tiles. */
  const participants = useMemo(() => data?.participants ?? [], [data]);
  const bySlot = useMemo(() => {
    const m = new Map<string, Participant>();
    participants.forEach((p) => m.set(p.streamId, p));
    return m;
  }, [participants]);

  const visible = useMemo(() => {
    const hiddenSet = new Set(hidden);
    const ranked = participants.filter((p) => !hiddenSet.has(p.streamId));
    if (!order.length) return ranked;
    const pos = new Map(order.map((id, i) => [id, i]));
    return ranked.sort((a, b) => {
      const ai = pos.has(a.streamId) ? (pos.get(a.streamId) as number) : 9999 + a.slot;
      const bi = pos.has(b.streamId) ? (pos.get(b.streamId) as number) : 9999 + b.slot;
      return ai - bi;
    });
  }, [participants, order, hidden]);

  // Filter `visible` by search query. Hidden participants stay hidden
  // (moderator explicitly dismissed them; a search shouldn't drag
  // them back into the grid). Matches name, code, or slot number.
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return visible;
    return visible.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        String(p.slot).includes(q),
    );
  }, [visible, query]);

  /* ---- display mode: every box in the room, sized to fill the screen ----
     The room's slots — however many it has (46, 50, 12…) — share the
     space below the search bar edge to edge, so a room of fewer than fifty
     leaves no empty band at the bottom. Paging past PER_PAGE. ---- */
  const shownLive = useMemo(() => shown.filter((p) => p.live).length, [shown]);
  const [page, setPage] = useState(0);
  const paged = useMemo(() => pageOf(shown, page), [shown, page]);
  useEffect(() => {
    if (paged.page !== page) setPage(paged.page);
  }, [paged.page, page]);
  const gridBoxRef = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!display) return;
    const measure = () => {
      const el = gridBoxRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      setBox({ w: Math.floor(r.width), h: Math.max(160, Math.floor(window.innerHeight - r.top)) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (gridBoxRef.current) ro.observe(gridBoxRef.current);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [display]);
  const fill = useMemo(() => fillGrid(paged.items.length, box.w, box.h), [paged.items.length, box.w, box.h]);
  // PageUp / PageDown (and ← / → when nothing is open) turn pages.
  useEffect(() => {
    if (!display || paged.pages < 2) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (document.activeElement as HTMLElement | null)?.tagName;
      if (spot || tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "PageDown" || e.key === "ArrowRight") setPage((n) => n + 1);
      else if (e.key === "PageUp" || e.key === "ArrowLeft") setPage((n) => Math.max(0, n - 1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [display, paged.pages, spot]);
  const tiles = display ? paged.items : shown;

  const hiddenList = useMemo(
    () => hidden.map((id) => bySlot.get(id)).filter(Boolean) as Participant[],
    [hidden, bySlot],
  );

  const featuredId = data?.featured?.streamId ?? null;

  const feature = useCallback(
    async (p: Participant | null) => {
      setBusy(true);
      try {
        await fetch(`/api/video/feature?room=${encodeURIComponent(room)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            p
              ? {
                  streamId: p.streamId,
                  label: p.name,
                  // Roster meta overlays as a lower third on the
                  // featured video. Absent fields collapse; the
                  // player never renders an empty label.
                  condition: p.meta?.condition,
                  country: p.meta?.country,
                }
              : { streamId: null },
          ),
        });
        await load();
      } finally {
        setBusy(false);
      }
    },
    [room, load],
  );


  const clearPreview = useCallback(async () => {
    setBusy(true);
    try {
      await fetch(`/api/video/preview?room=${encodeURIComponent(room)}`, {
        method: "DELETE",
      });
      await loadPreview();
    } finally {
      setBusy(false);
    }
  }, [room, loadPreview]);

  const takePreviewToAir = useCallback(
    async (p: PreviewState) => {
      setBusy(true);
      try {
        await fetch(`/api/video/feature?room=${encodeURIComponent(room)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ streamId: p.streamId, label: p.label }),
        });
        // Preview clears once its subject is on air — the pane is for what
        // is COMING NEXT, not what is already there.
        await fetch(`/api/video/preview?room=${encodeURIComponent(room)}`, {
          method: "DELETE",
        });
        await Promise.all([load(), loadPreview()]);
      } finally {
        setBusy(false);
      }
    },
    [room, load, loadPreview],
  );

  // Stops the participant's camera and frees their code. The only place in
  // the console that does; offered on each tile (not in display mode).
  const remove = useCallback(
    async (p: Participant) => {
      if (!window.confirm(`Sign out ${p.name}? Their camera stops on their device and the code frees up.`)) return;
      setBusy(true);
      try {
        await fetch(
          `/api/video/room?room=${encodeURIComponent(room)}&streamId=${encodeURIComponent(p.streamId)}&code=${encodeURIComponent(p.code)}`,
          { method: "DELETE" },
        );
        setSpot(null);
        await load();
      } finally {
        setBusy(false);
      }
    },
    [room, load],
  );

  const hide = useCallback(
    (p: Participant) => {
      const next = [...hidden, p.streamId];
      setHidden(next);
      if (monitor === p.streamId) setMonitor(null);
      saveLayout(order, next);
    },
    [hidden, order, monitor, saveLayout],
  );

  const restore = useCallback(
    (p: Participant) => {
      const next = hidden.filter((id) => id !== p.streamId);
      setHidden(next);
      saveLayout(order, next);
    },
    [hidden, order, saveLayout],
  );

  const dropOn = useCallback(
    (target: Participant) => {
      const from = dragId.current;
      dragId.current = null;
      if (!from || from === target.streamId) return;
      const ids = visible.map((p) => p.streamId);
      const a = ids.indexOf(from);
      const b = ids.indexOf(target.streamId);
      if (a === -1 || b === -1) return;
      ids.splice(b, 0, ids.splice(a, 1)[0]);
      setOrder(ids);
      saveLayout(ids, hidden);
    },
    [visible, hidden, saveLayout],
  );

  const liveCount = participants.filter((p) => p.live).length;

  return (
    <div
      className={
        display
          ? "bg-[#101A20] text-[#DDE7EC]"
          : "overflow-hidden rounded-xl border border-white/10 bg-[#101A20] text-[#DDE7EC] shadow-2xl"
      }
    >
      {!display && (
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 px-3 py-2.5">
          <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-white/45">
            {query ? `${shown.length} of ${participants.length}` : `${participants.length} slots`}
            {" · "}
            {liveCount} live · {hidden.length} hidden
          </span>

          <span className="ml-auto font-mono text-[10.5px] uppercase tracking-[0.12em] text-amber-300/90">
            {data?.featured ? `On air — ${data.featured.label}` : "On air — programme feed"}
          </span>

          <button
            type="button"
            disabled={busy || !data?.featured}
            onClick={() => feature(null)}
            className="rounded-md border border-white/10 bg-white/5 px-3 py-1 text-xs text-white/80 transition hover:bg-white/10 disabled:opacity-40"
          >
            Back to programme
          </button>
        </div>
      )}

      {/* Search bar. Same shape as the name board — matches name, code
          or slot number. Sticky at the top so it stays reachable while
          scrolling a big roster. */}
      <div className="sticky top-0 z-10 border-b border-white/10 bg-[#101A20]/95 px-3 py-2 backdrop-blur">
        <div className="relative">
          <input
            ref={searchRef}
            type="search"
            inputMode="search"
            placeholder={
              display
                ? "Search name, code, or slot number"
                : "Search name, code, or slot number   (press / to focus)"
            }
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setQuery("");
                (e.target as HTMLInputElement).blur();
              }
            }}
            className={
              display
                ? "w-full rounded-md border border-white/15 bg-white/[0.04] px-3 py-2 text-base text-white placeholder:text-white/40 focus:border-emerald-400/60 focus:outline-none"
                : "w-full rounded-md border border-white/15 bg-white/[0.04] px-3 py-1.5 text-sm text-white placeholder:text-white/40 focus:border-emerald-400/60 focus:outline-none"
            }
          />
          {query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                searchRef.current?.focus();
              }}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded px-1.5 py-0.5 text-xs text-white/60 hover:bg-white/10 hover:text-white/90"
            >
              clear
            </button>
          )}
        </div>
        {display && (
          <div className="mt-1 flex items-center gap-3 font-mono text-[11px] uppercase tracking-[0.14em] text-white/55">
            <span>
              <b className="text-emerald-300">{shownLive}</b> live of {shown.length}
              {query ? ` · matching "${query}"` : ""}
            </span>
            {paged.pages > 1 && (
              <span className="ml-auto flex items-center gap-1.5">
                <button
                  type="button"
                  aria-label="Previous page"
                  title="Previous page (Page Up)"
                  disabled={paged.page === 0}
                  onClick={() => setPage((n) => Math.max(0, n - 1))}
                  className="rounded border border-white/15 px-2 py-0.5 text-white/85 hover:bg-white/10 disabled:opacity-30"
                >
                  ◀
                </button>
                <span>
                  {paged.page + 1}/{paged.pages}
                </span>
                <button
                  type="button"
                  aria-label="Next page"
                  title="Next page (Page Down)"
                  disabled={paged.page >= paged.pages - 1}
                  onClick={() => setPage((n) => n + 1)}
                  className="rounded border border-white/15 px-2 py-0.5 text-white/85 hover:bg-white/10 disabled:opacity-30"
                >
                  ▶
                </button>
              </span>
            )}
          </div>
        )}
      </div>

      {err && <p className="px-3 py-2 text-sm text-red-400">{err}</p>}

      {/* One extra subscription while `preview` is set — the whole point of
          a preview slot is that the operator has audio + full-quality video
          for the person they are about to cut to. Suppressed in display
          mode; the projected view stays a pure grid. */}
      {!display && (
        <div className="px-3 pt-3">
          <PreviewPane
            preview={preview}
            busy={busy}
            onTake={takePreviewToAir}
            onClear={clearPreview}
          />
        </div>
      )}

      <div className="relative" ref={gridBoxRef}>
        <div
          className={
            display
              ? "flex flex-wrap content-start justify-center gap-[3px] p-0"
              : "grid grid-cols-2 gap-[5px] p-3 sm:grid-cols-6 lg:grid-cols-10"
          }
          style={display ? { height: box.h || undefined } : undefined}
          data-cols={display ? fill.cols : undefined}
        >
          {tiles.map((p) => {
            const tile = (
            <Tile
              key={p.streamId}
              p={p}
              featured={featuredId === p.streamId}
              monitored={monitor === p.streamId}
              display={display}
              onOpen={() => setSpot(p)}
              onHide={() => hide(p)}
              onRemove={() => remove(p)}
              onDragStart={() => {
                dragId.current = p.streamId;
              }}
              onDrop={() => dropOn(p)}
            />
            );
            // Display: cells sized to cover the whole area, edge to edge; an
            // incomplete last row widens to fill its row too (flex-grow).
            return display ? (
              <div key={p.streamId} style={{ width: fill.cellW || "100%", height: fill.cellH || undefined, flexGrow: 1 }}>
                {tile}
              </div>
            ) : (
              tile
            );
          })}
          {tiles.length === 0 && (
            <p className="col-span-full w-full px-3 py-8 text-center text-sm text-white/50">
              {query
                ? `No participants match "${query}".`
                : "No participants."}
            </p>
          )}
        </div>

        {spot && (
          <Spotlight
            spot={spot}
            onClose={() => setSpot(null)}
            onPrev={() => {
              // Walk the filtered subset so search + arrow keys walks
              // only the matching tiles.
              const i = tiles.findIndex((p) => p.streamId === spot.streamId);
              if (i > 0) setSpot(tiles[i - 1]);
            }}
            onNext={() => {
              const i = tiles.findIndex((p) => p.streamId === spot.streamId);
              if (i >= 0 && i < tiles.length - 1) setSpot(tiles[i + 1]);
            }}
          />
        )}
      </div>

      {!display && (
        <div className="flex min-h-[46px] flex-wrap items-center gap-2 border-t border-white/10 px-3 py-2.5">
          <span className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-white/45">
            {hiddenList.length ? "Hidden" : "Hidden — none"}
          </span>
          {hiddenList.map((p) => (
            <span
              key={p.streamId}
              className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-white/5 py-1 pl-3 pr-1 text-xs text-white/75"
            >
              {p.name}
              <button
                type="button"
                onClick={() => restore(p)}
                className="rounded-full bg-emerald-600 px-2 py-0.5 text-[11px] text-white"
              >
                restore
              </button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
