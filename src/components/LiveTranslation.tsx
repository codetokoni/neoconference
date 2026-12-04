'use client';

// src/components/LiveTranslation.tsx
//
// Live speech translation MVP for FRS §8 (future spec addition —
// "listen to a speaker in your own language"). Uses the existing
// caption pipeline for ASR, DeepL for translation, and the browser's
// SpeechSynthesis API for playback. That means:
//
//   - **Requires captions to be ON in the room.** This component reads
//     from LiveKit's TranscriptionReceived events; if the captions
//     worker isn't dispatched, there's no source to translate.
//   - **Voice quality is browser-dependent.** Chrome / Edge have
//     acceptable multilingual voices; iOS Safari has excellent
//     premium voices; Firefox on desktop can be robotic. This is a
//     trade-off for shipping without an ElevenLabs-tier server
//     pipeline (which is a separate follow-up).
//   - **Requires DEEPL_API_KEY in the environment** (see
//     src/app/api/translate/route.ts). Without it the toolbar toggle
//     silently no-ops and this component logs a one-shot warning.
//   - **Original speaker audio is not muted.** Users lower their
//     system volume or use headphones on the "wrong ear" while the
//     translation plays. Muting originals in-app is a follow-up
//     that has to deal cleanly with tiles going in and out.
//
// Toggle model: each viewer picks their own target language locally
// (localStorage), independent of the caption display language. Setting
// it to "off" is the default. Setting it to any supported language
// starts speaking the translation of every final caption segment.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Languages } from 'lucide-react';
import { useLocalParticipant, useRoomContext } from '@livekit/components-react';
import {
  RoomEvent,
  type Participant,
  type TranscriptionSegment,
  type TrackPublication,
} from 'livekit-client';
import { TRANSLATION_LANGUAGES, matchesLanguage } from '@/lib/translationLanguages';
import { BRAND } from "@/lib/brand";
import { embedAuthHeaders } from "@/lib/partners/embedAuth";

// The chosen language belongs to one meeting, in one tab. It used to live
// under a single localStorage key, so a language picked in one conference
// was still switched on in the next one. Now it is sessionStorage per room:
// a reload keeps it, another meeting (or a new tab) starts at Off.
const LEGACY_STORAGE_KEY = 'neo:translation:target';
const storageKey = (roomName: string) => 'neo:translation:target:' + roomName;
const DUCK_STORAGE_KEY = 'neo:translation:duckLevel';
/** Default room-audio volume while the browser is speaking a
 *  translation. 0.15 puts the original speaker at background level
 *  so the interpreter's voice dominates without silencing the
 *  applause / laughter / speaker's inflection entirely. Viewer can
 *  override via the slider below the language picker. */
const DEFAULT_DUCK_LEVEL = 0.15;
// Every language the server can translate into (lib/translationLanguages):
// the same list the API accepts, so nothing offered here is refused.
const TARGET_LANGUAGES = TRANSLATION_LANGUAGES;

const TOOLBAR_BTN_CLASS =
  'inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-transparent px-2.5 py-1.5 text-xs text-neutral-200 hover:bg-white/10 hover:border-white/25 active:scale-[0.98] transition';

function useSpeechVoice(targetLang: string) {
  const [voice, setVoice] = useState<SpeechSynthesisVoice | null>(null);
  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const pick = () => {
      const voices = window.speechSynthesis.getVoices();
      if (!voices.length) return;
      // Prefer an exact lang match (e.g. "es-ES"), then a startsWith
      // (e.g. "es"), then default voice for the language, then null.
      const exact = voices.find(
        (v) => v.lang.toLowerCase() === targetLang.toLowerCase(),
      );
      const partial = voices.find((v) =>
        v.lang.toLowerCase().startsWith(targetLang.toLowerCase() + '-'),
      );
      const any = voices.find((v) =>
        v.lang.toLowerCase().startsWith(targetLang.toLowerCase()),
      );
      setVoice(exact || partial || any || null);
    };
    pick();
    window.speechSynthesis.addEventListener('voiceschanged', pick);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', pick);
  }, [targetLang]);
  return voice;
}

interface Diagnostics {
  captionsSeen: number;
  finalsSeen: number;
  translateAttempts: number;
  translateOk: number;
  spoke: number;
  /** Of those, spoken in the speaker's own (cloned) voice. */
  voiced: number;
  /** Of those, spoken in a natural (ready-made) voice. */
  natural: number;
  lastError: string | null;
  lastSample: string | null;
}

const EMPTY_DIAG: Diagnostics = {
  captionsSeen: 0,
  finalsSeen: 0,
  translateAttempts: 0,
  translateOk: 0,
  spoke: 0,
  voiced: 0,
  natural: 0,
  lastError: null,
  lastSample: null,
};

export default function LiveTranslation() {
  const room = useRoomContext();
  // When the viewer unmutes their own mic, they're the one talking —
  // translating what they just said back to them is echo they'll
  // rip the headphones off for. useLocalParticipant re-renders on
  // mic mute/unmute so isMicrophoneEnabled tracks in real time; we
  // mirror it into a ref so the async caption handler reads the
  // latest value without needing to be in the dep array (which
  // would tear down and rebuild the RoomEvent listener on every
  // toggle).
  const { isMicrophoneEnabled, localParticipant } = useLocalParticipant();
  // Live translation is on the Pro plan and above, by the meeting owner's
  // plan. The token says so (planLimits.translation); the server refuses
  // anyway (/api/translate with the room). Shown as a note, not a broken
  // menu.
  const [translationAllowed, setTranslationAllowed] = useState(true);
  useEffect(() => {
    try {
      const md = JSON.parse(localParticipant?.metadata || '{}') as { planLimits?: { translation?: boolean } };
      if (typeof md.planLimits?.translation === 'boolean') setTranslationAllowed(md.planLimits.translation);
    } catch {
      // Malformed metadata: leave it to the server.
    }
  }, [localParticipant?.metadata]);
  const micOnRef = useRef(false);
  useEffect(() => {
    micOnRef.current = Boolean(isMicrophoneEnabled);
    // If the mic just went hot mid-utterance, kill queued translations
    // immediately so the speaker doesn't hear the tail of their own
    // last sentence being read back to them.
    if (isMicrophoneEnabled) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }, [isMicrophoneEnabled]);
  const [targetLang, setTargetLangState] = useState<string>('off');
  const [open, setOpen] = useState(false);
  // A hundred-odd languages: typed, not scrolled for.
  const [search, setSearch] = useState('');
  const shownLanguages = useMemo(
    () => TARGET_LANGUAGES.filter((l) => matchesLanguage(l, search)),
    [search],
  );
  const [diag, setDiag] = useState<Diagnostics>(EMPTY_DIAG);
  // Ref mirror so async work can update counters without stale closures.
  const diagRef = useRef<Diagnostics>(EMPTY_DIAG);
  const bumpDiag = useCallback((patch: Partial<Diagnostics>) => {
    diagRef.current = { ...diagRef.current, ...patch };
    setDiag(diagRef.current);
  }, []);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const warnedNoTts = useRef(false);
  const voice = useSpeechVoice(targetLang === 'off' ? 'en' : targetLang);

  // How loud the ORIGINAL speaker audio plays while a translation is
  // being spoken. 0 = fully mute the room while the interpreter
  // talks (some listeners prefer this); 1 = don't duck at all.
  // Persisted per viewer so a listener's mix follows them.
  const [duckLevel, setDuckLevel] = useState<number>(DEFAULT_DUCK_LEVEL);
  const duckLevelRef = useRef(duckLevel);
  useEffect(() => {
    duckLevelRef.current = duckLevel;
  }, [duckLevel]);
  // Refcount of active utterances. Restore volume only when the last
  // one finishes — otherwise back-to-back captions would each
  // start-and-end the duck, causing volume pumping.
  const activeUtteranceCount = useRef(0);
  // Pre-duck volume/muted state per element, so `restore` puts every
  // element BACK to what it was — not blindly to 1.0. LiveKit
  // legitimately mutes some `<video>` elements (own-preview, tiles
  // showing muted participants) and we mustn't clobber that. Also
  // means late-joining or newly-published tracks aren't accidentally
  // amplified past their original.
  const preDuckState = useRef<Map<HTMLMediaElement, { volume: number; muted: boolean }>>(new Map());

  // Load / persist per-viewer preference.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      // The old everywhere-at-once choice is dropped, not carried over.
      window.localStorage.removeItem(LEGACY_STORAGE_KEY);
      const v = room?.name ? window.sessionStorage.getItem(storageKey(room.name)) : null;
      setTargetLangState(v || 'off');
      const d = window.localStorage.getItem(DUCK_STORAGE_KEY);
      if (d != null) {
        const n = Number(d);
        if (Number.isFinite(n) && n >= 0 && n <= 1) setDuckLevel(n);
      }
    } catch {
      // ignore
    }
  }, [room?.name]);
  const updateDuckLevel = useCallback((v: number) => {
    const clamped = Math.min(1, Math.max(0, v));
    setDuckLevel(clamped);
    try {
      window.localStorage.setItem(DUCK_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
  }, []);
  const setTargetLang = useCallback((next: string) => {
    setTargetLangState(next);
    setSearch('');
    try {
      if (room?.name) window.sessionStorage.setItem(storageKey(room.name), next);
    } catch {
      // ignore
    }
    // Any change cancels queued utterances so the switch is instant,
    // and resets diagnostics so the next attempt starts from zero.
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    diagRef.current = EMPTY_DIAG;
    setDiag(EMPTY_DIAG);

    // Picking any non-off language implicitly asks for captions to
    // be ON — the LiveKit transcription pipeline only fires while
    // captions are enabled, so a viewer who picked a language but
    // still needed to click CC first would see nothing until they
    // did. CaptionsToggle listens for this event and, if the local
    // participant can control captions (a host), flips them
    // on. For non-controllers this is a no-op today; the panel
    // still reflects the correct off state.
    if (next !== 'off' && typeof window !== 'undefined') {
      try {
        window.dispatchEvent(new CustomEvent('neo:request-captions'));
      } catch {
        // ignore — feature-detect isn't worth the noise
      }
      // Scroll the popover to the bottom so the slider is immediately
      // visible on mobile. Without this, tapping a language leaves
      // the slider off-screen below 60vh worth of language options
      // and the operator sees only the language list — the exact
      // symptom of the "on mobile am not seeing the slider" bug.
      // popoverEl is stable across renders once the popover opens.
      requestAnimationFrame(() => {
        if (popoverElRef.current) {
          popoverElRef.current.scrollTo({
            top: popoverElRef.current.scrollHeight,
            behavior: 'smooth',
          });
        }
      });
    }
  }, [room?.name]);

  // Warn once if TTS is unavailable — no user-facing error, just a
  // console note so support can diagnose "why doesn't translation work".
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (!('speechSynthesis' in window) && !warnedNoTts.current) {
      warnedNoTts.current = true;
      console.warn(
        '[live-translation] window.speechSynthesis is unavailable — translation toggle is inert in this browser.',
      );
    }
  }, []);

  // Close popover on Escape / outside tap. Popover is portaled to
  // document.body so contains() checks have to cover both button and
  // the popover DOM. Track the popover element via callback ref.
  const [popoverEl, setPopoverEl] = useState<HTMLDivElement | null>(null);
  // Mirror ref so setTargetLang (which needs to scroll the popover on
  // language pick) can read the current element without re-creating
  // the callback on every popover mount / unmount. Kept in sync via
  // the callback ref that also sets popoverEl.
  const popoverElRef = useRef<HTMLDivElement | null>(null);
  const attachPopover = useCallback((el: HTMLDivElement | null) => {
    setPopoverEl(el);
    popoverElRef.current = el;
  }, []);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target)) return;
      if (popoverEl?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown, true);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown, true);
    };
  }, [open, popoverEl]);

  // Main pipeline: caption arrives → translate if needed → speak.
  useEffect(() => {
    if (!room) return;
    if (targetLang === 'off') return;
    // The same Map for the component's life (never reassigned); held here so
    // the cleanup reads it without reaching back through the ref.
    const ducked = preDuckState.current;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

    const seenFinalIds = new Set<string>();

    // Ducking, ref-counted across back-to-back sentences so the room audio
    // does not pump: lowered when the first starts, restored when the last
    // ends — for the computer voice and the speaker's cloned voice alike.
    const duckOn = () => {
      activeUtteranceCount.current += 1;
      if (activeUtteranceCount.current === 1) {
        const level = duckLevelRef.current;
        // Every media element in the room — <audio> AND <video>.
        // Original ducker only touched <audio>, but a
        // participant tile's <video> can also carry the audio
        // track in some LiveKit component setups, which is
        // exactly the "I put floor to zero and still hear" bug
        // the operator hit. Ducking both covers it. And at
        // level 0 we hard-mute via el.muted because volume=0
        // alone still leaks decoded frames in some browsers.
        const els = document.querySelectorAll('audio, video');
        els.forEach((raw) => {
          const el = raw as HTMLMediaElement;
          if (!preDuckState.current.has(el)) {
            preDuckState.current.set(el, {
              volume: el.volume,
              muted: el.muted,
            });
          }
          el.volume = level;
          if (level === 0) el.muted = true;
        });
      }
    };
    const duckOff = () => {
      activeUtteranceCount.current = Math.max(
        0,
        activeUtteranceCount.current - 1,
      );
      if (activeUtteranceCount.current === 0) {
        // Restore each element to its PRE-DUCK state, not
        // blindly to volume=1 / muted=false. LiveKit
        // legitimately keeps some <video> elements muted
        // (own preview to prevent echo, participants who
        // muted themselves) and we mustn't clobber that.
        preDuckState.current.forEach((prev, el) => {
          if (!document.body.contains(el)) return;
          el.volume = prev.volume;
          el.muted = prev.muted;
        });
        preDuckState.current.clear();
      }
    };

    // Sentences play one after another, in the order they were said.
    let cancelled = false;
    let playChain: Promise<void> = Promise.resolve();
    let currentClip: HTMLAudioElement | null = null;

    // The speaker's own voice (Cartesia, via /api/voice/speak), when they
    // have one, or a natural voice when the meeting's owner has it. Speakers
    // with neither, languages not offered, a meeting past its daily cap:
    // remembered, so those sentences skip straight to the computer voice
    // without asking again.
    const noVoice = new Set<string>();
    let voiceUnavailable = false;
    const fetchClip = async (text: string, identity: string): Promise<{ blob: Blob; natural: boolean } | null> => {
      if (!identity || voiceUnavailable || noVoice.has(identity) || !room.name) return null;
      try {
        const res = await fetch('/api/voice/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...embedAuthHeaders() },
          body: JSON.stringify({ room: room.name, identity, lang: targetLang, text }),
        });
        if (res.status === 200) return { blob: await res.blob(), natural: res.headers.get('X-Voice-Kind') === 'natural' };
        const why = res.headers.get('X-Voice-Status') || '';
        if (why === 'no_voice') noVoice.add(identity);
        if (why === 'language' || why === 'capped' || why === 'not_configured' || res.status === 401) {
          voiceUnavailable = true;
        }
      } catch {
        /* the computer voice says it instead */
      }
      return null;
    };
    const playClip = (clip: Blob): Promise<boolean> =>
      new Promise((resolve) => {
        const url = URL.createObjectURL(clip);
        const a = new Audio(url);
        currentClip = a;
        let started = false;
        const done = (ok: boolean) => {
          if (started) duckOff();
          URL.revokeObjectURL(url);
          if (currentClip === a) currentClip = null;
          resolve(ok);
        };
        a.onplaying = () => {
          if (started) return;
          started = true;
          duckOn();
        };
        a.onended = () => done(true);
        a.onerror = () => done(started);
        a.play().catch(() => done(false));
      });
    const speakComputerVoice = (text: string): Promise<void> =>
      new Promise((resolve) => {
        const utt = new SpeechSynthesisUtterance(text);
        utt.lang = targetLang;
        if (voice) utt.voice = voice;
        utt.rate = 1.15;
        // Duck the LiveKit room audio while the interpreter is
        // speaking so the translation dominates. SpeechSynthesis
        // output goes straight to the OS speaker (not through Web
        // Audio) so we can't boost the TTS above 1.0; the reliable
        // path is to lower the competing source audio instead.
        let started = false;
        utt.onstart = () => {
          started = true;
          duckOn();
        };
        utt.onend = () => {
          if (started) duckOff();
          resolve();
        };
        utt.onerror = (ev) => {
          bumpDiag({ lastError: 'TTS error: ' + (ev.error || 'unknown') });
          if (started) duckOff();
          resolve();
        };
        window.speechSynthesis.speak(utt);
      });
    const enqueue = (text: string, identity: string) => {
      // Ask for the clip now, so it is ready by the time its turn comes.
      const clip = fetchClip(text, identity);
      playChain = playChain.then(async () => {
        if (cancelled) return;
        const got = await clip;
        if (cancelled) return;
        if (got && (await playClip(got.blob))) {
          const d = diagRef.current;
          bumpDiag(got.natural ? { spoke: d.spoke + 1, natural: d.natural + 1 } : { spoke: d.spoke + 1, voiced: d.voiced + 1 });
          return;
        }
        if (cancelled) return;
        bumpDiag({ spoke: diagRef.current.spoke + 1 });
        await speakComputerVoice(text);
      });
    };

    const handler = async (
      segments: TranscriptionSegment[],
      participant?: Participant,
      _publication?: TrackPublication,
    ) => {
      bumpDiag({ captionsSeen: diagRef.current.captionsSeen + segments.length });
      for (const seg of segments) {
        if (!seg.final) continue;
        if (seenFinalIds.has(seg.id)) continue;
        seenFinalIds.add(seg.id);
        bumpDiag({ finalsSeen: diagRef.current.finalsSeen + 1 });
        const text = (seg.text || '').trim();
        if (!text) continue;
        // Skip if this viewer is the one currently talking. When
        // their mic is hot, translating their own words back to
        // them is echo they will pull the headphones off for. Also
        // saves a DeepL request per sentence they say. Mic-off
        // viewers keep translating as normal — they're listening,
        // not talking.
        if (micOnRef.current) continue;
        // Skip if the caption is already in the viewer's target
        // language (common when a caption worker is multi-language).
        const source = (seg as { language?: string }).language || '';
        const sourceShort = source.split('-')[0].toLowerCase();
        if (sourceShort && sourceShort === targetLang) continue;

        bumpDiag({
          translateAttempts: diagRef.current.translateAttempts + 1,
          lastError: null,
        });
        try {
          const res = await fetch('/api/translate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...embedAuthHeaders() },
            body: JSON.stringify({
              text,
              targetLang,
              sourceLang: sourceShort || undefined,
              // Whose meeting it is decides whether it may be translated.
              room: room.name || undefined,
            }),
          });
          if (!res.ok) {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            const code = body?.error || 'http_' + res.status;
            const humanized = describeError(code, res.status);
            bumpDiag({ lastError: humanized });
            console.warn('[live-translation] translate failed', res.status, body);
            if (res.status === 402) {
              // The meeting's plan does not include translation: stop, and
              // show it as such rather than as a failure.
              setTranslationAllowed(false);
              return;
            }
            if (res.status === 503) {
              // No point retrying — key isn't configured. Stop until
              // the user changes target (which resets diagnostics).
              return;
            }
            continue;
          }
          const j = (await res.json()) as { translated?: string };
          const out = (j.translated || '').trim();
          if (!out) {
            bumpDiag({ lastError: 'Provider returned empty translation.' });
            continue;
          }
          bumpDiag({
            translateOk: diagRef.current.translateOk + 1,
            lastSample: out.length > 60 ? out.slice(0, 57) + '…' : out,
          });

          enqueue(out, participant?.identity ?? '');
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          bumpDiag({ lastError: 'Network: ' + msg });
          console.warn('[live-translation] fetch failed', e);
        }
      }
    };

    room.on(RoomEvent.TranscriptionReceived, handler);
    return () => {
      room.off(RoomEvent.TranscriptionReceived, handler);
      cancelled = true;
      try {
        currentClip?.pause();
      } catch {
        // ignore
      }
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
      // Safety: if we're unmounting mid-utterance, `onend` won't
      // fire. Restore every ducked element to its pre-duck state
      // (rather than blindly setting volume = 1) so we never
      // clobber elements that were muted for a legitimate reason.
      activeUtteranceCount.current = 0;
      ducked.forEach((prev, el) => {
        if (!document.body.contains(el)) return;
        el.volume = prev.volume;
        el.muted = prev.muted;
      });
      ducked.clear();
    };
  }, [room, targetLang, voice, bumpDiag]);

  const currentLabel = useMemo(() => {
    if (targetLang === 'off') return 'Off';
    const match = TARGET_LANGUAGES.find((l) => l.code === targetLang);
    return match?.native || targetLang;
  }, [targetLang]);

  const testVoice = useCallback(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const sample =
      targetLang === 'off' || targetLang === 'en'
        ? 'Live translation is ready.'
        : 'Translation test.';
    const utt = new SpeechSynthesisUtterance(sample);
    utt.lang = targetLang === 'off' ? 'en' : targetLang;
    if (voice) utt.voice = voice;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    window.speechSynthesis.speak(utt);
  }, [targetLang, voice]);

  const popover = open && typeof document !== 'undefined' && !translationAllowed ? createPortal(
    <div
      ref={attachPopover}
      role="dialog"
      aria-label="Live translation"
      style={{
        position: 'fixed',
        top: computePopoverTop(buttonRef.current),
        left: computePopoverLeft(buttonRef.current),
        width: 260,
        padding: 14,
        borderRadius: 12,
        background: 'rgba(11,16,32,0.98)',
        border: '1px solid rgba(255,255,255,0.1)',
        boxShadow: '0 12px 40px rgba(0,0,0,0.6)',
        zIndex: 200,
        fontSize: 13,
        lineHeight: 1.45,
        color: 'rgba(255,255,255,0.85)',
      }}
    >
      <div style={{ fontWeight: 600, color: '#fff', marginBottom: 6 }}>Live translation is a Pro feature</div>
      <div>
        This meeting&apos;s plan does not include live translation. Its owner can upgrade to Pro or above at{' '}
        <a href="/pricing" target="_blank" rel="noreferrer" style={{ color: '#67e8f9', textDecoration: 'underline' }}>
          {BRAND.domain}/pricing
        </a>
        .
      </div>
    </div>,
    document.body,
  ) : open && typeof document !== 'undefined' ? createPortal(
    <div
      ref={attachPopover}
      role="menu"
      style={{
        position: 'fixed',
        top: computePopoverTop(buttonRef.current),
        left: computePopoverLeft(buttonRef.current),
        minWidth: 260,
        maxHeight: '60vh',
        overflowY: 'auto',
        padding: 6,
        borderRadius: 12,
        background: 'rgba(11,16,32,0.98)',
        border: '1px solid rgba(255,255,255,0.1)',
        boxShadow: '0 12px 40px rgba(0,0,0,0.6)',
        backdropFilter: 'blur(16px)',
        WebkitBackdropFilter: 'blur(16px)',
        zIndex: 200,
      }}
    >
      <div
        style={{
          fontSize: 10,
          color: 'rgba(255,255,255,0.5)',
          padding: '4px 10px',
          letterSpacing: 0.5,
          textTransform: 'uppercase',
        }}
      >
        Hear this meeting in
      </div>
      <input
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search languages"
        aria-label="Search languages"
        autoFocus
        style={{
          width: 'calc(100% - 12px)',
          margin: '2px 6px 6px',
          padding: '8px 10px',
          borderRadius: 8,
          border: '1px solid rgba(255,255,255,0.15)',
          background: 'rgba(255,255,255,0.05)',
          color: '#e5f8ff',
          fontSize: 13,
          outline: 'none',
        }}
      />
      {targetLang !== 'off' && !voice ? (
        // Translating into a language this browser has no voice for: it
        // would read the words in another language's voice, or not at all.
        <div style={{ fontSize: 11, color: 'rgba(251,191,36,0.9)', padding: '2px 10px 6px' }}>
          This browser has no {currentLabel} voice, so it may not be spoken
          well. The {BRAND.name} app shows the translation as text too.
        </div>
      ) : null}
      {search ? null : (
        <TargetOption
          code="off"
          label="Off (original audio only)"
          active={targetLang === 'off'}
          onPick={setTargetLang}
        />
      )}
      {shownLanguages.length === 0 ? (
        <div style={{ fontSize: 12, color: 'rgba(255,255,255,0.5)', padding: '6px 10px' }}>
          No language matches “{search}”.
        </div>
      ) : null}
      {shownLanguages.map((l) => (
        <TargetOption
          key={l.code}
          code={l.code}
          label={`${l.native} · ${l.label}`}
          active={targetLang === l.code}
          onPick={setTargetLang}
        />
      ))}
      <div
        style={{
          fontSize: 10,
          color: 'rgba(255,255,255,0.4)',
          padding: '6px 10px 4px',
          borderTop: '1px solid rgba(255,255,255,0.06)',
          marginTop: 4,
        }}
      >
        Spoken in a natural voice where the meeting has one, otherwise in
        your browser&apos;s voice. Captions must be on for this
        to work — if you don&apos;t hear anything, ask the host to turn
        Captions on.
      </div>
      {/* Floor-duck slider — how quiet the ORIGINAL speaker plays
          while the browser is speaking the translation. Only useful
          once a target language is picked; hidden while Off.
          Sticky at the bottom of the popover so it stays visible on
          mobile where the language list scrolls past 60vh — the
          operator report was "on mobile am not seeing the slider"
          because it fell below the popover fold.
          Touch target sized ≥ 44px tall + explicit `-webkit-appearance:
          none` overrides so the thumb is easy to grab on a phone. */}
      {targetLang !== 'off' && (
        <div
          style={{
            position: 'sticky',
            bottom: 0,
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
            padding: '10px 12px',
            borderTop: '1px solid rgba(255,255,255,0.1)',
            background: 'rgba(11,16,32,0.98)',
            backdropFilter: 'blur(16px)',
            WebkitBackdropFilter: 'blur(16px)',
            minHeight: 44,
          }}
        >
          <span
            style={{
              fontSize: 10,
              letterSpacing: 0.5,
              textTransform: 'uppercase',
              color: 'rgba(255,255,255,0.7)',
              flex: '0 0 auto',
            }}
          >
            Floor level
          </span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={duckLevel}
            onChange={(e) => updateDuckLevel(Number(e.target.value))}
            aria-label="Original-speaker volume while translation is speaking"
            style={{
              flex: '1 1 140px',
              minWidth: 120,
              height: 32,
              accentColor: '#22d3ee',
              // Bigger thumb on WebKit for phone tapping — the default
              // 12px thumb is a miss on a touchscreen.
              WebkitAppearance: 'none',
              background: 'transparent',
            }}
          />
          <span
            style={{
              minWidth: 44,
              textAlign: 'right',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 12,
              color: 'rgba(255,255,255,0.85)',
              fontVariantNumeric: 'tabular-nums',
              flex: '0 0 auto',
            }}
          >
            {duckLevel === 0 ? 'mute' : Math.round(duckLevel * 100) + '%'}
          </span>
        </div>
      )}
      {targetLang !== 'off' && diag.spoke === 0 && (
        <button
          type="button"
          onClick={testVoice}
          style={{
            width: 'calc(100% - 12px)',
            margin: '4px 6px',
            padding: '6px 8px',
            fontSize: 12,
            borderRadius: 8,
            border: '1px solid rgba(34,211,238,0.35)',
            background: 'rgba(34,211,238,0.12)',
            color: '#7ee9f7',
            cursor: 'pointer',
          }}
        >
          Test voice
        </button>
      )}

      {targetLang !== 'off' && (
        <div
          style={{
            fontSize: 10,
            color: 'rgba(255,255,255,0.55)',
            padding: '6px 10px',
            borderTop: '1px solid rgba(255,255,255,0.06)',
            marginTop: 4,
            lineHeight: 1.55,
          }}
        >
          <div
            style={{
              fontSize: 9,
              letterSpacing: 0.5,
              textTransform: 'uppercase',
              color: 'rgba(255,255,255,0.4)',
              marginBottom: 4,
            }}
          >
            Pipeline status
          </div>
          <StatusRow label="Captions received" value={diag.captionsSeen} good={diag.captionsSeen > 0} />
          <StatusRow label="Final sentences" value={diag.finalsSeen} good={diag.finalsSeen > 0} />
          <StatusRow label="Translations OK" value={`${diag.translateOk} / ${diag.translateAttempts}`} good={diag.translateOk > 0} />
          <StatusRow label="Spoke aloud" value={diag.spoke} good={diag.spoke > 0} />
          <StatusRow label="In the speaker's own voice" value={diag.voiced} good={diag.voiced > 0} />
          <StatusRow label="In a natural voice" value={diag.natural} good={diag.natural > 0} />
          {diag.captionsSeen === 0 && (
            <div style={{ color: '#fbbf24', marginTop: 6 }}>
              No captions received yet — ask the host to turn Captions ON.
            </div>
          )}
          {diag.lastSample && (
            <div style={{ marginTop: 6, color: 'rgba(126,233,247,0.9)', fontStyle: 'italic' }}>
              Latest: “{diag.lastSample}”
            </div>
          )}
          {diag.lastError && (
            <div style={{ marginTop: 6, color: '#fca5a5' }}>
              {diag.lastError}
            </div>
          )}
        </div>
      )}
    </div>,
    document.body,
  ) : null;

  // Return a FRAGMENT with the button as a direct child of whatever
  // parent renders us (in practice: `.room-toolbar`). The wrapping
  // <div> the previous version had broke the `.room-toolbar > button`
  // scan used by both DesktopMoreMenu and MobileMoreMenu — that's why
  // the button never appeared on mobile. Popover is portaled to
  // document.body so it doesn't need the local anchor either.
  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        data-toolbar-item="true"
        data-room-chrome="true"
        data-in-more="true"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Live translation — hear this meeting in your language"
        className={TOOLBAR_BTN_CLASS}
      >
        <Languages size={16} aria-hidden />
        Translate{targetLang !== 'off' ? ` · ${currentLabel}` : ''}
      </button>
      {popover}
    </>
  );
}

/* Positioning helpers for the portaled popover. Anchored under the
 * button's bounding rect; clamped to the viewport so the menu never
 * flies off-screen on mobile where the button lives in the More
 * popover rather than in the visible toolbar. */
function computePopoverTop(btn: HTMLElement | null): number {
  if (!btn) return 80;
  const rect = btn.getBoundingClientRect();
  const desired = rect.bottom + 6;
  const maxTop = window.innerHeight - 100;
  return Math.min(desired, maxTop);
}
function computePopoverLeft(btn: HTMLElement | null): number {
  if (!btn) return 16;
  const rect = btn.getBoundingClientRect();
  const width = 260;
  const desired = rect.right - width;
  const min = 8;
  const max = window.innerWidth - width - 8;
  return Math.max(min, Math.min(desired, max));
}

function StatusRow({
  label,
  value,
  good,
}: {
  label: string;
  value: number | string;
  good: boolean;
}) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
      <span>
        <span
          style={{
            display: 'inline-block',
            width: 6,
            height: 6,
            borderRadius: 999,
            marginRight: 6,
            background: good ? '#34d399' : 'rgba(255,255,255,0.25)',
            verticalAlign: 'middle',
          }}
        />
        {label}
      </span>
      <span style={{ fontVariantNumeric: 'tabular-nums', color: good ? '#fff' : 'rgba(255,255,255,0.45)' }}>{value}</span>
    </div>
  );
}

function describeError(code: string, status: number): string {
  switch (code) {
    case 'translation_not_configured':
      return 'DEEPL_API_KEY is not set in Vercel env. Add it and redeploy.';
    case 'unauthenticated':
      return 'Sign in to use translation.';
    case 'target_not_supported':
      return 'This language is not supported by DeepL.';
    case 'text_too_long':
      return 'Caption was too long to translate.';
    case 'provider_error':
      return `DeepL rejected the request (HTTP ${status}). Check the API key or your DeepL quota.`;
    case 'provider_bad_response':
    case 'provider_empty_response':
      return 'DeepL returned an unexpected response.';
    case 'network_error':
      return 'Network error contacting DeepL.';
    case 'neo_translate_not_configured':
      return 'Neo Translate is switched on for this meeting, but NEO_TRANSLATE_KEY is not set in Vercel.';
    case 'neo_translate_failed':
      return status === 429
        ? 'Neo Translate says slow down, or its limit is reached.'
        : status === 422
          ? 'Neo Translate cannot translate into this language well enough yet.'
          : `Neo Translate failed (HTTP ${status}).`;
    default:
      return `Translate failed (${code}).`;
  }
}

function TargetOption({
  code,
  label,
  active,
  onPick,
}: {
  code: string;
  label: string;
  active: boolean;
  onPick: (code: string) => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={() => onPick(code)}
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
        padding: '8px 10px',
        borderRadius: 8,
        background: active ? 'rgba(34,211,238,0.14)' : 'transparent',
        color: active ? '#7ee9f7' : '#fff',
        border: 'none',
        cursor: 'pointer',
        fontSize: 13,
        textAlign: 'left',
      }}
    >
      <span>{label}</span>
      {active && <span aria-hidden>✓</span>}
    </button>
  );
}
