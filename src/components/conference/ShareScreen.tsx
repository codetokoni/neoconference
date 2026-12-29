'use client';

// The room's screen-sharing controls (the work is screenShare.ts).
//
//   ShareScreenButton   in the computer's control bar, where LiveKit's was.
//   askToShare()        what every "Share screen" does: stop if sharing; else
//                       start, asking about the camera first when it is off.
//                       A camera never turns on without that button pressed.
//   ShareScreenHost     mounted once in the room: that question, and why a
//                       share did not start.
//   PresentingControls  shown to whoever is sharing: that they are, Stop
//                       sharing, and what they need while they present.

import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { RoomEvent, Track, type LocalParticipant } from 'livekit-client';
import { Eye, EyeOff, Mic, MicOff, MonitorUp, MonitorX, RefreshCw, Sparkles, Video, VideoOff } from 'lucide-react';
import { camPermitted, enableCamera, enableMicrophone, useCamLocked, useMicLocked } from './micLockClient';
import {
  CAMERA_FAILED_MESSAGE,
  changeSource,
  screenPermitted,
  sharedSurface,
  shareSupported,
  SOURCE_CHANGED_EVENT,
  SHARE_LOCKED_MESSAGE,
  SHARE_UNSUPPORTED_MESSAGE,
  startShare,
  stopShare,
  type ShareOutcome,
} from './screenShare';

/** Ask the host component to put the camera question; detail: none. */
const ASK_EVENT = 'neo:share-ask';
/** Say something about sharing; detail: the words. */
export const SHARE_NOTICE_EVENT = 'neo:share-notice';
/** Opens the Video Effects panel (VideoEffectsPanel.tsx). */
export const OPEN_EFFECTS_EVENT = 'neo:open-effects';

const say = (text: string | undefined) => {
  if (text) window.dispatchEvent(new CustomEvent(SHARE_NOTICE_EVENT, { detail: text }));
};

function report(o: ShareOutcome): void {
  if (o.ok) {
    if (o.camera === 'failed') say(CAMERA_FAILED_MESSAGE);
  } else say(o.message);
}

/** "Share screen", wherever it is pressed. Must be called from the click itself: the picker needs it. */
export function askToShare(lp: LocalParticipant | null | undefined): void {
  if (!lp) return;
  if (lp.getTrackPublication(Track.Source.ScreenShare)?.track) {
    void stopShare(lp);
    return;
  }
  if (!shareSupported()) return say(SHARE_UNSUPPORTED_MESSAGE);
  const perms = lp.permissions as Parameters<typeof screenPermitted>[0];
  if (!screenPermitted(perms)) return say(SHARE_LOCKED_MESSAGE);
  // On: it stays on. Not theirs to turn on: nothing to ask.
  if (lp.isCameraEnabled || !camPermitted(perms)) {
    void startShare(lp).then(report);
    return;
  }
  window.dispatchEvent(new CustomEvent(ASK_EVENT));
}

export interface ScreenShareState {
  /** This person's screen is being shared now. */
  sharing: boolean;
  /** The server lets them share. */
  permitted: boolean;
  /** What is shared, when the browser says. */
  surface: ReturnType<typeof sharedSurface>;
}

/** Follows LiveKit: what is published, and what the server permits. */
export function useScreenShare(): ScreenShareState {
  const room = useRoomContext();
  const read = useCallback(
    (): ScreenShareState => ({
      sharing: !!room?.localParticipant?.getTrackPublication?.(Track.Source.ScreenShare)?.track,
      permitted: screenPermitted(room?.localParticipant?.permissions as Parameters<typeof screenPermitted>[0]),
      surface: sharedSurface(room?.localParticipant),
    }),
    [room],
  );
  const [state, setState] = useState(read);
  useEffect(() => {
    if (!room) return;
    const update = () => setState((s) => {
      const n = read();
      return n.sharing === s.sharing && n.permitted === s.permitted && n.surface === s.surface ? s : n;
    });
    update();
    const events = [RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.ParticipantPermissionsChanged, RoomEvent.Connected, RoomEvent.Reconnected];
    events.forEach((e) => room.on(e, update));
    window.addEventListener(SOURCE_CHANGED_EVENT, update);
    return () => {
      events.forEach((e) => room.off(e, update));
      window.removeEventListener(SOURCE_CHANGED_EVENT, update);
    };
  }, [room, read]);
  return state;
}

/* ------------------------------------------------------------------ */

/** In the control bar, between Camera and Leave. Not there while the server takes sharing away. */
export function ShareScreenButton() {
  const { localParticipant } = useLocalParticipant();
  const { sharing, permitted } = useScreenShare();
  if (!permitted && !sharing) return null;
  return (
    <button
      type="button"
      className="lk-button"
      // MobileMoreMenu finds the button by this, and phones' CSS folds it there.
      data-lk-source="screen_share"
      data-lk-enabled={sharing ? 'true' : 'false'}
      aria-pressed={sharing}
      aria-label={sharing ? 'Stop sharing' : 'Share screen'}
      onClick={() => askToShare(localParticipant)}
    >
      {sharing ? <MonitorX aria-hidden width={16} height={16} /> : <MonitorUp aria-hidden width={16} height={16} />}
      <span className="max-[760px]:hidden">{sharing ? 'Stop sharing' : 'Share screen'}</span>
    </button>
  );
}

/* ------------------------------------------------------------------ */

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

const NOTICE_MS = 7000;

export default function ShareScreenHost() {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const top = useTopLayer();
  const firstRef = useRef<HTMLButtonElement>(null);
  const backTo = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const onAsk = () => {
      backTo.current = document.activeElement as HTMLElement | null;
      setAsking(true);
    };
    const onNotice = (e: Event) => setNotice(String((e as CustomEvent).detail || '') || null);
    window.addEventListener(ASK_EVENT, onAsk);
    window.addEventListener(SHARE_NOTICE_EVENT, onNotice);
    return () => {
      window.removeEventListener(ASK_EVENT, onAsk);
      window.removeEventListener(SHARE_NOTICE_EVENT, onNotice);
    };
  }, []);
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(t);
  }, [notice]);

  // Locked while sharing or while the question is open. LiveKit takes the
  // tracks down itself; this ends the capture and the question too.
  useEffect(() => {
    if (!room) return;
    const onPerms = () => {
      const lp = room.localParticipant;
      if (screenPermitted(lp?.permissions as Parameters<typeof screenPermitted>[0])) return;
      setAsking(false);
      if (lp?.getTrackPublication?.(Track.Source.ScreenShare)?.track) {
        void stopShare(lp);
        setNotice(SHARE_LOCKED_MESSAGE);
      }
    };
    room.on(RoomEvent.ParticipantPermissionsChanged, onPerms);
    return () => {
      room.off(RoomEvent.ParticipantPermissionsChanged, onPerms);
    };
  }, [room]);

  const close = useCallback(() => {
    setAsking(false);
    backTo.current?.focus?.();
  }, []);
  useEffect(() => {
    if (!asking) return;
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [asking, close]);

  const go = (withCamera: boolean) => {
    setAsking(false);
    if (localParticipant) void startShare(localParticipant, { withCamera }).then(report);
  };

  if (!top) return null;
  return createPortal(
    <>
      {asking ? (
        <div className="neo-share-ask-back" onClick={(e) => e.target === e.currentTarget && close()}>
          <div role="dialog" aria-modal="true" aria-labelledby="neo-share-ask-title" className="neo-share-ask">
            <h2 id="neo-share-ask-title">Your camera is off</h2>
            <p>People can see your face beside your screen while you present.</p>
            <button ref={firstRef} type="button" className="neo-share-ask-main" onClick={() => go(true)}>
              Turn on camera and share
            </button>
            <button type="button" className="neo-share-ask-other" onClick={() => go(false)}>
              Share screen only
            </button>
            <button type="button" className="neo-share-ask-cancel" onClick={close}>
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      <div role="status" aria-live="polite" data-share-notice="" className="neo-share-notice" data-on={notice ? 'true' : 'false'}>
        {notice}
      </div>
    </>,
    top,
  );
}

/* ------------------------------------------------------------------ */

const SURFACE_WORDS = { monitor: 'your whole screen', window: 'a window', browser: 'a tab' } as const;

/** For the person sharing, whichever view they are in. */
export function PresentingControls({ hideSelf, onToggleHideSelf }: { hideSelf?: boolean; onToggleHideSelf?: () => void }) {
  const { localParticipant, isMicrophoneEnabled, isCameraEnabled } = useLocalParticipant();
  const { sharing, surface } = useScreenShare();
  const micLocked = useMicLocked();
  const camLocked = useCamLocked();
  if (!sharing || !localParticipant) return null;
  return (
    <div className="neo-presenting" role="toolbar" aria-label="You are presenting" data-neo-presenting="true">
      <span className="neo-presenting-status">
        <span className="neo-presenting-dot" aria-hidden />
        You are sharing {surface ? SURFACE_WORDS[surface] : 'your screen'}
      </span>
      <button type="button" className="neo-bar-btn neo-bar-stop" onClick={() => void stopShare(localParticipant)}>
        <MonitorX aria-hidden width={15} height={15} />
        Stop sharing
      </button>
      {shareSupported() ? (
        <button type="button" className="neo-bar-btn" title="Share something else" onClick={() => void changeSource(localParticipant).then(report)}>
          <RefreshCw aria-hidden width={15} height={15} />
          <span>Change</span>
        </button>
      ) : null}
      <button
        type="button"
        className="neo-bar-btn neo-bar-icon"
        aria-label={isMicrophoneEnabled ? 'Mute microphone' : 'Unmute microphone'}
        aria-pressed={isMicrophoneEnabled}
        disabled={micLocked && !isMicrophoneEnabled}
        onClick={() => void enableMicrophone(localParticipant, !isMicrophoneEnabled)}
      >
        {isMicrophoneEnabled ? <Mic aria-hidden width={15} height={15} /> : <MicOff aria-hidden width={15} height={15} />}
      </button>
      <button
        type="button"
        className="neo-bar-btn neo-bar-icon"
        aria-label={isCameraEnabled ? 'Turn camera off' : 'Turn camera on'}
        aria-pressed={isCameraEnabled}
        disabled={camLocked && !isCameraEnabled}
        onClick={() => void enableCamera(localParticipant, !isCameraEnabled)}
      >
        {isCameraEnabled ? <Video aria-hidden width={15} height={15} /> : <VideoOff aria-hidden width={15} height={15} />}
      </button>
      {camLocked ? null : (
        <button type="button" className="neo-bar-btn neo-bar-icon" aria-label="Video effects" title="Video effects" onClick={() => window.dispatchEvent(new CustomEvent(OPEN_EFFECTS_EVENT))}>
          <Sparkles aria-hidden width={15} height={15} />
        </button>
      )}
      {onToggleHideSelf ? (
        <button type="button" className="neo-bar-btn neo-bar-icon" aria-label={hideSelf ? 'Show me' : 'Hide me'} title={hideSelf ? 'Show me' : 'Hide me on my screen'} onClick={onToggleHideSelf}>
          {hideSelf ? <Eye aria-hidden width={15} height={15} /> : <EyeOff aria-hidden width={15} height={15} />}
        </button>
      ) : null}
    </div>
  );
}
