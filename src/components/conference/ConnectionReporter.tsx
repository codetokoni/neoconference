"use client";

// src/components/conference/ConnectionReporter.tsx
//
// Inside <LiveKitRoom>: tells the server each time LiveKit had to reconnect
// this page, and what it saw (src/lib/connectionReport.ts). Renders nothing.

import { useEffect } from "react";
import { useRoomContext } from "@livekit/components-react";
import { DisconnectReason, RoomEvent, setLogExtension, type LogLevel } from "livekit-client";
import { ConnectionRecorder, LAG_TICK, type ConnReport } from "@/lib/connectionReport";

// setLogExtension wraps LiveKit's loggers each time it is called, so it is
// installed once per page and passes lines to whichever recorder is current.
let current: ConnectionRecorder | null = null;
let installed = false;
function installLogTap() {
  if (installed) return;
  installed = true;
  try {
    setLogExtension((level: LogLevel, msg: string, context?: object) => {
      current?.log(level as number, msg, context);
    });
  } catch {
    // Reports go without LiveKit's lines.
  }
}

function post(report: ConnReport) {
  void fetch("/api/conn-report", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(report),
    keepalive: true,
  }).catch(() => {});
}

export default function ConnectionReporter({ slug, selective }: { slug: string; selective: boolean }) {
  const room = useRoomContext();

  useEffect(() => {
    if (!room || !slug) return;
    installLogTap();
    const rec = new ConnectionRecorder(slug, post, () => {
      const people = Array.from(room.remoteParticipants.values());
      return {
        people: room.numParticipants || people.length + 1,
        tracks: people.reduce(
          (n, p) => n + Array.from(p.trackPublications.values()).filter((t) => t.isSubscribed).length,
          0,
        ),
        quality: room.localParticipant?.connectionQuality ?? null,
        selective,
      };
    });
    current = rec;

    const tick = window.setInterval(() => rec.tick(), LAG_TICK);
    let observer: PerformanceObserver | null = null;
    try {
      if (typeof PerformanceObserver !== "undefined" && PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
        const origin = performance.now();
        observer = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) rec.longTask(Math.round(e.startTime - origin), e.duration);
        });
        observer.observe({ type: "longtask", buffered: false });
      }
    } catch {
      observer = null;
    }
    const onVisibility = () => {
      if (document.visibilityState === "hidden") rec.hidden();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const onReconnecting = () => rec.reconnecting();
    const onReconnected = () => rec.reconnected();
    const onDisconnected = (reason?: DisconnectReason) => {
      const name = reason == null ? "UNKNOWN" : (DisconnectReason[reason] ?? String(reason));
      rec.disconnected(name);
    };
    // A full restart emits Reconnecting; a quick resume of the signal
    // connection emits only SignalReconnecting. Both end in Reconnected.
    room.on(RoomEvent.Reconnecting, onReconnecting);
    room.on(RoomEvent.SignalReconnecting, onReconnecting);
    room.on(RoomEvent.Reconnected, onReconnected);
    room.on(RoomEvent.Disconnected, onDisconnected);

    return () => {
      room.off(RoomEvent.Reconnecting, onReconnecting);
      room.off(RoomEvent.SignalReconnecting, onReconnecting);
      room.off(RoomEvent.Reconnected, onReconnected);
      room.off(RoomEvent.Disconnected, onDisconnected);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(tick);
      observer?.disconnect();
      if (current === rec) current = null;
    };
  }, [room, slug, selective]);

  return null;
}
