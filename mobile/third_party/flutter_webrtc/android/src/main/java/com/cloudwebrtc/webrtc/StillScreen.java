package com.cloudwebrtc.webrtc;

import android.os.Handler;

import org.webrtc.SurfaceTextureHelper;
import org.webrtc.VideoFrame;
import org.webrtc.VideoSink;

/**
 * Sends the last picture of a shared screen again when nothing on it moves.
 *
 * Android gives a picture only when the screen changes. Somebody who joins, or
 * whose view of the share is switched on again, needs a picture to start from,
 * so they saw black until something moved: half a minute, with only the clock.
 */
public final class StillScreen implements VideoSink {
    private static final long EVERY_MS = 1000;

    private final SurfaceTextureHelper helper;
    private final VideoSink next;
    private final Handler handler;
    private final Runnable again = this::again;

    // Only on the helper's thread.
    private boolean any;
    private long pictureNs;
    private long sentNs;

    public StillScreen(SurfaceTextureHelper helper, VideoSink next) {
        this.helper = helper;
        this.next = next;
        this.handler = helper.getHandler();
    }

    public void start() {
        handler.removeCallbacks(again);
        handler.postDelayed(again, EVERY_MS);
    }

    public void stop() {
        handler.removeCallbacks(again);
    }

    private void again() {
        handler.postDelayed(again, EVERY_MS);
        // A little under, or a timer that is a touch early waits twice as long.
        if (any && System.nanoTime() - sentNs > (EVERY_MS - 100) * 1_000_000L) helper.forceFrame();
    }

    @Override
    public void onFrame(VideoFrame frame) {
        final boolean repeated = any && frame.getTimestampNs() == pictureNs;
        any = true;
        pictureNs = frame.getTimestampNs();
        sentNs = System.nanoTime();
        // With its old time, WebRTC would take it for a picture it has had.
        next.onFrame(repeated ? new VideoFrame(frame.getBuffer(), frame.getRotation(), sentNs) : frame);
    }
}
