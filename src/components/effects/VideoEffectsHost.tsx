'use client';

// Video Effects in the meeting, mounted once inside the room:
//
//   - puts the chosen look on every camera this room opens, before it is sent
//   - opens the panel (openVideoEffects(), from any button)
//   - says so, and asks, when the background cannot be kept in place

import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocalParticipant, useRoomContext } from '@livekit/components-react';
import { RoomEvent, Track } from 'livekit-client';
import { Sparkles } from 'lucide-react';
import { changeSource, sharedSurface } from '@/components/conference/screenShare';
import { OPEN_EFFECTS_EVENT, useScreenShare } from '@/components/conference/ShareScreen';
import { useCamLocked } from '@/components/conference/micLockClient';
import { videoEffects } from '@/lib/effects/controller';
import { backgroundActive, effectNeeds } from '@/lib/effects/settings';
import VideoEffectsPanel, { useTopLayer } from './VideoEffectsPanel';
import { useVideoEffects } from './useEffectsPreview';

export const openVideoEffects = () => window.dispatchEvent(new CustomEvent(OPEN_EFFECTS_EVENT));

/** In the control bar, beside the camera. */
export function VideoEffectsButton() {
  const { applied } = useVideoEffects();
  const camLocked = useCamLocked();
  const on = effectNeeds(applied).any;
  if (camLocked) return null;
  return (
    <button type="button" className="lk-button neo-fx-button" data-on={on ? 'true' : 'false'} aria-label={on ? 'Video effects (on)' : 'Video effects'} title="Video effects" onClick={openVideoEffects}>
      <Sparkles aria-hidden width={16} height={16} color={on ? 'var(--lk-accent-bg, #22d3ee)' : undefined} />
    </button>
  );
}

export default function VideoEffectsHost({ slug, deviceId }: { slug: string; deviceId?: string }) {
  const room = useRoomContext();
  const { localParticipant, isCameraEnabled, cameraTrack } = useLocalParticipant();
  const { sharing } = useScreenShare();
  const { applied, status } = useVideoEffects();
  const top = useTopLayer();
  const [open, setOpen] = useState(false);
  const [camera, setCamera] = useState<MediaStreamTrack | null>(null);

  // Before the room connects, so before it opens the camera.
  useEffect(() => {
    if (!room) return;
    videoEffects.open(slug);
    return videoEffects.attach(room);
  }, [room, slug]);

  // The camera now on, for the preview: also after another one is chosen, or a reconnect.
  const look = useCallback(() => setCamera(videoEffects.rawCamera()), []);
  const track = cameraTrack?.track;
  useEffect(() => {
    look();
    if (!room) return;
    const events = [RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.ActiveDeviceChanged, RoomEvent.Reconnected];
    events.forEach((e) => room.on(e, look));
    track?.on('restarted' as never, look as never);
    return () => {
      events.forEach((e) => room.off(e, look));
      track?.off('restarted' as never, look as never);
    };
  }, [room, track, isCameraEnabled, look]);

  useEffect(() => {
    const show = () => {
      look();
      setOpen(true);
    };
    window.addEventListener(OPEN_EFFECTS_EVENT, show);
    return () => window.removeEventListener(OPEN_EFFECTS_EVENT, show);
  }, [look]);

  const wholeScreen = sharing && !!localParticipant?.getTrackPublication(Track.Source.ScreenShare)?.track && sharedSurface(localParticipant) === 'monitor';
  const stuck = !!camera && backgroundActive(applied.background) && (status.person === 'failed' || !status.supported);

  return (
    <>
      <VideoEffectsPanel
        open={open}
        onClose={() => setOpen(false)}
        slug={slug}
        camera={camera}
        deviceId={deviceId}
        wholeScreenShared={wholeScreen}
        onShareLess={() => localParticipant && void changeSource(localParticipant)}
      />
      {stuck && !open && top
        ? createPortal(
            <div className="neo-fx-guard" role="alert" data-neo-effects-guard="">
              <p>
                <strong>People can&apos;t see you right now.</strong> You could not be separated from your background, so your camera shows only the background. Your sound and any screen you share go on as usual.
              </p>
              <div>
                <button type="button" onClick={() => videoEffects.retry()}>
                  Try again
                </button>
                <button type="button" onClick={() => void videoEffects.withoutBackground()}>
                  Show my camera without a background
                </button>
              </div>
            </div>,
            top,
          )
        : null}
    </>
  );
}
