// src/components/conference/screenShare.ts
//
// Starting, changing and stopping a shared screen (the browser's side).
//
// The screen, its sound, the camera and the microphone are four separate
// publications of one person. Sharing touches only the first two: the
// microphone is never changed here, and the camera only when the person
// pressed "Turn on camera and share".
//
//   order       the picker first, the camera last. A cancelled picker or a
//               failed share has then changed nothing that needs undoing, and
//               the picker still counts as answering the click.
//   one at once a second click while the picker is open does nothing.
//   permission  asked again after the picker closes: a moderator may have
//               locked the meeting while it was open. (LiveKit refuses a
//               locked person's screen anyway; this stops the capture and
//               says why.)
//   the end     from our button, the browser's own "Stop sharing" bar, or the
//               shared window closing: picture and sound both go, once.
//
// No React (useScreenShare.ts is the room's hook), so the browser tests run
// it with a stand-in participant (tests/unit/screen-share.spec.ts).

import { Track, type LocalParticipant, type LocalTrack } from 'livekit-client';
import { camPermitted, enableCamera } from './micLockClient';

const SCREEN_SHARE = 3; // LiveKit's TrackSource.SCREEN_SHARE

type Perms = { canPublish?: boolean; canPublishSources?: number[] } | undefined;

/** Whether LiveKit lets this participant share a screen. No permissions yet: no, as LiveKit's own bar. */
export function screenPermitted(perms: Perms): boolean {
  if (!perms || perms.canPublish === false) return false;
  const list = (perms.canPublishSources ?? []).map(Number);
  return list.length === 0 || list.includes(SCREEN_SHARE);
}

/** Phone browsers (every iPhone's among them) cannot capture the screen. */
export function shareSupported(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';
}

export const SHARE_UNSUPPORTED_MESSAGE =
  'This browser cannot share its screen. You can share from a computer, or from the Android app. You still see what others share here.';
export const SHARE_LOCKED_MESSAGE = 'Screen sharing is locked. An Owner, Host, or Moderator can unlock it.';
export const SHARE_FAILED_MESSAGE = 'Your screen could not be shared. Nothing else has changed. Try again.';
export const SHARE_BLOCKED_MESSAGE =
  'Your computer did not allow the screen to be captured. Allow your browser to record the screen in the system settings, then try again.';
export const CAMERA_FAILED_MESSAGE = 'Your screen is shared. The camera did not start: check it is allowed and not in use.';

export type ShareOutcome =
  | { ok: true; camera: 'untouched' | 'on' | 'failed' }
  | { ok: false; reason: 'busy' | 'cancelled' | 'unsupported' | 'locked' | 'blocked' | 'failed'; message?: string };

interface Attempt {
  busy: boolean;
  /** Raised by every stop, so a start still under way knows it was called off. */
  stops: number;
}
const attempts = new WeakMap<object, Attempt>();
const attemptOf = (lp: object): Attempt => {
  let a = attempts.get(lp);
  if (!a) attempts.set(lp, (a = { busy: false, stops: 0 }));
  return a;
};

const permsOf = (lp: LocalParticipant) => lp.permissions as Perms;

// surfaceSwitching keeps Chrome's own "Share this tab instead" button.
const CAPTURE = { audio: true, selfBrowserSurface: 'include', surfaceSwitching: 'include' } as const;

function refusal(e: unknown): ShareOutcome {
  const name = (e as { name?: string } | null)?.name ?? '';
  const text = String((e as { message?: string } | null)?.message ?? '');
  // Closing the picker and a system-wide block are the same error; only its
  // words differ ("Permission denied by system").
  if (name === 'NotAllowedError' && /system/i.test(text)) return { ok: false, reason: 'blocked', message: SHARE_BLOCKED_MESSAGE };
  if (name === 'NotAllowedError' || name === 'AbortError') return { ok: false, reason: 'cancelled' };
  return { ok: false, reason: 'failed', message: SHARE_FAILED_MESSAGE };
}

/** When the capture ends by itself, the share ends whole: picture and sound. */
function endWith(lp: LocalParticipant, track: LocalTrack): void {
  const media = track.mediaStreamTrack;
  media.addEventListener(
    'ended',
    () => {
      // Another source took its place (changeSource): not the end.
      const now = lp.getTrackPublication(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
      if (now && now !== media) return;
      void stopShare(lp);
    },
    { once: true },
  );
}

/** Share a screen, window or tab the person picks; with their camera only if asked. */
export async function startShare(lp: LocalParticipant, opts: { withCamera?: boolean } = {}): Promise<ShareOutcome> {
  const a = attemptOf(lp);
  if (a.busy) return { ok: false, reason: 'busy' };
  if (!shareSupported()) return { ok: false, reason: 'unsupported', message: SHARE_UNSUPPORTED_MESSAGE };
  if (!screenPermitted(permsOf(lp))) return { ok: false, reason: 'locked', message: SHARE_LOCKED_MESSAGE };
  if (lp.getTrackPublication(Track.Source.ScreenShare)?.track) return { ok: false, reason: 'busy' };
  a.busy = true;
  const stopsBefore = a.stops;
  const calledOff = () => a.stops !== stopsBefore;
  let tracks: LocalTrack[] = [];
  try {
    try {
      tracks = await lp.createScreenTracks({ ...CAPTURE });
    } catch (e) {
      return refusal(e);
    }
    const drop = () => tracks.forEach((t) => t.stop());
    if (calledOff()) {
      drop();
      return { ok: false, reason: 'cancelled' };
    }
    if (!screenPermitted(permsOf(lp))) {
      drop();
      return { ok: false, reason: 'locked', message: SHARE_LOCKED_MESSAGE };
    }
    const video = tracks.find((t) => t.kind === Track.Kind.Video);
    // Stopped from the browser's bar before it was even sent.
    if (!video || video.mediaStreamTrack.readyState === 'ended') {
      drop();
      return { ok: false, reason: 'cancelled' };
    }
    endWith(lp, video);
    try {
      for (const t of tracks) await lp.publishTrack(t);
    } catch {
      await Promise.all(tracks.map((t) => lp.unpublishTrack(t).catch(() => undefined)));
      drop();
      return screenPermitted(permsOf(lp))
        ? { ok: false, reason: 'failed', message: SHARE_FAILED_MESSAGE }
        : { ok: false, reason: 'locked', message: SHARE_LOCKED_MESSAGE };
    }
    // Stopped, or the window closed, while it was being sent.
    if (calledOff() || String(video.mediaStreamTrack.readyState) === 'ended') {
      await Promise.all(tracks.map((t) => lp.unpublishTrack(t).catch(() => undefined)));
      drop();
      return { ok: false, reason: 'cancelled' };
    }
  } finally {
    a.busy = false;
  }
  if (!opts.withCamera || lp.isCameraEnabled) return { ok: true, camera: 'untouched' };
  // The share stands whatever the camera does.
  if (!camPermitted(permsOf(lp))) return { ok: true, camera: 'failed' };
  await enableCamera(lp, true);
  return { ok: true, camera: lp.isCameraEnabled ? 'on' : 'failed' };
}

/** Stop sharing: picture and sound, and the capture behind them. Camera and microphone stay as they are. */
export async function stopShare(lp: LocalParticipant): Promise<void> {
  attemptOf(lp).stops++;
  const sources = [Track.Source.ScreenShare, Track.Source.ScreenShareAudio];
  await Promise.all(
    sources.map(async (s) => {
      const track = lp.getTrackPublication(s)?.track as LocalTrack | undefined;
      if (!track) return;
      await lp.unpublishTrack(track).catch(() => undefined);
      // Also a capture handed over by changeSource, which LiveKit treats as ours to stop.
      track.mediaStreamTrack.stop();
    }),
  );
}

/** The same share now shows something else. */
export const SOURCE_CHANGED_EVENT = 'neo:share-source';

/**
 * Share something else without the share ending for anyone: the same
 * publication carries the new picture. Cancelling the picker keeps what is shared.
 */
export async function changeSource(lp: LocalParticipant): Promise<ShareOutcome> {
  const a = attemptOf(lp);
  if (a.busy) return { ok: false, reason: 'busy' };
  const pub = lp.getTrackPublication(Track.Source.ScreenShare);
  if (!pub?.track) return { ok: false, reason: 'failed', message: SHARE_FAILED_MESSAGE };
  a.busy = true;
  const stopsBefore = a.stops;
  try {
    let fresh: LocalTrack[];
    try {
      fresh = await lp.createScreenTracks({ ...CAPTURE });
    } catch (e) {
      return refusal(e);
    }
    const video = fresh.find((t) => t.kind === Track.Kind.Video);
    const audio = fresh.find((t) => t.kind === Track.Kind.Audio);
    const drop = () => fresh.forEach((t) => t.stop());
    const current = lp.getTrackPublication(Track.Source.ScreenShare)?.track as LocalTrack | undefined;
    if (!video || !current || a.stops !== stopsBefore || !screenPermitted(permsOf(lp))) {
      drop();
      return { ok: false, reason: 'cancelled' };
    }
    try {
      const old = current.mediaStreamTrack;
      await current.replaceTrack(video.mediaStreamTrack, true);
      endWith(lp, current);
      old.stop();
      const oldAudio = lp.getTrackPublication(Track.Source.ScreenShareAudio)?.track as LocalTrack | undefined;
      if (oldAudio) {
        await lp.unpublishTrack(oldAudio);
        oldAudio.mediaStreamTrack.stop();
      }
      if (audio) await lp.publishTrack(audio);
      // LiveKit says nothing of a changed source, and what is shared decides what we warn about.
      window.dispatchEvent(new CustomEvent(SOURCE_CHANGED_EVENT));
      return { ok: true, camera: 'untouched' };
    } catch {
      drop();
      return { ok: false, reason: 'failed', message: SHARE_FAILED_MESSAGE };
    }
  } finally {
    a.busy = false;
  }
}

/** What is shared: a whole screen shows everything on it, this page's previews too. */
export function sharedSurface(lp: LocalParticipant | null | undefined): 'monitor' | 'window' | 'browser' | null {
  const media = lp?.getTrackPublication?.(Track.Source.ScreenShare)?.track?.mediaStreamTrack;
  const s = (media?.getSettings?.() as { displaySurface?: string } | undefined)?.displaySurface;
  return s === 'monitor' || s === 'window' || s === 'browser' ? s : null;
}
