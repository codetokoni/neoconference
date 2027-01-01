'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { LayoutGroup } from 'framer-motion';
import {
  useParticipants,
  useLocalParticipant,
  useTracks,
  VideoTrack,
} from '@livekit/components-react';
import { Track, type Participant, type TrackPublication } from 'livekit-client';
import { MobileParticipantTile } from './MobileParticipantTile';
import { useHiddenVideos } from '@/components/HiddenVideosProvider';
import { keepOrder, useKeptPlace } from './keptPlace';
import { pinRoleOf, rolePins, showPinnedRow } from './rolePins';
import { orderShares } from './presenterView';
import PresenterStage, { LayoutMenu, usePresenterPrefs } from './PresenterStage';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface MobileParticipantGridProps {
  slug: string;
  /** The meeting's owner (a Clerk user id), for the pinned row's Owner. */
  ownerUserId?: string | null;
}

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function isHostRole(p: Participant | undefined | null): boolean {
  if (!p?.metadata) return false;
  try {
    const j = JSON.parse(p.metadata);
    return j && (j.role === 'host' || j.role === 'cohost');
  } catch {
    return false;
  }
}

/** Host rank only: wire role 'host' covers owner and host, not cohost. */
function isHostRank(p: Participant | undefined | null): boolean {
  if (!p?.metadata) return false;
  try {
    return JSON.parse(p.metadata)?.role === 'host';
  } catch {
    return false;
  }
}

// Adaptive density (mobile only — this whole component is gated to <640px).
// 1   → 1 col, 16:9 (fullscreen-ish solo)
// 2   → 1 col, 16:9 (stacked landscape, big faces for 1-on-1)
// 3-4 → 2 cols, square (2x2)
// 5-8 → 2 cols, square (scrolls if needed)
// 9+  → 3 cols, square (gallery)
function densityFor(count: number): { cols: string; aspect: 'square' | 'video' } {
  if (count <= 2) return { cols: 'grid-cols-1', aspect: 'video' };
  if (count <= 8) return { cols: 'grid-cols-2', aspect: 'square' };
  return { cols: 'grid-cols-3', aspect: 'square' };
}

/* ------------------------------------------------------------------ */
/*  Component                                                          */
/* ------------------------------------------------------------------ */

export default function MobileParticipantGrid({ slug, ownerUserId = null }: MobileParticipantGridProps) {
  const allParticipants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const localIsHost = isHostRole(localParticipant);

  // Fetch our owner flag once so the tile long-press menu can gate the
  // "Make Host" action correctly (only owner may promote to host per
  // FRS §1.1). Everything else in the menu is host/cohost-gated by the
  // wire-format role already carried in localParticipant.metadata.
  const [isOwner, setIsOwner] = useState(false);
  useEffect(() => {
    if (!slug) return;
    let cancelled = false;
    fetch(`/api/events/role?slug=${encodeURIComponent(slug)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!cancelled && j && j.isOwner === true) setIsOwner(true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [slug]);

  // Hidden tiles are dropped from the grid entirely — the layout re-flows
  // so a room of 3 with 1 hidden looks exactly like a room of 2. Restoring
  // is done from the top-of-room "N hidden" chip.
  const { isHidden } = useHiddenVideos();
  // In the order people were first seen, and the list keeps the reader's
  // place: a connection restart drops everyone and adds them back, which
  // used to throw a host taking the register back to the top (keptPlace.ts).
  const seen = useRef(new Map<string, number>());
  const everyone = keepOrder(seen.current, allParticipants.filter((p) => !isHidden(p.identity)));

  // Screen-share subscription. useTracks lets us treat screen shares as a
  // separate source without polling participants for their track publications
  // by hand. LiveKit's Track.Source.ScreenShare is the standard identifier;
  // withPlaceholder:false means we don't get placeholder rows for participants
  // who *could* share but currently aren't.
  const screenShareTracks = useTracks(
    [{ source: Track.Source.ScreenShare, withPlaceholder: false }],
    { onlySubscribed: true },
  );
  // Never from someone hidden. The one being watched stays until it ends;
  // among several, the same first one as on a computer (presenterView.ts),
  // or the one this viewer picks.
  const shares = screenShareTracks.filter((t) => t.publication && !isHidden(t.participant.identity));
  const sidOf = (t: (typeof shares)[number]) => (t.publication as TrackPublication).trackSid;
  const ordered = orderShares(
    shares.map((t) => ({
      sid: sidOf(t),
      identity: t.participant.identity,
      metadata: t.participant.metadata,
      joinedAt: t.participant.joinedAt?.getTime() ?? 0,
    })),
    ownerUserId,
  );
  const watched = useRef<{ sid: string; identity: string } | null>(null);
  const [, repaint] = useState(0);
  const nextShare =
    ordered.find((s) => s.sid === watched.current?.sid) ?? ordered.find((s) => s.identity === watched.current?.identity) ?? ordered[0] ?? null;
  watched.current = nextShare;
  const activeShare = nextShare ? shares.find((t) => sidOf(t) === nextShare.sid) : undefined;

  // The presenter's own camera goes with their screen, not in the grid as
  // well; off or not wanted (Content only), they are in the grid as always.
  const [prefs, changePrefs] = usePresenterPrefs();
  const presenter = activeShare ? everyone.find((p) => p.identity === activeShare.participant.identity) : undefined;
  const presenterCamPub = presenter?.getTrackPublication?.(Track.Source.Camera);
  const presenterOnStage = !!presenterCamPub && !presenterCamPub.isMuted && prefs.layout !== 'content' ? presenter : undefined;

  // The Owner, Hosts and Moderators, in a row above everything else that
  // scrolls sideways when it is wider than the phone (rolePins.ts). A
  // screen share stays the main view, under the row; the grid below has
  // everyone else.
  const pins = rolePins(everyone, ownerUserId);
  const pinnedIds = new Set(pins.map((p) => p.person.identity));
  const others = everyone.filter((p) => !pinnedIds.has(p.identity));
  const rowShown = showPinnedRow({
    pinned: pins.length,
    rest: others.map((p) => ({ identity: p.identity, isLocal: p.isLocal })),
    sharing: !!activeShare,
  });
  const participants = (rowShown ? others : everyone).filter((p) => p !== presenterOnStage);
  const { cols, aspect } = densityFor(participants.length);
  const kept = useKeptPlace(
    cols + '|' + (rowShown ? pins.map((p) => p.person.identity).join(',') : '') + '|' + participants.map((p) => p.identity).join(','),
  );

  /* ---------- IntersectionObserver visibility tracking ---------- */
  const [visibilityMap, setVisibilityMap] = useState<Map<string, boolean>>(new Map());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const nodeMap = useRef<Map<string, Element>>(new Map());

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        setVisibilityMap((prev) => {
          let changed = false;
          const next = new Map(prev);
          for (const entry of entries) {
            const identity = (entry.target as HTMLElement).dataset.lkParticipantIdentity;
            if (!identity) continue;
            const visible = entry.isIntersecting;
            if (next.get(identity) !== visible) {
              next.set(identity, visible);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { threshold: 0.1, root: null, rootMargin: '0px' },
    );
    observerRef.current = observer;

    // Observe any nodes already registered before the observer was created
    nodeMap.current.forEach((node) => observer.observe(node));

    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, []);

  const refCallback = useCallback(
    (identity: string) => (node: HTMLDivElement | null) => {
      const prev = nodeMap.current.get(identity);
      if (prev && observerRef.current) {
        observerRef.current.unobserve(prev);
      }
      if (node) {
        nodeMap.current.set(identity, node);
        if (observerRef.current) {
          observerRef.current.observe(node);
        }
      } else {
        nodeMap.current.delete(identity);
      }
    },
    [],
  );

  /* ---------- render ---------- */
  // Outer wrapper uses absolute inset-0 so it fills the parent
  // (<div className="flex-1 relative overflow-hidden"> in MobileVideoConference).
  // min-height: 100% on a flow child of a flex item doesn't reliably resolve,
  // which left the gradient painted only behind the tiles. inset:0 anchors it
  // to the full middle area and lets the grid scroll inside it.
  if (everyone.length === 0) {
    return (
      <div
        className="absolute inset-0 flex items-center justify-center text-white/40 text-sm"
        style={{
          background: 'radial-gradient(ellipse at top, #0a1a24 0%, #000 60%)',
        }}
      >
        Connecting…
      </div>
    );
  }

  return (
    <div
      ref={kept.ref}
      {...kept.handlers}
      className="absolute inset-0 overflow-y-auto"
      style={{
        background: 'radial-gradient(ellipse at top, #0a1a24 0%, #000 60%)',
      }}
    >
      {rowShown && (
        <div
          className="flex gap-2 overflow-x-auto px-3 pt-3 pb-1"
          data-neo-pinned-row="true"
          role="group"
          aria-label="Owner, hosts and moderators"
          style={{ scrollbarWidth: 'none' }}
        >
          {pins.map(({ person, role }) => (
            <div key={person.identity} ref={refCallback(person.identity)} className="shrink-0" style={{ width: 132 }}>
              <MobileParticipantTile
                participant={person}
                localIsHost={localIsHost}
                localIsHostRank={isHostRank(localParticipant)}
                localIsOwner={isOwner}
                participantIsHost
                roleBadge={role}
                slug={slug}
                isVisible={visibilityMap.get(person.identity) ?? true}
                aspect="video"
              />
            </div>
          ))}
        </div>
      )}
      {activeShare && (
        <div className="neo-phone-share px-3 pt-3 pb-2">
          <PresenterStage
            compact
            presenter={activeShare.participant.identity}
            presenterName={activeShare.participant.name || activeShare.participant.identity}
            prefs={prefs}
            onPrefs={changePrefs}
            share={
              activeShare.publication?.track ? (
                <VideoTrack trackRef={activeShare} />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-white/50 text-xs">
                  Loading screen share…
                </div>
              )
            }
            caption={
              // Under the share, not on it: on the share it covered the slide's heading.
              <div className="neo-stage-caption">
                Sharing · {activeShare.participant.name || activeShare.participant.identity}
              </div>
            }
            camera={
              presenterOnStage ? (
                <div ref={refCallback(presenterOnStage.identity)} className="h-full">
                  <MobileParticipantTile
                    key={presenterOnStage.identity}
                    participant={presenterOnStage}
                    localIsHost={localIsHost}
                    localIsHostRank={isHostRank(localParticipant)}
                    localIsOwner={isOwner}
                    participantIsHost={isHostRole(presenterOnStage)}
                    roleBadge={pinRoleOf(presenterOnStage, ownerUserId)}
                    slug={slug}
                    isVisible={visibilityMap.get(presenterOnStage.identity) ?? true}
                    aspect="video"
                  />
                </div>
              ) : null
            }
          />
          <div className="neo-phone-share-bar">
            {ordered.length > 1 &&
              ordered.map((s) => {
                const t = shares.find((x) => sidOf(x) === s.sid)!;
                return (
                  <button
                    key={s.sid}
                    type="button"
                    className="neo-bar-btn"
                    aria-pressed={s.sid === nextShare?.sid}
                    onClick={() => {
                      watched.current = s;
                      repaint((n) => n + 1);
                    }}
                  >
                    {t.participant.name || t.participant.identity}
                  </button>
                );
              })}
            <LayoutMenu prefs={prefs} onPrefs={changePrefs} />
          </div>
        </div>
      )}
      <LayoutGroup>
        <div className={`grid ${cols} gap-2 px-3 pb-4`}>
          {participants.map((p) => (
            <div key={p.identity} ref={refCallback(p.identity)} data-place={p.identity}>
              <MobileParticipantTile
                participant={p}
                localIsHost={localIsHost}
                localIsHostRank={isHostRank(localParticipant)}
                localIsOwner={isOwner}
                participantIsHost={isHostRole(p)}
                roleBadge={pinRoleOf(p, ownerUserId)}
                slug={slug}
                isVisible={visibilityMap.get(p.identity) ?? true}
                aspect={aspect}
              />
            </div>
          ))}
        </div>
      </LayoutGroup>
    </div>
  );
}
