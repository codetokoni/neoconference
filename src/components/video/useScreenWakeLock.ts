"use client";

import { useEffect } from "react";

/**
 * Keeps the phone screen from auto-locking while `active` (a participant's
 * camera is on). A locked phone stops sending its camera: on 19 Dec 2026
 * FALA participants kept going black on the boards and dropping off the
 * queue a minute or so after joining, because the join page, unlike the
 * meeting room (BackgroundContinuity), never asked for a wake lock.
 *
 * The browser drops the lock whenever the tab is hidden; it is asked for
 * again when the tab is visible and on the next tap. Unsupported browsers
 * and refusals are silent: the page works as before.
 */
export function useScreenWakeLock(active: boolean): void {
  useEffect(() => {
    if (!active || typeof navigator === "undefined" || !("wakeLock" in navigator)) return;

    let sentinel: WakeLockSentinel | null = null;
    let cancelled = false;

    const acquire = async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      if (sentinel && !sentinel.released) return;
      try {
        const s = await navigator.wakeLock.request("screen");
        if (cancelled) {
          s.release().catch(() => {});
          return;
        }
        sentinel = s;
      } catch {
        /* not allowed right now (hidden tab, battery saver, old iOS) */
      }
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") void acquire();
    };

    void acquire();
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pointerdown", acquire);

    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pointerdown", acquire);
      sentinel?.release().catch(() => {});
      sentinel = null;
    };
  }, [active]);
}
