"use client";

// src/components/MeetingTranscript.tsx
//
// "Transcript" in a meeting: a toolbar button that opens the whole caption
// transcript so far, with "Copy all" and "Download". The transcript is what
// the meeting's pages send while captions are on (MeetingScribe), read from
// GET /api/meeting-transcript, plus anything this page heard that the server
// has not got yet. Only people in the meeting can read it.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRoomContext, useRoomInfo } from "@livekit/components-react";
import { RoomEvent, type Participant, type TranscriptionSegment } from "livekit-client";
import { mergeTranscript, transcriptText, type TranscriptLine } from "@/lib/transcriptText";

const TOOLBAR_BTN_CLASS =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-transparent px-2.5 py-1.5 text-xs text-neutral-200 hover:bg-white/10 hover:border-white/25 active:scale-[0.98] transition";
const PANEL_BTN_CLASS =
  "inline-flex items-center gap-1.5 rounded-md border border-white/15 px-2.5 py-1.5 text-xs text-white hover:bg-white/10 disabled:opacity-50";

const REFRESH_MS = 10_000;
const LOCAL_MAX = 20_000;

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

export default function MeetingTranscript() {
  const { name: roomName } = useRoomInfo();
  const room = useRoomContext();
  const [open, setOpen] = useState(false);
  const [server, setServer] = useState<TranscriptLine[]>([]);
  const [local, setLocal] = useState<TranscriptLine[]>([]);
  const [full, setFull] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  // What this page hears, from the moment it joins, so the panel is complete
  // up to the last sentence even between the server's 10-second batches.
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

  const load = useCallback(async () => {
    if (!roomName) return;
    setLoading(true);
    try {
      const r = await fetch(`/api/meeting-transcript?room=${encodeURIComponent(roomName)}`, { cache: "no-store" });
      const data = (await r.json().catch(() => ({}))) as { ok?: boolean; error?: string; full?: boolean; lines?: TranscriptLine[] };
      if (!r.ok || !data.ok) {
        setError(data.error || `The transcript could not be loaded (${r.status}).`);
        return;
      }
      setError(null);
      setServer(Array.isArray(data.lines) ? data.lines : []);
      setFull(Boolean(data.full));
    } catch {
      setError("The transcript could not be loaded. Check your connection.");
    } finally {
      setLoading(false);
    }
  }, [roomName]);

  useEffect(() => {
    if (!open) return;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, load]);

  const lines = useMemo(() => mergeTranscript(server, local), [server, local]);
  const text = useMemo(() => transcriptText(lines), [lines]);

  // Follow the newest sentence while the reader is at the bottom.
  const atBottom = useRef(true);
  useEffect(() => {
    const el = listRef.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [lines.length, open]);

  if (!roomName) return null;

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
    a.download = `transcript-${roomName}-${new Date().toISOString().slice(0, 10)}.txt`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <>
      <button
        type="button"
        data-room-chrome="true"
        className={TOOLBAR_BTN_CLASS}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        title="The meeting's transcript so far, to copy or download"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
          <path d="M14 3v6h6" />
          <path d="M8 13h8M8 17h6" />
        </svg>
        Transcript
      </button>
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            role="dialog"
            aria-label="Meeting transcript"
            data-room-chrome="true"
            className="fixed bottom-24 left-1/2 z-[200] flex max-h-[min(70vh,640px)] w-[min(640px,calc(100vw-32px))] -translate-x-1/2 flex-col gap-2 rounded-xl border border-white/10 bg-[#0b1020]/95 p-3 shadow-2xl backdrop-blur"
          >
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-white">Transcript</h2>
              <span className="text-xs text-white/50">
                {lines.length ? `${lines.length.toLocaleString()} lines` : loading ? "Loading…" : ""}
              </span>
              <button type="button" className="ml-auto rounded-md px-2 py-1 text-xs text-white/70 hover:bg-white/10" onClick={() => setOpen(false)} aria-label="Close transcript">
                Close
              </button>
            </div>
            <div
              ref={listRef}
              onScroll={(e) => {
                const el = e.currentTarget;
                atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
              }}
              tabIndex={0}
              aria-label="Transcript text"
              className="min-h-[120px] flex-1 select-text overflow-y-auto whitespace-pre-wrap rounded-md border border-white/10 bg-black/30 p-2 text-sm leading-relaxed text-white/90"
            >
              {lines.length
                ? text
                : error
                  ? null
                  : "No transcript yet. It is written while captions are on, so ask the host to turn on captions (CC)."}
            </div>
            {error && (
              <p role="alert" className="text-xs text-rose-300">
                {error}
              </p>
            )}
            {full && (
              <p className="text-xs text-amber-200/90">
                This meeting&apos;s saved transcript is full. What you heard yourself since then is still included here.
              </p>
            )}
            <div className="flex items-center gap-2">
              <button type="button" className={PANEL_BTN_CLASS} onClick={() => void onCopy()} disabled={!lines.length}>
                Copy all
              </button>
              <button type="button" className={PANEL_BTN_CLASS} onClick={onDownload} disabled={!lines.length}>
                Download (.txt)
              </button>
              <span aria-live="polite" className="text-xs text-emerald-300">
                {note}
              </span>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
