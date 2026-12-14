"use client";

// src/components/MeetingCatchUp.tsx
//
// "What did I miss?" in a meeting: a toolbar button that opens the shared
// catch-up panel over the room, in a language the viewer picks (starting from
// the one chosen under "Hear this meeting in"). The summary comes from the
// meeting's caption transcript, so it covers the time captions were on.
// Its "Full captions" tab shows that transcript itself, word for word, with
// "Copy all" and "Download" for taking minutes (MeetingTranscript).

import { useState } from "react";
import { createPortal } from "react-dom";
import { useRoomContext, useRoomInfo } from "@livekit/components-react";
import CatchUp from "@/components/video/CatchUp";
import { FullCaptions, useHeardCaptions } from "@/components/MeetingTranscript";
import { TRANSLATION_LANGUAGES } from "@/lib/translationLanguages";

const TOOLBAR_BTN_CLASS =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-transparent px-2.5 py-1.5 text-xs text-neutral-200 hover:bg-white/10 hover:border-white/25 active:scale-[0.98] transition";

const TABS = [
  ["summary", "Summary"],
  ["captions", "Full captions"],
] as const;

const LANGS = [{ code: "en", label: "English" }, ...TRANSLATION_LANGUAGES.filter((l) => l.code !== "en")];

function startingLang(roomName: string): string {
  try {
    const picked = window.sessionStorage.getItem("neo:translation:target:" + roomName);
    if (picked && picked !== "off" && LANGS.some((l) => l.code === picked)) return picked;
  } catch {
    /* no storage */
  }
  const nav = (typeof navigator !== "undefined" ? navigator.language : "en").toLowerCase();
  return LANGS.find((l) => l.code === nav)?.code ?? LANGS.find((l) => l.code === nav.split("-")[0])?.code ?? "en";
}

export default function MeetingCatchUp() {
  // The room has no name until it has connected; useRoomInfo re-renders when
  // it does. (Reading room.name once, as at first, hid the button for good.)
  const { name: roomName } = useRoomInfo();
  const [open, setOpen] = useState(false);
  const [lang, setLang] = useState("en");
  const [tab, setTab] = useState<"summary" | "captions">("summary");
  // Kept from the moment this page joins, whether or not the panel is open.
  const heard = useHeardCaptions(useRoomContext());

  if (!roomName) return null;
  const label = LANGS.find((l) => l.code === lang)?.label ?? lang;

  return (
    <>
      <button
        type="button"
        className={TOOLBAR_BTN_CLASS}
        onClick={() => {
          if (!open) setLang(startingLang(roomName));
          setOpen((o) => !o);
        }}
        aria-expanded={open}
        title="A summary of the meeting so far in your language, and the full captions to copy"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M3 12a9 9 0 1 0 3-6.7" />
          <path d="M3 4v5h5" />
          <path d="M12 7v5l3 2" />
        </svg>
        What did I miss?
      </button>
      {open &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className={`fixed bottom-24 left-1/2 z-[200] flex ${tab === "captions" ? "w-[min(680px,calc(100vw-32px))]" : "w-[min(520px,calc(100vw-32px))]"} -translate-x-1/2 flex-col gap-2 rounded-xl border border-white/10 bg-[#0b1020]/95 p-3 shadow-2xl backdrop-blur`}
          >
            <div role="tablist" aria-label="What did I miss?" className="flex items-center gap-1">
              {TABS.map(([id, text]) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={tab === id}
                  onClick={() => setTab(id)}
                  className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${tab === id ? "bg-cyan-500/20 text-cyan-100" : "text-white/60 hover:bg-white/10 hover:text-white"}`}
                >
                  {text}
                </button>
              ))}
              {tab === "captions" && (
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  aria-label="Close"
                  className="ml-auto rounded-md px-2 py-0.5 text-white/60 hover:bg-white/10 hover:text-white"
                >
                  ✕
                </button>
              )}
            </div>
            {tab === "captions" ? (
              <FullCaptions roomName={roomName} heard={heard} />
            ) : (
              <>
                <label className="flex items-center gap-2 text-xs text-white/60">
                  Language
                  <select
                    value={lang}
                    onChange={(e) => setLang(e.target.value)}
                    className="min-w-0 flex-1 rounded-md border border-white/15 bg-[#0B1319] px-2 py-1 text-sm text-white"
                  >
                    {LANGS.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </label>
                <CatchUp
                  src={`/api/meeting-catchup?room=${encodeURIComponent(roomName)}`}
                  lang={lang}
                  label={label}
                  startOpen
                  onClose={() => setOpen(false)}
                  emptyText="Nothing to catch up on yet. This works while captions are on — ask the host to turn on captions."
                />
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
