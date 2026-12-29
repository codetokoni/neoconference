'use client';

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  CarouselLayout,
  Chat,
  ConnectionStateToast,
  FocusLayout,
  FocusLayoutContainer,
  GridLayout,
  LayoutContextProvider,
  ParticipantTile,
  isTrackReference,
  useCreateLayoutContext,
  useParticipants,
  usePinnedTracks,
  useTrackRefContext,
  useTracks,
  type TrackReferenceOrPlaceholder,
} from '@livekit/components-react';
import { RoomEvent, Track } from 'livekit-client';
import { useHiddenVideos } from '@/components/HiddenVideosProvider';
import { enlargedTileGone } from './roomLayout';
import { keepOrder } from './keptPlace';
import { rolePins, showPinnedRow, type PinRole } from './rolePins';
import { newStageMemory, nextStage, orderShares, presenterCamera, type ShareInfo } from './presenterView';
import PresenterStage, { LayoutMenu, StageFullscreenButton, usePresenterPrefs } from './PresenterStage';
import { PresentingControls, useScreenShare } from './ShareScreen';
import NeoControlBar from './NeoControlBar';

/**
 * The meeting's video layout on a computer or tablet: LiveKit's own
 * <VideoConference> (components-react 2.9.20, prefabs.mjs), the same grid,
 * focus view, control bar and chat, with three things it could not do.
 * (Its audio player is not here: the room page has the one for the room.)
 *
 * - Every tile carries who it is (`data-neo-identity`, `data-neo-source`).
 *   LiveKit's tiles say only the display name, so the tile menu was put on
 *   the first tile with that name: two people of one name (or one person
 *   on two devices, or a person and their own screen share) got one menu
 *   between them, sometimes for the other one.
 * - A clear way back. Enlarging a tile (LiveKit's focus toggle, or a
 *   screen share, which enlarges itself) left only that tile's small
 *   shrink button, which the tile menu sat on top of: the way back to the
 *   gallery was a refresh. Now a "Back to gallery" bar says what is
 *   enlarged and undoes it, and Esc does too.
 * - The enlarged tile never goes stale: when that person leaves, or their
 *   video is hidden (on this screen or for everyone), or it is you and
 *   "Hide me" is on, the gallery comes back instead of an empty stage.
 * - The Owner, Hosts and Moderators are pinned in a row at the top, in
 *   that order, for everyone (rolePins.ts). The row stays through speaker
 *   changes, screen shares and an enlarged tile; the gallery or the
 *   enlarged tile is the main area below it, and enlarging someone there
 *   leaves the row as it is.
 * - A shared screen is shown in Presenter View (PresenterStage.tsx): whole,
 *   with its presenter's own camera beside it, in the layout this viewer
 *   likes. That camera is then not in the side column as well.
 *
 * Nothing here touches the call: tracks, publications and the connection
 * are LiveKit's, and moving between the grid and the focus view only moves
 * tiles.
 */
export default function NeoVideoConference({
  hideSelf = false,
  onToggleHideSelf,
  ownerUserId = null,
}: {
  hideSelf?: boolean;
  onToggleHideSelf?: () => void;
  ownerUserId?: string | null;
}) {
  const [widget, setWidget] = useState<{ showChat: boolean; unreadMessages: number; showSettings?: boolean }>({ showChat: false, unreadMessages: 0 });
  const stageMemory = useRef(newStageMemory());
  const [prefs, changePrefs] = usePresenterPrefs();
  const { sharing: presenting } = useScreenShare();

  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { updateOnlyOn: [RoomEvent.ActiveSpeakersChanged], onlySubscribed: false },
  );
  const layoutContext = useCreateLayoutContext();
  const screenShareTracks = tracks.filter(isTrackReference).filter((t) => t.publication.source === Track.Source.ScreenShare);
  const focusTrack = usePinnedTracks(layoutContext)?.[0];

  const participants = useParticipants();

  // The row of Owner, Hosts and Moderators. useParticipants redraws on a
  // metadata change, so a promotion moves someone into the row at once;
  // first-seen order keeps people of one role where they were through a
  // reconnect.
  const seen = useRef(new Map<string, number>());
  // "Hide me" takes you out of the row too, as it does out of the grid.
  const pins = rolePins(keepOrder(seen.current, participants), ownerUserId).filter(
    (p) => !(hideSelf && p.person.isLocal),
  );
  const pinnedIds = new Set(pins.map((p) => p.person.identity));
  const isPinnedCamera = (t: TrackReferenceOrPlaceholder) =>
    t.source === Track.Source.Camera && pinnedIds.has(t.participant.identity);
  const rest = tracks.filter((t) => !isPinnedCamera(t));
  const rowShown = showPinnedRow({
    pinned: pins.length,
    rest: rest.map((t) => ({ identity: t.participant.identity, isLocal: t.participant.isLocal })),
    // Only while a shared screen is the enlarged view: Back to gallery
    // brings the row back with the gallery.
    sharing: focusTrack?.source === Track.Source.ScreenShare,
  });
  // Their camera tile; a placeholder (initials) when the camera is off or
  // the track list has not caught up with someone who just came in.
  const pinnedTracks: { trackRef: TrackReferenceOrPlaceholder; role: PinRole }[] = rowShown
    ? pins.map(({ person, role }) => ({
        role,
        trackRef: tracks.find((t) => t.source === Track.Source.Camera && t.participant.identity === person.identity) ?? {
          participant: person,
          source: Track.Source.Camera,
        },
      }))
    : [];
  const mainTracks = rowShown ? rest : tracks;
  const hidden = useHiddenVideos();
  // The presenter's own camera, while their screen is the enlarged view.
  const watchedShare = focusTrack?.source === Track.Source.ScreenShare && isTrackReference(focusTrack) ? focusTrack : null;
  const presenterCam = presenterCamera(
    tracks,
    watchedShare?.participant.identity,
    (id) => hidden.isHidden(id) || (hideSelf && !!watchedShare?.participant.isLocal),
  );
  const carouselTracks = mainTracks.filter((t) => !sameTrack(t, focusTrack) && !(presenterCam && t === presenterCam));
  const clearPin = () => layoutContext.pin.dispatch?.({ msg: 'clear_pin' });

  // Which share takes the stage, and what comes after it (presenterView.ts):
  // a new one is enlarged; the one being watched stays, whoever speaks;
  // someone who went back to the gallery stays there; and when it ends,
  // another share still on, or what was enlarged before, comes back.
  const gone = (t: TrackReferenceOrPlaceholder) =>
    enlargedTileGone({
      focusIdentity: t.participant.identity,
      focusIsLocal: t.participant.isLocal,
      present: participants.map((p) => p.identity),
      isHidden: hidden.isHidden,
      hideSelf,
    });
  const shares = screenShareTracks.filter((t) => t.publication.isSubscribed && !gone(t));
  const shareInfos: ShareInfo[] = shares.map((t) => ({
    sid: t.publication.trackSid,
    identity: t.participant.identity,
    metadata: t.participant.metadata,
    joinedAt: t.participant.joinedAt?.getTime() ?? 0,
  }));
  const pin = (trackReference: TrackReferenceOrPlaceholder) => layoutContext.pin.dispatch?.({ msg: 'set_pin', trackReference });
  const watchShare = (sid: string) => {
    const t = shares.find((s) => s.publication.trackSid === sid);
    if (t) pin(t);
  };
  useEffect(() => {
    const cameraOf = (identity: string) => tracks.find((t) => t.participant.identity === identity && t.source === Track.Source.Camera);
    const move = nextStage(stageMemory.current, {
      shares: shareInfos,
      focus: focusTrack
        ? {
            identity: focusTrack.participant.identity,
            source: focusTrack.source === Track.Source.ScreenShare ? 'screen_share' : 'camera',
            sid: focusTrack.publication?.trackSid,
          }
        : null,
      ownerUserId,
      canShow: (p) => {
        const cam = cameraOf(p.identity);
        return !!cam && !gone(cam);
      },
      now: Date.now(),
    });
    if (move.to === 'share') watchShare(move.sid);
    else if (move.to === 'gallery') clearPin();
    else if (move.to === 'pin') pin(cameraOf(move.pin.identity)!);
    else if (focusTrack && focusTrack.source !== Track.Source.ScreenShare) {
      // The enlarged camera, published again (turned on, or a reconnect).
      const updated = cameraOf(focusTrack.participant.identity);
      if (updated && isTrackReference(updated) && updated.publication.trackSid !== focusTrack.publication?.trackSid) pin(updated);
    }
    // Only when the shares, the enlarged tile or the tracks change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shareInfos.map((s) => s.sid).join(), focusTrack?.publication?.trackSid, tracks]);

  // The enlarged tile must be someone still here and still shown.
  const focusIdentity = focusTrack?.participant.identity;
  const focusIsLocal = focusTrack?.participant.isLocal ?? false;
  const focusGone = enlargedTileGone({
    focusIdentity,
    focusIsLocal,
    present: participants.map((p) => p.identity),
    isHidden: hidden.isHidden,
    hideSelf,
  });
  useEffect(() => {
    // A share that is gone was dealt with above: what comes after it may be
    // another share or an enlarged camera, not always the gallery.
    if (focusGone && focusTrack?.source !== Track.Source.ScreenShare) clearPin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusGone]);

  // Esc goes back to the gallery, unless it is closing something else
  // (a menu, a dialog) or the browser's own fullscreen.
  useEffect(() => {
    if (!focusTrack) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.fullscreenElement) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="dialog"]')) return;
      clearPin();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!focusTrack]);

  const focusName = focusTrack
    ? focusTrack.participant.isLocal
      ? focusTrack.source === Track.Source.ScreenShare
        ? 'Your screen'
        : 'You'
      : `${focusTrack.participant.name || focusTrack.participant.identity}${
          focusTrack.source === Track.Source.ScreenShare ? "'s screen" : ''
        }`
    : '';

  // Several shares: any of them, one at a time.
  const shareName = (t: TrackReferenceOrPlaceholder) =>
    t.participant.isLocal ? 'Your screen' : `${t.participant.name || t.participant.identity}'s screen`;
  const shareSwitch: ReactNode =
    shares.length > 1 ? (
      <span className="neo-share-switch" role="group" aria-label="Shared screens">
        {orderShares(shareInfos, ownerUserId).map((s) => {
          const t = shares.find((x) => x.publication.trackSid === s.sid)!;
          return (
            <button key={s.sid} type="button" className="neo-bar-btn" aria-pressed={watchedShare?.publication.trackSid === s.sid} onClick={() => watchShare(s.sid)}>
              {shareName(t)}
            </button>
          );
        })}
      </span>
    ) : null;
  const others = carouselTracks.filter((t) => !(t.source === Track.Source.ScreenShare && shares.length > 1));

  const main =
    watchedShare && !focusGone ? (
        <div className="lk-focus-layout-wrapper neo-focus-wrapper" data-neo-fullscreen="true">
          <div className="neo-focus-bar" data-neo-focus-bar="true">
            <PresentingControls hideSelf={hideSelf} onToggleHideSelf={onToggleHideSelf} />
            {shareSwitch ?? (
              <span className="neo-focus-bar-label">
                <strong>{focusName}</strong>
              </span>
            )}
            <LayoutMenu prefs={prefs} onPrefs={changePrefs} />
            <StageFullscreenButton />
            <button type="button" className="neo-focus-bar-back" onClick={clearPin}>
              Back to gallery
            </button>
          </div>
          <PresenterStage
            presenter={watchedShare.participant.identity}
            presenterName={watchedShare.participant.name || watchedShare.participant.identity}
            prefs={prefs}
            onPrefs={changePrefs}
            share={
              <FocusLayout trackRef={watchedShare} data-neo-identity={watchedShare.participant.identity} data-neo-source={watchedShare.source} />
            }
            camera={
              presenterCam ? (
                <ParticipantTile
                  trackRef={presenterCam}
                  data-neo-identity={presenterCam.participant.identity}
                  data-neo-source={presenterCam.source}
                />
              ) : null
            }
            others={
              others.length > 0 ? (
                <CarouselLayout tracks={others} orientation="vertical">
                  <NeoTile />
                </CarouselLayout>
              ) : null
            }
          />
        </div>
      ) : focusTrack && !focusGone ? (
        <div className="lk-focus-layout-wrapper neo-focus-wrapper">
          <div className="neo-focus-bar" data-neo-focus-bar="true">
            <span className="neo-focus-bar-label">
              Enlarged on your screen: <strong>{focusName}</strong>
            </span>
            <button type="button" className="neo-focus-bar-back" onClick={clearPin}>
              Back to gallery
            </button>
          </div>
          <FocusLayoutContainer>
            <CarouselLayout tracks={carouselTracks}>
              <NeoTile />
            </CarouselLayout>
            <FocusLayout trackRef={focusTrack} data-neo-identity={focusTrack.participant.identity} data-neo-source={focusTrack.source} />
          </FocusLayoutContainer>
        </div>
      ) : (
        <div className="lk-grid-layout-wrapper">
          <GridLayout tracks={mainTracks}>
            <NeoTile />
          </GridLayout>
        </div>
      );

  // Not watching a share: the way (back) to it, and the presenter's controls.
  const notWatching =
    !(watchedShare && !focusGone) && (shares.length > 0 || presenting) ? (
      <div className="neo-focus-bar neo-share-bar" data-neo-share-bar="true">
        <PresentingControls hideSelf={hideSelf} onToggleHideSelf={onToggleHideSelf} />
        {shareSwitch ??
          (shares.length > 0 ? (
            <button type="button" className="neo-focus-bar-back" onClick={() => watchShare(shareInfos[0].sid)}>
              {shares[0].participant.isLocal ? 'Show your screen' : `Back to ${shareName(shares[0])}`}
            </button>
          ) : null)}
      </div>
    ) : null;

  return (
    <div className="lk-video-conference">
      <LayoutContextProvider value={layoutContext} onWidgetChange={setWidget}>
        <div className="lk-video-conference-inner">
          {notWatching}
          {rowShown ? (
            <div className="neo-pinned-stage">
              <div className="neo-pinned-row" data-neo-pinned-row="true" aria-label="Owner, hosts and moderators" role="group">
                {pinnedTracks.map(({ trackRef, role }) => (
                  <ParticipantTile
                    key={trackRef.participant.identity}
                    trackRef={trackRef}
                    data-neo-identity={trackRef.participant.identity}
                    data-neo-source={trackRef.source}
                    data-neo-pinned={role}
                  />
                ))}
              </div>
              {main}
            </div>
          ) : (
            main
          )}
          {/* LiveKit's bar, with a locked microphone button when it is locked. */}
          <NeoControlBar />
        </div>
        <Chat style={{ display: widget.showChat ? 'grid' : 'none' } as CSSProperties} />
      </LayoutContextProvider>
      {/* No RoomAudioRenderer here, unlike LiveKit's prefab: the room page
          renders one for every layout (phones included), and with this one
          as well a computer played every voice twice, in step: louder
          than on a phone, never quieter. One player per room. */}
      <ConnectionStateToast />
    </div>
  );
}

/** A LiveKit tile that says whose it is. */
function NeoTile() {
  const trackRef = useTrackRefContext();
  return (
    <ParticipantTile
      data-neo-identity={trackRef.participant.identity}
      data-neo-source={trackRef.source}
    />
  );
}

function sameTrack(a?: TrackReferenceOrPlaceholder, b?: TrackReferenceOrPlaceholder): boolean {
  if (!a || !b) return false;
  if (a.participant.identity !== b.participant.identity || a.source !== b.source) return false;
  const sa = a.publication?.trackSid;
  const sb = b.publication?.trackSid;
  return sa === sb;
}
