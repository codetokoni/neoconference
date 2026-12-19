"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AudioMeter from "./AudioMeter";
import ChannelRail from "./ChannelRail";
import LiveChat from "./LiveChat";
import TranslationOverlay from "./TranslationOverlay";
import { useAmsMultitrack } from "./useAmsMultitrack";
import { roomMainTrack } from "@/lib/participantCodes";
import {
  SIMULCAST_MAIN,
  channelById as channelByIdInList,
  channelIdForLang,
  channelsForRoom,
  hlsUrl,
  machineChannelsForRoom,
  videoChannelForRoom,
  type FeaturedState,
  type SimulcastChannel,
} from "@/lib/simulcast";
import { PHASE_TEXT, RESTART_EVERY_MS, STALL_MS, shouldRestart, viewerPhase } from "@/lib/viewerPhase";
import CatchUp from "./CatchUp";
import RosterPhoto from "./RosterPhoto";

// `channelByIdInList` is the exported helper; imported under an alias so the
// local callback below can be named `channelById` for readability.

/** true = also ask AMS to stop sending unselected audio subtracks (saves bandwidth, ~1s switch). */
const BANDWIDTH_SAVER = false;

/**
 * Volume the floor (source language) plays at when a translation is
 * selected.
 *
 * Iteration history — this constant has been pushed around more than
 * anything else in the file. Recording the full path so a future
 * contributor sees the shape of the tolerance window:
 *
 *   #227  0.15  — first duck, no loudness complaint at this value
 *   #229  0.05  — a whisper. Rejected: "0.05 — a whisper"
 *   #231  1.0   — no duck, boost-only. Rejected: "the audio is still
 *                 louder than the translation"
 *   #233  0.4   — moderate duck. Rejected: "floor still too loud"
 *   this  0.15  — returning to the #227 value. That version was
 *                 never called "too loud"; the "whisper" complaint
 *                 came from #229's 0.05. Sits comfortably between
 *                 the two known-bad values.
 *
 * Why we can't get by on boost alone: <audio>-element Web Audio
 * boost is fragile — autoplay policies suspend the AudioContext on
 * some browsers, MediaElementSource can refuse a second attachment
 * after hot-reload, and when the boost silently degrades the
 * translation ends up at native 1.0 = floor 1.0. The floor duck is
 * the reliable half of the ratio; the boost is extra headroom.
 *
 * Ratios at 0.15:
 *   boost engaged   →  2.4 / 0.15 = 16× (translation dominant)
 *   boost failed    →  1.0 / 0.15 ≈  7× (translation still clearly louder)
 *
 * If this still isn't right, the next iteration should be a
 * viewer-facing volume slider rather than another blind number
 * change — this constant has already been moved four times.
 */
const FLOOR_DUCK_VOLUME = 0.15;

/**
 * While the browser is reading a translated sentence aloud, the floor
 * drops to this share of the viewer's floor level, and comes back up
 * between sentences: 15% becomes 5% under the voice.
 *
 * The browser's voice (SpeechSynthesis) caps at volume 1 and can't go
 * through the Web Audio boost the booths get, so the only way to put it
 * clearly over the floor is to dip the floor while it talks. Asked for
 * on 7 Oct 2026 as "the translation should be louder than the English";
 * a fixed 5% floor was rejected earlier as "a whisper", which is why
 * this dips only under the voice. A share rather than a fixed level, so
 * the slider still means something (0 stays silent).
 */
const SPEAKING_DUCK = 1 / 3;

/**
 * Whether this browser ignores a media element's volume, as iPhone and
 * iPad Safari do (and every browser on iOS, which are Safari inside): the
 * level always reads back as 1, and the sound always plays at full.
 */
function mediaVolumeIsLocked(): boolean {
  if (typeof document === "undefined") return false;
  try {
    const probe = document.createElement("audio");
    probe.volume = 0.5;
    return probe.volume !== 0.5;
  } catch {
    return false;
  }
}

/**
 * Gain applied to the selected translation via Web Audio. A plain
 * <audio> element's `.volume` caps at 1.0; the boost is the extra
 * headroom on top for browsers that let AudioContext + GainNode
 * work. Combined with FLOOR_DUCK_VOLUME the ratio is:
 *
 *   boost path working:  2.4 / 0.4 = 6× translation-over-floor
 *   boost path failed:   1.0 / 0.4 = 2.5× (still clearly dominant)
 *
 * Both scenarios put the translation clearly louder than the
 * floor — the duck alone is enough; the boost is extra.
 */
const TRANSLATION_BOOST = 2.4;

/** How long WebRTC gets before we fall back to HLS. */
const WEBRTC_TIMEOUT_MS = 8000;

type Destroyable = { destroy: () => void };

export interface SimulcastPlayerProps {
  /** Show the LiveChat column beside the player. Default true. */
  showChat?: boolean;
  /** Room slug — governs which mainTrack is subscribed and which
   *  language subtracks are named. Defaults to the app's default room. */
  room?: string;
  /**
   * Languages are locked: the viewer hears the floor and is told how to
   * unlock the rest (the join page, until a participant code is accepted).
   */
  languagesLocked?: string;
  /**
   * The picture is locked: the sound plays, the video doesn't, and this
   * says how to unlock it (the join page, until a code is accepted). On
   * WebRTC the video track is never attached; on HLS, where the same
   * element carries the floor's sound, it is hidden.
   */
  pictureLocked?: string;
  /**
   * Sound without asking: no "Tap to unmute", no mute. The player starts
   * with sound on; where the browser refuses sound before the visitor has
   * touched the page (Chrome usually, iOS always), it plays silently and
   * the first tap, click or key press anywhere brings the sound in.
   */
  soundOnFirstTap?: boolean;
  /**
   * Speaker to play through (an audiooutput deviceId; "" = system
   * default). Applied with setSinkId where the browser has it (Chrome,
   * Edge, Firefox 116+); ignored elsewhere, where the system's output is
   * used.
   */
  sinkId?: string;
  /**
   * Open on this language ("sw", "ar"), from a link such as
   * /video/dashboard?lang=sw (falf.tv's language menu, public/falf-tv):
   * its booth, else its captions. Waits for the channel to come on air,
   * and gives way for good once the viewer picks another. Unknown or
   * English: the floor.
   */
  initialLang?: string;
}

type SinkCapable = { setSinkId?: (id: string) => Promise<void>; sinkId?: string };

export default function SimulcastPlayer({
  showChat = true,
  room = SIMULCAST_MAIN,
  languagesLocked,
  pictureLocked,
  soundOnFirstTap = false,
  sinkId,
  initialLang,
}: SimulcastPlayerProps = {}) {
  const sinkIdRef = useRef(sinkId);
  sinkIdRef.current = sinkId;
  // Channels are keyed by the room slug so a second event's streaming
  // link plays that event's programme, not the default's.
  const channels = useMemo<SimulcastChannel[]>(() => channelsForRoom(room), [room]);
  const videoChannel = useMemo(() => videoChannelForRoom(room), [room]);
  // The interpreter booths: audio only, from the room's group.
  const boothIds = useMemo(() => channels.filter((c) => !c.video).map((c) => c.id), [channels]);

  // The translation worker (NEXT_PUBLIC_TRANSLATION_SSE) captions the
  // programme into every DeepL language, read aloud by the browser. The
  // booths above keep their buttons; the rest are "More languages".
  const translationEnabled =
    typeof process !== "undefined" &&
    Boolean(process.env.NEXT_PUBLIC_TRANSLATION_SSE);
  const machineChannels = useMemo<SimulcastChannel[]>(
    () => (translationEnabled ? machineChannelsForRoom(room) : []),
    [room, translationEnabled],
  );
  const channelById = useCallback(
    (id: string) => channelByIdInList(id, channels) ?? channelByIdInList(id, machineChannels),
    [channels, machineChannels],
  );

  // The channel a link asked for (initialLang), kept until the viewer picks
  // one themselves: a booth or captions that are not on air yet are taken
  // as soon as they are.
  const wantedId = useMemo(
    () => channelIdForLang(initialLang, channels, machineChannels),
    [initialLang, channels, machineChannels],
  );
  const wantedRef = useRef<string | null>(wantedId);
  const [active, setActive] = useState(wantedId ?? videoChannel.id);
  const pickChannel = useCallback((id: string) => {
    wantedRef.current = null;
    setActive(id);
  }, []);
  // Sound without asking starts unmuted; a browser that refuses it rejects
  // play(), which drops this back to muted until the first tap.
  const [muted, setMuted] = useState(!soundOnFirstTap);

  // Floor level when a translation is picked. Persisted per viewer
  // via localStorage — a listener who has settled on their preferred
  // mix (e.g. "I like the source at 0.3, others prefer 0") gets that
  // level back every time they open the player, on every device.
  // Default matches FLOOR_DUCK_VOLUME so the initial UX is
  // consistent with the constant-only behavior from before the
  // slider existed.
  const FLOOR_LEVEL_KEY = "nc:floorLevel";
  const [floorLevel, setFloorLevel] = useState<number>(FLOOR_DUCK_VOLUME);
  // The browser is reading a translated sentence aloud right now.
  const [voiceSpeaking, setVoiceSpeaking] = useState(false);
  const floorNow = voiceSpeaking ? floorLevel * SPEAKING_DUCK : floorLevel;
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(FLOOR_LEVEL_KEY);
      if (raw != null) {
        const n = Number(raw);
        if (Number.isFinite(n) && n >= 0 && n <= 1) setFloorLevel(n);
      }
    } catch {
      /* localStorage unavailable in private mode etc. — use default */
    }
  }, []);
  const updateFloorLevel = useCallback((v: number) => {
    const clamped = Math.min(1, Math.max(0, v));
    setFloorLevel(clamped);
    try {
      window.localStorage.setItem(FLOOR_LEVEL_KEY, String(clamped));
    } catch {
      /* ignore persistence failure — the level still applies for this session */
    }
  }, []);
  const [mode, setMode] = useState<"webrtc" | "hls">("webrtc");
  const [serverLive, setServerLive] = useState<Set<string>>(new Set());
  const [viewers, setViewers] = useState(0);
  const [featured, setFeatured] = useState<FeaturedState | null>(null);
  // The one stream every viewer of this room watches, as the server
  // assigns it (src/lib/videoBroadcaster.ts). Until the first answer, the
  // room's programme feed — the server's own default.
  const [broadcasterId, setBroadcasterId] = useState(() => videoChannelForRoom(room).id);
  const [broadcasterLive, setBroadcasterLive] = useState(false);
  const [statusKnown, setStatusKnown] = useState(false);
  const [playBlocked, setPlayBlocked] = useState(false);
  const [timer, setTimer] = useState<{
    label: string;
    durationMs: number;
    startedAt: number;
    paused?: number | null;
    expiresBehaviour: "hold" | "hide";
  } | null>(null);
  // Locally ticks so the displayed digits change every second between
  // server polls. Only advances while a timer is actually running —
  // no wasted renders when there's no overlay.
  const [tickNow, setTickNow] = useState<number>(() => Date.now());

  // Room prop changing (e.g. via a client-side navigation) resets the
  // selected channel to that room's Floor English (or the language the
  // link asked for, in that room).
  useEffect(() => {
    wantedRef.current = wantedId;
    setActive(wantedId ?? videoChannel.id);
  }, [videoChannel.id, wantedId]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoBoxRef = useRef<HTMLDivElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const featVideoRef = useRef<HTMLVideoElement | null>(null);
  const featAudioRef = useRef<HTMLAudioElement | null>(null);
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});

  // Web Audio graph for the translation boost. One AudioContext per
  // player instance, one MediaElementSource per channel <audio>. Both
  // are one-shot: once an <audio> element has been attached to a
  // MediaElementSource the browser refuses a second attachment, and
  // once created the source can't be re-parented, so the maps are
  // append-only for the life of the component.
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodesRef = useRef<Record<string, GainNode>>({});
  const wiredElsRef = useRef<Set<string>>(new Set());

  /** The player's AudioContext, made on first use; null without Web Audio. */
  const getAudioCtx = useCallback((): AudioContext | null => {
    if (audioCtxRef.current) return audioCtxRef.current;
    const Ctx: typeof AudioContext | undefined =
      typeof window !== "undefined"
        ? (window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext)
        : undefined;
    if (!Ctx) return null;
    audioCtxRef.current = new Ctx();
    // The boosted translation and the iPhone floor play through Web Audio,
    // not an element: point it at the chosen speaker too.
    const sink = sinkIdRef.current;
    if (sink !== undefined) (audioCtxRef.current as AudioContext & SinkCapable).setSinkId?.(sink).catch(() => {});
    return audioCtxRef.current;
  }, []);

  // iPhone and iPad ignore a media element's volume: it always plays at
  // full. There the floor's level (the slider, and the dip under the
  // translated voice) goes through a GainNode instead, fed from the floor
  // stream itself while its <audio> element plays muted. Detected rather
  // than sniffed, and only there, so every other browser keeps the plain
  // element volume it has always used.
  const volumeLocked = useMemo(() => mediaVolumeIsLocked(), []);
  const floorWireRef = useRef<{
    stream: MediaStream;
    source: MediaStreamAudioSourceNode;
    gain: GainNode;
  } | null>(null);
  const wireFloor = useCallback(
    (stream: MediaStream | undefined): GainNode | null => {
      if (!stream) return null;
      const wired = floorWireRef.current;
      if (wired?.stream === stream) return wired.gain;
      try {
        const ctx = getAudioCtx();
        if (!ctx) return null;
        if (wired) {
          // A reconnect brings a new stream; let go of the old one.
          wired.source.disconnect();
          wired.gain.disconnect();
        }
        const source = ctx.createMediaStreamSource(stream);
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(ctx.destination);
        floorWireRef.current = { stream, source, gain };
        return gain;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn("[player] floor level control unavailable", err);
        return null;
      }
    },
    [getAudioCtx],
  );

  // Lazily wire one language <audio> through the AudioContext so its
  // output goes through a GainNode we can push above 1.0. Returns the
  // GainNode on success, or null if Web Audio isn't usable in this
  // browser / already-attached collision — the caller then falls back
  // to native `.volume` (which caps at 1) and the boost silently
  // degrades.
  const wireBoost = useCallback((id: string, el: HTMLAudioElement): GainNode | null => {
    if (wiredElsRef.current.has(id)) return gainNodesRef.current[id] ?? null;
    try {
      const ctx = getAudioCtx();
      if (!ctx) return null;
      const source = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      gain.gain.value = 1;
      source.connect(gain);
      gain.connect(ctx.destination);
      gainNodesRef.current[id] = gain;
      wiredElsRef.current.add(id);
      return gain;
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn("[player] Web Audio boost unavailable for", id, err);
      wiredElsRef.current.add(id); // don't retry forever
      return null;
    }
  }, [getAudioCtx]);

  // Track the browser's fullscreen state so the button label and icon
  // reflect reality when the user presses Esc to exit.
  useEffect(() => {
    const onChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = videoBoxRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    } else {
      el.requestFullscreen?.().catch(() => {});
    }
  }, []);
  const fallbackAudioRef = useRef<HTMLAudioElement | null>(null);
  const hlsVideo = useRef<Destroyable | null>(null);
  const hlsAudio = useRef<Destroyable | null>(null);

  // AMS knows the main-track wrapper as `<room>-room`, not the bare
  // room slug — same convention roomMainTrack() encodes and every
  // publisher (browser Studio, RTMP push) writes to. Subscribing with
  // the bare slug matched no broadcast at all, so the WebRTC session
  // opened cleanly then sat on "Waiting for the feed" forever. Sibling
  // bug to #197 in a different file.
  const mainTrack = useMemo(() => roomMainTrack(room), [room]);

  // The picture and the floor's sound: the broadcaster's own stream id,
  // played on its own connection. Participant cameras publish into the
  // room's group too, and taking "the video" from the group put whichever
  // camera arrived last on everyone's screen — another centre's stage, or a
  // black frame. Played directly, nothing but the broadcaster can arrive,
  // and it plays even when its encoder is outside the group.
  const prog = useAmsMultitrack(broadcasterId, mode === "webrtc");
  // The booths' audio from the group, asked for by name, only while one is
  // on air. Its video tracks are never used.
  const boothsOnAir = useMemo(() => boothIds.some((id) => serverLive.has(id)), [boothIds, serverLive]);
  const booths = useAmsMultitrack(mainTrack, mode === "webrtc" && boothsOnAir, boothIds);

  const state = prog.state;
  const videoStream = prog.videoStream;
  const progAudio = useMemo(() => Object.values(prog.audioStreams)[0] ?? null, [prog.audioStreams]);
  // Floor English is the broadcaster's sound, under the floor channel's id
  // so the language mixing below treats it as the floor.
  const audioStreams = useMemo<Record<string, MediaStream>>(() => {
    const out: Record<string, MediaStream> = {};
    for (const id of boothIds) if (booths.audioStreams[id]) out[id] = booths.audioStreams[id];
    if (progAudio) out[videoChannel.id] = progAudio;
    return out;
  }, [boothIds, booths.audioStreams, progAudio, videoChannel.id]);
  const liveTrackIds = useMemo(() => {
    const ids = booths.liveTrackIds.filter((id) => boothIds.includes(id));
    if (videoStream || progAudio) ids.push(videoChannel.id);
    return ids;
  }, [booths.liveTrackIds, boothIds, videoStream, progAudio, videoChannel.id]);
  const setTrackEnabled = booths.setTrackEnabled;
  const restartProg = prog.restart;
  const restartBooths = booths.restart;
  const restart = useCallback(() => {
    restartProg();
    restartBooths();
  }, [restartProg, restartBooths]);

  /**
   * A featured participant is played on its OWN connection, straight to their
   * stream id. The programme connection is never dropped, so clearing the
   * feature is instant and nothing is re-encoded anywhere.
   */
  const feat = useAmsMultitrack(featured?.streamId ?? "", !!featured && mode === "webrtc");
  const featStream = feat.videoStream;
  const onAir = Boolean(featured && featStream);
  // Featured with no camera (not joined, no camera, or still connecting):
  // their roster photo goes on air with the name banner instead. The
  // programme's sound carries on underneath — there is no mic to switch to.
  const photoOnAir = Boolean(featured?.photo) && !featStream && mode === "webrtc" && !pictureLocked;

  const activeChannel = channelById(active) ?? videoChannel;

  // The audio stream feeding the speakers right now. When a participant
  // is featured to air, their mic replaces the floor and every language
  // channel goes quiet — reflect that by tapping the featured stream
  // instead. HLS fallback isn't tapped here; the WebRTC path covers
  // every viewer whose network reached "playing" state.
  const playbackStream = useMemo<MediaStream | null>(() => {
    if (mode !== "webrtc") return null;
    if (onAir) return Object.values(feat.audioStreams)[0] ?? null;
    return audioStreams[active] ?? null;
  }, [mode, onAir, feat.audioStreams, audioStreams, active]);

  /* ---- which booths are actually publishing (server-side AMS REST) ---- */
  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      try {
        const r = await fetch(`/api/video/status?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
        });
        const j = await r.json();
        if (stopped || !j.ok) return;
        setServerLive(
          new Set(
            (j.channels as { id: string; live: boolean }[])
              .filter((c) => c.live)
              .map((c) => c.id),
          ),
        );
        setViewers(j.viewers ?? 0);
        const b = j.broadcaster as { streamId?: string; live?: boolean } | null | undefined;
        if (b && typeof b.streamId === "string" && b.streamId.startsWith(`${room}-`)) {
          setBroadcasterId(b.streamId);
          setBroadcasterLive(Boolean(b.live));
        } else {
          setBroadcasterLive(false);
        }
        setStatusKnown(true);
        setFeatured((prev) => {
          const next = (j.featured ?? null) as FeaturedState | null;
          if (prev?.streamId === next?.streamId) return prev;
          return next;
        });
      } catch {
        /* transient */
      }
    };
    tick();
    // Faster while off air, so a viewer who arrived early is on the
    // broadcast within seconds of it starting.
    const t = setInterval(tick, broadcasterLive ? 15000 : 5000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [room, broadcasterLive]);

  // A new room starts from nothing known about it.
  useEffect(() => {
    setBroadcasterId(videoChannelForRoom(room).id);
    setBroadcasterLive(false);
    setStatusKnown(false);
  }, [room]);

  // Programme-feed timer. Polled every 5s so an operator setting a
  // fresh segment from the admin panel sees the overlay within one
  // heartbeat on viewers' screens. The `tickNow` interval below
  // handles second-by-second updates in between.
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const r = await fetch(`/api/video/room/timer?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
        });
        const j = await r.json();
        if (stopped || !j.ok) return;
        setTimer(j.timer ?? null);
      } catch {
        /* transient */
      }
    };
    load();
    const t = setInterval(load, 5000);
    return () => {
      stopped = true;
      clearInterval(t);
    };
  }, [room]);

  // 1 Hz local tick, but only while the timer is running. A paused
  // timer holds its digits, and no timer at all means no interval.
  useEffect(() => {
    if (!timer) return;
    if (typeof timer.paused === "number") return;
    const t = setInterval(() => setTickNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [timer]);

  /**
   * Selectable if:
   *   - AMS says the subtrack is publishing (a real interpreter booth is live), or
   *   - the WebRTC track has already arrived, or
   *   - the translation worker is configured (NEXT_PUBLIC_TRANSLATION_SSE) —
   *     in which case every non-source language becomes selectable and
   *     the SSE overlay speaks the translated captions.
   */
  const live = useMemo(() => {
    const s = new Set<string>(serverLive);
    liveTrackIds.forEach((id) => s.add(id));
    if (broadcasterLive) s.add(videoChannel.id);
    if (translationEnabled) {
      // Floor / source channel still needs a real broadcast to be
      // selectable — no translation for it. Every other channel opens
      // up to translation-driven captions.
      for (const c of channels) if (!c.video) s.add(c.id);
      for (const c of machineChannels) s.add(c.id);
    }
    return s;
  }, [serverLive, liveTrackIds, translationEnabled, channels, machineChannels, broadcasterLive, videoChannel.id]);

  /**
   * If the selected booth drops off air, fall back to the floor; the
   * language a link asked for is taken once it is on air.
   */
  useEffect(() => {
    const wanted = wantedRef.current;
    if (!languagesLocked && wanted && live.has(wanted)) {
      if (active !== wanted) setActive(wanted);
      return;
    }
    if (live.size > 0 && !live.has(active)) setActive(videoChannel.id);
  }, [live, active, videoChannel.id, languagesLocked]);

  /* ---- fall back to HLS if WebRTC never reaches playing ----
     "waiting" means AMS has no stream on the room's group. Usually nothing
     is on and HLS would 404 too, so stay on WebRTC and let the reconnect
     loop pick the feed up — unless the status poll says the programme
     stream itself is live: it can be, outside the group (8 Oct 2026),
     and then its HLS plays. ---- */
  const programmeLive = broadcasterLive;
  useEffect(() => {
    if (mode !== "webrtc") return;
    if (state === "playing") return;
    if (state === "waiting" && !programmeLive) return;
    const t = setTimeout(() => setMode("hls"), WEBRTC_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [mode, state, programmeLive]);

  /* ---- once the feed goes off air, go back to preferring WebRTC ---- */
  useEffect(() => {
    if (mode === "hls" && live.size === 0) setMode("webrtc");
  }, [mode, live]);

  /* ---- WebRTC: bind the video track ---- */
  useEffect(() => {
    const el = videoRef.current;
    if (!el || mode !== "webrtc") return;
    // Locked: the picture never reaches the page (the floor's sound comes
    // from its own <audio> element on WebRTC, so nothing is lost).
    if (pictureLocked) {
      if (el.srcObject) el.srcObject = null;
      return;
    }
    if (videoStream && el.srcObject !== videoStream) {
      el.srcObject = videoStream;
      el.play().then(
        () => setPlayBlocked(false),
        // Even muted autoplay can be refused (iOS Low Power Mode, some
        // in-app browsers): say so with a button, never a black box.
        () => setPlayBlocked(true),
      );
    }
    if (!videoStream && el.srcObject) el.srcObject = null;
  }, [videoStream, mode, pictureLocked]);

  /* ---- featured participant: bind its own media ---- */
  useEffect(() => {
    const el = featVideoRef.current;
    if (!el) return;
    // A featured participant's picture is locked with the programme's;
    // their voice still plays (featAudioRef).
    if (pictureLocked) {
      if (el.srcObject) el.srcObject = null;
      return;
    }
    if (featStream && el.srcObject !== featStream) {
      el.srcObject = featStream;
      el.play().catch(() => {});
    }
    if (!featStream) el.srcObject = null;
  }, [featStream, pictureLocked]);

  useEffect(() => {
    const el = featAudioRef.current;
    if (!el) return;
    const stream = Object.values(feat.audioStreams)[0] ?? null;
    if (stream && el.srcObject !== stream) el.srcObject = stream;
    if (!stream) {
      el.srcObject = null;
      return;
    }
    el.muted = muted || !onAir;
    if (!el.muted) el.play().catch(() => setMuted(true));
  }, [feat.audioStreams, muted, onAir]);

  /* ---- WebRTC: selected channel at full volume, floor ducked underneath ----
     Standard interpretation-booth UX: when a viewer picks a translation,
     the floor keeps playing at FLOOR_DUCK_VOLUME so the room still hears
     the original speaker in the background while the interpreter's voice
     is dominant. When the viewer is on the floor itself (no translation
     picked) the floor plays at full volume, nothing else.

     While a participant is on air their mic replaces the floor, so every
     language element goes quiet. The booths are still interpreting the host,
     which is why featuring is meant to be short. ---- */
  useEffect(() => {
    if (mode !== "webrtc") return;
    if (videoRef.current) videoRef.current.muted = true;

    const activeIsTranslation = active !== videoChannel.id;

    Object.entries(audioRefs.current).forEach(([id, el]) => {
      if (!el) return;
      const isFloor = id === videoChannel.id;
      const isActive = id === active;
      // Floor plays under a translation at reduced volume; the
      // selected channel always plays at full volume (boosted for
      // translations); everything else is silent. On-air featuring
      // silences all language channels — the featured mic is on
      // the floor stream.
      const shouldPlay =
        !muted && !onAir && (isActive || (isFloor && activeIsTranslation));

      // Wire non-floor channels through Web Audio the first time we
      // touch them so we can push output above 1.0. Floor stays on
      // native volume — it never needs boost, only duck.
      const gain = !isFloor && shouldPlay ? wireBoost(id, el) : gainNodesRef.current[id] ?? null;

      // iPhone / iPad: the element's volume would be ignored, so the
      // floor's level is set on a GainNode fed from its stream, and the
      // element plays muted (it still keeps the stream flowing).
      const floorGain = isFloor && volumeLocked ? wireFloor(audioStreams[id]) : null;

      if (floorGain) {
        el.muted = true;
        floorGain.gain.value = shouldPlay ? (activeIsTranslation ? floorNow : 1) : 0;
        if (shouldPlay) {
          audioCtxRef.current?.resume().catch(() => {});
          el.play().catch(() => {});
        }
        return;
      }

      if (gain) {
        // Boosted path: element itself stays at max, GainNode does
        // the level control. Setting gain to 0 while muting is
        // enough — leaving el.muted false lets play() succeed
        // without needing another user gesture.
        el.volume = 1;
        el.muted = false;
        gain.gain.value = shouldPlay ? (isActive ? TRANSLATION_BOOST : 0) : 0;
      } else {
        // Native path: floor + any channel where Web Audio setup
        // was refused. Standard mute/volume pattern.
        el.muted = !shouldPlay;
        // Floor level comes from the viewer-controlled slider now
        // (persisted per viewer via localStorage). The constant
        // FLOOR_DUCK_VOLUME remains as the initial default only.
        // Dipped further while a translated sentence is read aloud.
        el.volume = shouldPlay && isFloor && activeIsTranslation ? floorNow : 1;
      }

      if (shouldPlay) {
        // Resume the context if the browser suspended it (some
        // autoplay policies do this after tab switch).
        audioCtxRef.current?.resume().catch(() => {});
        el.play().catch(() => setMuted(true));
      }
    });
  }, [active, muted, audioStreams, mode, onAir, videoChannel.id, wireBoost, floorNow, volumeLocked, wireFloor]);

  /* ---- the chosen speaker, on every element that can make sound ----
     Re-applied as elements come and go (a booth going on air adds one). */
  useEffect(() => {
    if (sinkId === undefined) return;
    const els: (HTMLMediaElement | null)[] = [
      ...Object.values(audioRefs.current),
      featAudioRef.current,
      fallbackAudioRef.current,
      videoRef.current,
    ];
    for (const el of els) {
      const e = el as (HTMLMediaElement & SinkCapable) | null;
      if (e?.setSinkId && e.sinkId !== sinkId) e.setSinkId(sinkId).catch(() => {});
    }
    (audioCtxRef.current as (AudioContext & SinkCapable) | null)?.setSinkId?.(sinkId).catch(() => {});
  }, [sinkId, audioStreams, mode, onAir]);

  /* ---- optional: stop receiving the languages nobody is listening to ---- */
  useEffect(() => {
    if (!BANDWIDTH_SAVER || mode !== "webrtc") return;
    const t = setTimeout(() => {
      channels.forEach((c) => {
        if (c.video) return;
        setTrackEnabled(c.id, c.id === active);
      });
    }, 2000);
    return () => clearTimeout(t);
  }, [active, mode, setTrackEnabled, channels]);

  /* ---- HLS fallback: the picture ---- */
  useEffect(() => {
    if (mode !== "hls") return;
    const el = videoRef.current;
    if (!el) return;

    let cancelled = false;
    el.srcObject = null;

    (async () => {
      const src = hlsUrl(broadcasterId);
      if (el.canPlayType("application/vnd.apple.mpegurl")) {
        el.src = src;
      } else {
        const Hls = (await import("hls.js")).default;
        if (cancelled || !Hls.isSupported()) return;
        const h = new Hls({ lowLatencyMode: true, liveSyncDurationCount: 3 });
        h.loadSource(src);
        h.attachMedia(el);
        hlsVideo.current = h;
      }
      el.play().then(
        () => setPlayBlocked(false),
        () => setPlayBlocked(true),
      );
    })();

    return () => {
      cancelled = true;
      hlsVideo.current?.destroy();
      hlsVideo.current = null;
    };
  }, [mode, broadcasterId]);

  /* ---- HLS fallback: the language audio, kept near the picture ---- */
  useEffect(() => {
    if (mode !== "hls") return;
    const video = videoRef.current;
    const audio = fallbackAudioRef.current;
    if (!video || !audio) return;

    const onFloor = active === videoChannel.id;

    hlsAudio.current?.destroy();
    hlsAudio.current = null;

    if (onFloor) {
      // No translation selected — the video element plays the floor
      // audio at full volume, nothing else is running.
      video.muted = muted;
      video.volume = 1;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      return;
    }

    // Translation selected — video keeps carrying the floor audio at
    // the viewer-chosen level (persisted from the slider) and the
    // translation audio plays on top at full volume. Mirrors the
    // WebRTC path.
    video.muted = muted;
    video.volume = floorLevel;

    // A language with no booth has no stream to load: the browser reads
    // its captions aloud (TranslationOverlay), over the floor set above.
    if (channelById(active)?.machine) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      return;
    }

    let cancelled = false;

    (async () => {
      const src = hlsUrl(active);
      if (audio.canPlayType("application/vnd.apple.mpegurl")) {
        audio.src = src;
      } else {
        const Hls = (await import("hls.js")).default;
        if (cancelled || !Hls.isSupported()) return;
        const h = new Hls({ lowLatencyMode: true, liveSyncDurationCount: 3 });
        h.loadSource(src);
        h.attachMedia(audio);
        hlsAudio.current = h;
      }
      audio.muted = muted;
      if (!muted) audio.play().catch(() => setMuted(true));
    })();

    // keep interpretation within ~1.5s of the picture
    const sync = setInterval(() => {
      if (!video.seekable.length || !audio.seekable.length) return;
      const vBehind = video.seekable.end(video.seekable.length - 1) - video.currentTime;
      const aBehind = audio.seekable.end(audio.seekable.length - 1) - audio.currentTime;
      if (Math.abs(vBehind - aBehind) > 1.5) {
        audio.currentTime = audio.seekable.end(audio.seekable.length - 1) - vBehind;
      }
    }, 10000);

    return () => {
      cancelled = true;
      clearInterval(sync);
      hlsAudio.current?.destroy();
      hlsAudio.current = null;
    };
  }, [mode, active, muted, videoChannel.id, floorLevel, channelById]);

  // HLS: the same dip under the browser's voice. Its own effect, so a
  // sentence starting or ending doesn't tear down and reload the
  // language audio above.
  useEffect(() => {
    if (mode !== "hls" || active === videoChannel.id) return;
    if (videoRef.current) videoRef.current.volume = floorNow;
  }, [mode, active, muted, videoChannel.id, floorNow]);

  // Nothing on air: AMS has no stream on the group and the status poll
  // doesn't see the programme either. When it does, the player is on its
  // way to HLS, and saying "not started" over a live programme was wrong.
  /* ---- is the broadcaster's picture actually arriving? ----
     A subscription can "succeed" and deliver nothing: the track stays
     muted, or the element never advances. While the server says the
     broadcaster is live, no frames for STALL_MS restarts the connection
     (at most every RESTART_EVERY_MS) instead of leaving a black box. The
     track's mute state works even while the picture is locked and the
     element has no source. ---- */
  const [hasPicture, setHasPicture] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [everPlayed, setEverPlayed] = useState(false);
  const lastFrameRef = useRef(Date.now());
  const lastRestartRef = useRef(0);
  const lastTimeRef = useRef(-1);
  useEffect(() => {
    setEverPlayed(false);
    lastFrameRef.current = Date.now();
  }, [broadcasterId]);
  useEffect(() => {
    const check = () => {
      const now = Date.now();
      let frames = false;
      if (mode === "hls") {
        const el = videoRef.current;
        frames = !!el && el.readyState >= 2 && !el.paused;
      } else {
        const track = videoStream?.getVideoTracks()[0];
        frames = !!track && track.readyState === "live" && !track.muted;
        const el = videoRef.current;
        if (frames && el && el.srcObject === videoStream && !el.paused) {
          // Unlocked and playing: the element must also be moving.
          if (el.currentTime !== lastTimeRef.current) lastTimeRef.current = el.currentTime;
          else if (el.readyState < 2) frames = false;
        }
      }
      if (frames) {
        lastFrameRef.current = now;
        setHasPicture(true);
        setStalled(false);
        setEverPlayed(true);
        return;
      }
      setHasPicture(false);
      setStalled(broadcasterLive && now - lastFrameRef.current >= STALL_MS && state !== "connecting");
      if (
        mode === "webrtc" &&
        shouldRestart({
          now,
          lastFrameAt: lastFrameRef.current,
          lastRestartAt: lastRestartRef.current,
          live: broadcasterLive,
          connected: state === "playing",
        })
      ) {
        lastRestartRef.current = now;
        restartProg();
      }
    };
    check();
    const t = setInterval(check, 2000);
    return () => clearInterval(t);
  }, [mode, videoStream, broadcasterLive, state, restartProg]);

  // Back to the tab, or back online: browsers pause or throttle background
  // media, and a phone that slept may hold a dead connection.
  useEffect(() => {
    const onBack = () => {
      if (document.visibilityState !== "visible") return;
      const el = videoRef.current;
      if (el && el.paused && (el.srcObject || el.currentSrc)) el.play().catch(() => setPlayBlocked(true));
      const now = Date.now();
      if (now - lastFrameRef.current > STALL_MS && now - lastRestartRef.current > RESTART_EVERY_MS) {
        lastRestartRef.current = now;
        restartProg();
      }
    };
    document.addEventListener("visibilitychange", onBack);
    window.addEventListener("online", onBack);
    return () => {
      document.removeEventListener("visibilitychange", onBack);
      window.removeEventListener("online", onBack);
    };
  }, [restartProg]);

  const phase = onAir || photoOnAir
    ? "playing"
    : viewerPhase({
        statusKnown,
        broadcasterLive,
        conn: state,
        hasPicture,
        everPlayed,
        stalled,
        playBlocked: playBlocked && !pictureLocked,
      });
  const notStarted = phase === "waiting";
  const watchLive = useCallback(() => {
    const el = videoRef.current;
    el?.play().then(
      () => setPlayBlocked(false),
      () => setPlayBlocked(true),
    );
    setMuted(false);
    audioCtxRef.current?.resume().catch(() => {});
  }, []);

  const unmute = useCallback(() => {
    setMuted(false);
    if (!volumeLocked) return;
    // iOS starts Web Audio only from a tap, and this is the tap. Ask for
    // media playback, too: Web Audio is otherwise silenced by the ring /
    // silent switch, which a plain media element never was, and the
    // floor now plays through it (Safari 16.4+; older ones ignore this).
    try {
      const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
      if (session) session.type = "playback";
    } catch {
      /* not offered here */
    }
    getAudioCtx()?.resume().catch(() => {});
  }, [volumeLocked, getAudioCtx]);

  // Sound without asking: the first tap, click or key press anywhere on the
  // page — typing a code counts — is the gesture browsers want before
  // sound. Once, whether or not the sound was refused: it also resumes an
  // AudioContext iOS left suspended and restarts anything left paused.
  useEffect(() => {
    if (!soundOnFirstTap) return;
    const events = ["click", "keydown", "touchend"] as const;
    const stop = () => events.forEach((e) => document.removeEventListener(e, start));
    function start() {
      stop();
      unmute();
      audioCtxRef.current?.resume().catch(() => {});
      const els = [
        ...Object.values(audioRefs.current),
        videoRef.current,
        featAudioRef.current,
        fallbackAudioRef.current,
      ];
      for (const el of els) {
        if (el && el.paused && (el.srcObject || el.currentSrc)) el.play().catch(() => {});
      }
    }
    events.forEach((e) => document.addEventListener(e, start));
    return stop;
  }, [soundOnFirstTap, unmute]);

  // Locked languages: whoever is listening hears the floor.
  useEffect(() => {
    if (languagesLocked) setActive(videoChannel.id);
  }, [languagesLocked, videoChannel.id]);

  const statusLabel =
    phase === "waiting"
      ? "Off air"
      : phase === "reconnecting"
        ? "Reconnecting…"
        : phase === "connecting"
          ? "Connecting…"
          : mode === "hls"
            ? "HLS · fallback"
            : "WebRTC · low latency";

  return (
    <div className="overflow-hidden rounded-xl border border-white/10 bg-[#101A20] shadow-2xl">
      <div className={showChat ? "grid lg:grid-cols-[minmax(0,1fr)_320px]" : ""}>
        <div className="flex min-w-0 flex-col gap-4 p-4">
          <div
            ref={videoBoxRef}
            className={
              isFullscreen
                ? "relative h-full w-full overflow-hidden bg-black"
                : "relative aspect-video overflow-hidden rounded-lg border border-white/10 bg-black"
            }
          >
            <video
              ref={videoRef}
              playsInline
              autoPlay
              muted
              // Full screen: the picture covers the whole screen, no black
              // bands (edges trimmed when its shape differs from the screen).
              className={"h-full w-full " + (isFullscreen ? "object-cover" : "object-contain")}
              data-stream-id={broadcasterId}
              data-phase={phase}
              onPlaying={() => setPlayBlocked(false)}
              style={onAir || photoOnAir || pictureLocked || (phase !== "playing" && phase !== "blocked") ? { visibility: "hidden" } : undefined}
            />

            {/* Featured participant replaces the programme picture while on air.
                The programme connection keeps running underneath. */}
            <video
              ref={featVideoRef}
              playsInline
              autoPlay
              muted
              className={"absolute inset-0 h-full w-full " + (isFullscreen ? "object-cover" : "object-contain")}
              style={{ display: onAir && !pictureLocked ? "block" : "none" }}
            />
            <audio ref={featAudioRef} autoPlay muted />

            {/* Featured with no camera: their photo, framed, above the banner. */}
            {photoOnAir && featured && (
              <div className="absolute inset-0 flex items-start justify-center bg-black pb-[24%] pt-[5%]">
                <div className="relative aspect-square h-full max-w-full">
                  <RosterPhoto
                    key={featured.photo}
                    src={featured.photo}
                    name={featured.label}
                    fill
                    className="rounded-xl border border-white/15 shadow-2xl"
                  />
                </div>
              </div>
            )}

            {/* Programme timer. Producer sets a countdown from the
                admin panel; every viewer sees the same digits ticking
                because they're computed from startedAt+duration, not
                from server-side heartbeats. Hidden when no timer is
                set OR when expiresBehaviour === "hide" and remaining
                is zero. Turns amber under 60s, red under 10s. */}
            {timer && (() => {
              const remaining =
                typeof timer.paused === "number"
                  ? Math.max(0, timer.paused)
                  : Math.max(0, timer.durationMs - (tickNow - timer.startedAt));
              const expired = remaining === 0 && timer.paused == null;
              if (expired && timer.expiresBehaviour === "hide") return null;
              const totalSec = Math.floor(remaining / 1000);
              const hh = Math.floor(totalSec / 3600);
              const mm = Math.floor((totalSec % 3600) / 60);
              const ss = totalSec % 60;
              const pad = (n: number) => String(n).padStart(2, "0");
              const digits = hh > 0 ? `${hh}:${pad(mm)}:${pad(ss)}` : `${pad(mm)}:${pad(ss)}`;
              const tone = expired
                ? "border-red-500/70 bg-red-500/25 text-red-100"
                : remaining <= 10_000
                  ? "border-red-500/60 bg-red-500/20 text-red-100"
                  : remaining <= 60_000
                    ? "border-amber-400/60 bg-amber-500/20 text-amber-100"
                    : "border-white/20 bg-black/60 text-white";
              return (
                <div
                  className={
                    "pointer-events-none absolute left-1/2 top-3 z-10 flex -translate-x-1/2 flex-col items-center gap-0.5 rounded-md border px-3 py-1.5 backdrop-blur " +
                    tone +
                    (expired && !timer.paused ? " animate-pulse" : "")
                  }
                >
                  <span className="font-mono text-[9.5px] uppercase tracking-[0.16em] opacity-80">
                    {typeof timer.paused === "number"
                      ? `${timer.label} · paused`
                      : expired
                        ? `${timer.label} · time's up`
                        : timer.label}
                  </span>
                  <span className="font-mono text-lg font-bold leading-tight tabular-nums sm:text-xl">
                    {digits}
                  </span>
                </div>
              );
            })()}

            {/* Lower third. Rendered only when featured is on air —
                otherwise the programme feed carries its own graphics
                and shouldn't have a name banner over it. Condition and
                country come from the roster meta captured at feature
                time, so this is a zero-network overlay: the info is
                already in `featured`. */}
            {(onAir || photoOnAir) && featured && !pictureLocked && (
              <div className="pointer-events-none absolute inset-x-4 bottom-4 z-10 flex items-center gap-3 rounded-md border-l-[3px] border-l-emerald-400 bg-gradient-to-r from-black/85 via-black/70 to-transparent px-4 py-2.5 sm:inset-x-6 sm:bottom-6 sm:max-w-[52ch] sm:gap-4 sm:px-5 sm:py-3">
                {/* Their roster photo, when the roster came with pictures. */}
                {!photoOnAir && <RosterPhoto src={featured.photo} name={featured.label} size={56} />}
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-lg font-bold uppercase tracking-wide text-white sm:text-xl">
                      {featured.label}
                    </span>
                    {featured.country && (
                      <span className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-white/70">
                        {featured.country}
                      </span>
                    )}
                  </div>
                  {featured.condition && (
                    <span className="line-clamp-2 text-sm font-medium text-white/85 sm:text-[15px]">
                      {featured.condition}
                    </span>
                  )}
                </div>
              </div>
            )}

            {/* one audio element per language subtrack (WebRTC mode) */}
            {Object.entries(audioStreams).map(([id, stream]) => (
              <audio
                key={id}
                lang={channelById(id)?.lang}
                autoPlay
                muted
                ref={(el) => {
                  audioRefs.current[id] = el;
                  if (el && el.srcObject !== stream) el.srcObject = stream;
                }}
              />
            ))}

            {/* language audio for HLS mode */}
            <audio ref={fallbackAudioRef} />

            {/* In full screen the logo (FullscreenBrand) takes the corner. */}
            <div className={"absolute left-3 flex items-center gap-2 " + (isFullscreen ? "top-[3.75rem]" : "top-3")}>
              {live.size > 0 ? (
                <span className="inline-flex items-center gap-1.5 rounded bg-red-600 px-2 py-1 font-mono text-[10.5px] tracking-[0.14em] text-white">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-white" />
                  ON AIR
                </span>
              ) : (
                <span className="rounded border border-white/15 bg-black/60 px-2 py-1 font-mono text-[10.5px] text-white/70">
                  OFF AIR
                </span>
              )}
              {viewers > 0 && (
                <span className="rounded border border-white/15 bg-black/60 px-2 py-1 font-mono text-[10.5px] text-white/70">
                  {viewers.toLocaleString()} watching
                </span>
              )}
            </div>

            <span className="absolute bottom-3 right-3 rounded border border-white/15 bg-black/60 px-2 py-1 font-mono text-[10.5px] text-white/70">
              {statusLabel}
            </span>

            {/* Nothing to see full screen while the picture is locked. */}
            {!pictureLocked && (
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
              title={isFullscreen ? "Exit fullscreen (Esc)" : "Fullscreen"}
              className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-md border border-white/15 bg-black/60 text-white/80 transition hover:bg-white/10"
            >
              {isFullscreen ? (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 3v4H5" />
                  <path d="M15 3v4h4" />
                  <path d="M9 21v-4H5" />
                  <path d="M15 21v-4h4" />
                </svg>
              ) : (
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3 8V3h5" />
                  <path d="M21 8V3h-5" />
                  <path d="M3 16v5h5" />
                  <path d="M21 16v5h-5" />
                </svg>
              )}
            </button>
            )}

            <div className="absolute bottom-3 left-3 flex items-center gap-3 rounded-md border border-white/15 bg-black/70 px-3 py-1.5 backdrop-blur">
              <span className="h-5 w-2 rounded-sm" style={{ background: activeChannel.color }} />
              <span className="flex flex-col leading-tight">
                <small className="font-mono text-[9.5px] uppercase tracking-[0.12em] text-white/50">
                  {onAir ? "On air" : "Listening in"}
                </small>
                <span className="text-[13px] font-semibold text-white">
                  {onAir ? `${featured?.label} — live` : activeChannel.label}
                </span>
              </span>
              {/*
                Live playback meter. Bar animates whenever there's audio
                on the wire — confirms sound is actually leaving the app
                even before the viewer has turned their speakers up. Goes
                flat when muted (no stream tapped) or when the selected
                language isn't broadcasting.
              */}
              <AudioMeter stream={muted ? null : playbackStream} />
            </div>

            {/*
              Translation overlay + browser-TTS. Mounts only when the
              viewer has picked a non-source language. Speaks silently
              when a real interpreter booth is publishing that language
              (audioStreams[active] present) so we don't talk over a
              human interpreter — captions still show, TTS stays muted.
            */}
            {active !== videoChannel.id && !onAir && (
              <TranslationOverlay
                room={room}
                lang={activeChannel.lang}
                active={!muted}
                muted={muted || Boolean(audioStreams[active])}
                onSpeaking={setVoiceSpeaking}
              />
            )}

            {pictureLocked && !notStarted && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black px-6 text-center">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-white/60" aria-hidden="true">
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
                <p className="max-w-[34ch] text-sm text-white/80">{pictureLocked}</p>
              </div>
            )}

            {(phase === "waiting" || phase === "connecting" || phase === "reconnecting") && (
              <div
                role="status"
                aria-live="polite"
                className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black px-6 text-center"
              >
                {phase !== "waiting" && (
                  <span aria-hidden="true" className="h-6 w-6 animate-spin rounded-full border-2 border-white/20 border-t-white/80" />
                )}
                <p className="max-w-[40ch] text-sm font-medium text-white/85">{PHASE_TEXT[phase]}</p>
                {phase === "waiting" && (
                  <p className="max-w-[44ch] text-xs text-white/50">It starts here by itself as soon as the host goes live.</p>
                )}
                {phase === "reconnecting" && (
                  <button
                    type="button"
                    onClick={restart}
                    className="rounded-md border border-white/20 px-4 py-2 text-sm text-white/80 transition hover:bg-white/10"
                  >
                    Try again now
                  </button>
                )}
              </div>
            )}

            {/* The browser wants a tap before it plays: one clear button. */}
            {phase === "blocked" && (
              <button
                type="button"
                onClick={watchLive}
                className="absolute inset-0 z-20 flex items-center justify-center bg-black/55"
              >
                <span className="rounded-full bg-white/95 px-6 py-3 text-base font-semibold text-neutral-900">
                  &#9654; Watch live
                </span>
              </button>
            )}
            {/* Sound refused until a tap. With sound-without-asking the first
                tap anywhere still does it; the button says so plainly. */}
            {phase !== "blocked" && muted && (soundOnFirstTap ? !notStarted : phase === "playing") && (
              <button
                type="button"
                onClick={unmute}
                className={
                  soundOnFirstTap
                    ? "absolute bottom-14 left-1/2 z-20 -translate-x-1/2 rounded-full bg-white/95 px-5 py-2 text-sm font-semibold text-neutral-900 shadow-lg"
                    : "absolute inset-0 z-20 flex items-center justify-center bg-black/45 backdrop-blur-[2px]"
                }
              >
                {soundOnFirstTap ? (
                  "Enable audio"
                ) : (
                  <span className="rounded-full bg-white/95 px-5 py-2.5 text-sm font-semibold text-neutral-900">Enable audio</span>
                )}
              </button>
            )}
          </div>

          {languagesLocked ? (
            <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2.5">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none text-white/50" aria-hidden="true">
                <rect x="4" y="11" width="16" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
              <span className="flex flex-col leading-tight">
                <small className="font-mono text-[10.5px] uppercase tracking-[0.14em] text-white/45">
                  Audio channel · {videoChannel.label}
                </small>
                <span className="text-sm text-white/75">{languagesLocked}</span>
              </span>
            </div>
          ) : (
            <div style={onAir ? { opacity: 0.45, pointerEvents: "none" } : undefined}>
              <ChannelRail
                channels={channels}
                more={machineChannels}
                live={live}
                active={active}
                onSelect={pickChannel}
              />
            </div>
          )}

          {/* For someone joining late: the programme so far, in their language. */}
          <CatchUp
            src={`/api/video/catchup?room=${encodeURIComponent(room)}`}
            lang={(languagesLocked ? videoChannel : activeChannel).lang}
            label={(languagesLocked ? videoChannel : activeChannel).label}
          />

          {/* Floor-level slider. Only relevant when a translation is
              picked — no reason to show it while the floor IS the
              only thing playing. Persisted per viewer in localStorage
              so a listener's preferred mix follows them across
              sessions. Also hidden while a participant is on air —
              the floor is silenced by featuring in that case. */}
          {active !== videoChannel.id && !onAir && (
            <div className="flex items-center gap-3 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/60">
                Floor
              </span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={floorLevel}
                onChange={(e) => updateFloorLevel(Number(e.target.value))}
                aria-label="Original-language (floor) volume"
                className="min-w-0 flex-1 accent-emerald-400"
              />
              <span className="w-10 text-right font-mono text-[11px] tabular-nums text-white/60">
                {floorLevel === 0 ? "mute" : Math.round(floorLevel * 100) + "%"}
              </span>
            </div>
          )}
          {onAir && (
            <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-amber-400/80">
              Language channels resume when the programme returns
            </p>
          )}
        </div>

        {showChat && <LiveChat room={room} code={activeChannel.code} />}
      </div>
    </div>
  );
}
