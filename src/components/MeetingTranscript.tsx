"use client";

// src/components/MeetingTranscript.tsx
//
// The meeting's full captions, shown under "What did I miss?" →
// "Full captions" (MeetingCatchUp), with "Copy all" and "Download" for
// taking minutes. The transcript is what the meeting's pages send while
// captions are on (MeetingScribe), read from GET /api/meeting-transcript,
// plus anything this page heard that the server has not got yet. Only people
// in the meeting can read it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RoomEvent, type Participant, type Room, type TranscriptionSegment } from "livekit-client";
import { mergeTranscript, transcriptText, type TranscriptLine } from "@/lib/transcriptText";

const PANEL_BTN_CLASS =
  "inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1.5 text-xs text-white hover:bg-white/10 disabled:opacity-50";

const REFRESH_MS = 10_000;
// Each refresh asks only for sentences stored since the newest one this page
// has, less this overlap for a sentence another server stored a moment late.
const OVERLAP_MS = 60_000;
const LOCAL_MAX = 20_000;

/**
 * The finished caption sentences this page hears, from the moment it joins,
 * so the full captions are complete up to the last sentence even between the
 * server's 10-second batches. Mount it where it lives as long as the room.
 */
export function useHeardCaptions(room: Room | undefined): TranscriptLine[] {
  const [local, setLocal] = useState<TranscriptLine[]>([]);
  useEffect(() => {
    if (!room) return;
    const seen = new Set<string>();
    const onSegments = (segments: TranscriptionSegment[], participant?: Participant) => {
      const fresh: TranscriptLine[] = [];
      for (const s of segments) {
        if (!s.final || !s.text?.trim() || seen.has(s.id)) continue;
        seen.add(s.id);
        fresh.push({
          id: s.id,
          speaker: participant?.name || participant?.identity?.split("#")[0] || "",
          text: s.text,
          ts: Date.now(),
        });
      }
      if (fresh.length) setLocal((prev) => [...prev, ...fresh].slice(-LOCAL_MAX));
    };
    room.on(RoomEvent.TranscriptionReceived, onSegments);
    return () => {
      room.off(RoomEvent.TranscriptionReceived, onSegments);
    };
  }, [room]);
  return local;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // No clipboard permission (or not a secure page): copy through a hidden box.
    const box = document.createElement("textarea");
    box.value = text;
    box.setAttribute("readonly", "");
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.appendChild(box);
    box.select();
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    box.remove();
    return ok;
  }
}

/** The full captions so far, refreshed every 10 s while shown. */
export function FullCaptions({ roomName, heard }: { roomName: string; heard: readonly TranscriptLine[] }) {
  const server = useRef<TranscriptLine[]>([]);
  const [serverLines, setServerLines] = useState<TranscriptLine[]>([]);
  const [trimmed, setTrimmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const atBottom = useRef(true);

  const load = useCallback(async () => {
    try {
      // A day-long meeting has thousands of sentences: after the first load,
      // fetch only the new ones and add them to what this page already has.
      const newest = server.current.reduce((m, l) => Math.max(m, l.ts), 0);
      const since = newest ? `&since=${newest - OVERLAP_MS}` : "";
      const r = await fetch(`/api/meeting-transcript?room=${encodeURIComponent(roomName)}${since}`, { cache: "no-store" });
      const data = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; trimmed?: boolean; lines?: TranscriptLine[] };
      if (!r.ok || !data.ok) {
        setError(data.error || `The captions could not be loaded (${r.status}).`);
        return;
      }
      setError(null);
      const got = Array.isArray(data.lines) ? data.lines : [];
      const merged = mergeTranscript(server.current, got);
      if (merged.length !== server.current.length || !newest) {
        server.current = merged;
        setServerLines(merged);
      }
      setTrimmed(Boolean(data.trimmed));
    } catch {
      setError("The captions could not be loaded. Check your connection.");
    } finally {
      setLoading(false);
    }
  }, [roomName]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const lines = useMemo(() => mergeTranscript(serverLines, heard), [serverLines, heard]);
  const text = useMemo(() => transcriptText(lines), [lines]);

  // Follow the newest sentence while the reader is at the bottom.
  useEffect(() => {
    const el = listRef.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [lines.length]);

  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote(null), 3000);
  };

  const onCopy = async () => {
    if (!lines.length) return;
    flash((await copyText(text)) ? `Copied ${lines.length.toLocaleString()} lines` : "Copy failed: select the text and copy it instead");
  };

  const onDownload = () => {
    if (!lines.length) return;
    const blob = new Blob([text + "\n"], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `captions-${roomName}-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <section aria-label="Full captions" className="flex min-h-0 flex-1 flex-col gap-2">
      <div
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        tabIndex={0}
        aria-label="Captions text"
        className="max-h-[min(50vh,460px)] min-h-[120px] select-text overflow-y-auto whitespace-pre-wrap rounded-md border border-white/10 bg-black/30 p-2 text-sm leading-relaxed text-white/90"
      >
        {lines.length
          ? text
          : error
            ? null
            : loading
              ? "Loading…"
              : "No captions yet. They are written while captions are on, so ask the host to turn on captions (CC)."}
      </div>
      {error && (
        <p role="alert" className="text-xs text-rose-300">
          {error}
        </p>
      )}
      {trimmed && (
        <p className="text-xs text-amber-200/90">
          This meeting is very long, so only about its latest day of captions is kept. Everything this page has loaded
          or heard is still here.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={PANEL_BTN_CLASS} onClick={() => void onCopy()} disabled={!lines.length}>
          Copy all
        </button>
        <button type="button" className={PANEL_BTN_CLASS} onClick={onDownload} disabled={!lines.length}>
          Download (.txt)
        </button>
        <span aria-live="polite" className="text-xs text-emerald-300">
          {note}
        </span>
        <span className="ml-auto text-xs text-white/45">{lines.length ? `${lines.length.toLocaleString()} lines` : ""}</span>
      </div>
    </section>
  );
}
