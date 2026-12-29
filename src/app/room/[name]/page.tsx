"use client";

import { errorMessage } from "@/lib/errorMessage";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "@/hooks/useFocusTrap";
import { useRouter, useSearchParams } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import {
  LiveKitRoom,
  RoomAudioRenderer,
  StartAudio,
  type LocalUserChoices,
  useRoomContext,
  useChat,
  useParticipants,
  useLocalParticipant,
} from "@livekit/components-react";
import { watchToolbarSpace } from "@/components/conference/roomLayout";
import MobileVideoConference from "@/components/MobileVideoConference";
import HostMenuOverlay from "@/components/HostMenuOverlay";
import MediaRequestPrompt from "@/components/MediaRequestPrompt";
import { RoomEvent, type Participant } from "livekit-client";
import { joinMedia, ROOM_OPTIONS } from "@/components/conference/roomOptions";
import { afterLeaveUrl } from "@/components/conference/leaveMeeting";
import "@livekit/components-styles";
import "./initials-overlay.css";
import "./presenter-view.css";
import ApplyPrejoinChoices from "@/components/ApplyPrejoinChoices";
import MobileMoreMenu from "@/components/MobileMoreMenu";
import ConferenceErrorBoundary from "@/components/ConferenceErrorBoundary";
import { RoomNameEntry, getLastChoices } from "@/components/RoomNameEntry";
import FullNamePrompt from "@/components/FullNamePrompt";
import MicLockNotice from "@/components/conference/MicLockNotice";
import ShareScreenHost from "@/components/conference/ShareScreen";
import { displayNameFor } from "@/lib/attendeeName";
import PresenceHeartbeat from "@/components/groups/PresenceHeartbeat";
import ParticipantCountBadge from "@/components/ParticipantCountBadge";
import RoomIdleController from "@/components/RoomIdleController";
import GoLiveButton from "@/components/GoLiveButton";
import {
  applyBackground,
  loadBackgroundMode,
  saveBackgroundMode,
  clearCustomBackground,
  getCustomBackgroundDataUrl,
  type BackgroundMode,
} from "@/lib/backgroundEffects";
import LiveCaptions from "@/components/LiveCaptions";
import MeetingCatchUp from "@/components/MeetingCatchUp";
import MeetingScribe from "@/components/MeetingScribe";
import CaptionsToggle from "@/components/CaptionsToggle";
import ConnectionReporter from "@/components/conference/ConnectionReporter";
import LiveTranslation from "@/components/LiveTranslation";
import ReactionsBar from "@/components/ReactionsBar";
import ChatPanel from "@/components/ChatPanel";
import MeetingPiP from "@/components/MeetingPiP";
import FeedbackButton from "@/components/feedback/FeedbackButton";
import BackgroundContinuity from "@/components/BackgroundContinuity";
import { HiddenVideosProvider } from "@/components/HiddenVideosProvider";
import HiddenVideoOverlay from "@/components/HiddenVideoOverlay";
import HiddenVideosBadge from "@/components/HiddenVideosBadge";
import DesktopMoreMenu from "@/components/DesktopMoreMenu";
import RaiseHandButton from "@/components/RaiseHandButton";
import SpotlightOverlay from "@/components/SpotlightOverlay";
import EndMeetingButton from "@/components/EndMeetingButton";
import TranscriptNoticeBanner from "@/components/TranscriptNoticeBanner";
import MeetingTimer from "@/components/MeetingTimer";
import InactivityDetector from "@/components/InactivityDetector";
import InactivityToggleButton from "@/components/InactivityToggleButton";
import SpeakerBadge from "@/components/SpeakerBadge"; import Whiteboard from "@/components/Whiteboard"; import PollsPanel from "@/components/PollsPanel"; import ManageParticipantsPanel from "@/components/ParticipantsPanel"; import TileRoleBadges from "@/components/TileRoleBadges"; import WaitingRoomPanel from "@/components/WaitingRoomPanel"; import BreakoutsPanel from "@/components/BreakoutsPanel";
import PlanGateOverlay from "@/components/PlanGateOverlay";
import { useNoSupportWidget } from "@/components/SupportWidget";
import { meetingInviteUrl, shareOrCopyInvite } from "@/lib/shareInvite";
import {
  Users,
  MessageSquare,
  Eye,
  EyeOff,
  Presentation,
  ChartBar,
  LayoutGrid,
  DoorOpen,
  Link as LinkIcon,
  Maximize,
  Minimize,
  Sparkles,
  Upload,
  X,
  PencilLine,
  Timer as TimerIcon,
} from "lucide-react";
import { BRAND } from "@/lib/brand";
import JoinProblem from "@/components/conference/JoinProblem";
import BigMeetingReceiver from "@/components/conference/BigMeetingReceiver";
import ChangeNameButton from "@/components/conference/ChangeNameButton";
import { receiveModeOf, type ReceiveMode } from "@/lib/bigMeeting";
import { connectWatch, explainConnectFailure, type JoinProblem as JoinProblemInfo } from "@/lib/connectOutcome";

// Shared toolbar button style — flat, transparent, lucide-icon + text label.
// Used by inline buttons in this file and mirrored in MeetingPiP,
// ParticipantCountBadge, GoLiveButton, and the RecordingControls button.
const TOOLBAR_BTN_CLASS =
  "inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-transparent px-2.5 py-1.5 text-xs text-neutral-200 hover:bg-white/10 hover:border-white/25 active:scale-[0.98] transition";

/**
 * A toolbar label that is always as wide as its longest state, so the
 * centred toolbar doesn't re-centre (and slide the next button under the
 * pointer) when "Whiteboard" becomes "Close whiteboard". The longest text
 * reserves its width from a hidden ::after (initials-overlay.css), not a
 * text node: the More menus read each button's textContent as its label.
 */
function StableLabel({ label, longest }: { label: string; longest: string }) {
  return (
    <span className="nc-stable-label" data-longest={longest}>
      {label}
    </span>
  );
}

type TokenResponse = { token: string; wsUrl: string; receive?: string; joinMuted?: boolean };

export default function RoomPage({ params }: { params: { name: string } }) {
  // No support chat bubble over the meeting's own controls.
  useNoSupportWidget();
  const router = useRouter();
  const { isLoaded, isSignedIn, user } = useUser();
  const [token, setToken] = useState<string | null>(null);
  const [wsUrl, setWsUrl] = useState<string | null>(null);
  // Big-meeting receiving (src/lib/bigMeeting.ts), as the token route said.
  const [receiveMode, setReceiveMode] = useState<ReceiveMode>({ receive: "all", joinMuted: false });
  const [error, setError] = useState<string | null>(null); const [waitingState, setWaitingState] = useState<"pending" | "denied" | null>(null); const [waitForHost, setWaitForHost] = useState<boolean>(false);
  const [choices, setChoices] = useState<LocalUserChoices | null>(null);
  const [copied, setCopied] = useState(false);
  // A join that did not get in (components/conference/JoinProblem): turned
  // back as full by the token route, or refused by LiveKit itself
  // (src/lib/connectOutcome.ts). Try again bumps joinAttempt for a new token.
  const [joinProblem, setJoinProblem] = useState<JoinProblemInfo | null>(null);
  const [joinAttempt, setJoinAttempt] = useState(0);
  // The "Full name for attendance" (src/lib/attendanceName.ts): required
  // before joining, confirmed on the join screen (or, for a link that joins
  // straight in, FullNamePrompt). It starts with the name they confirmed last
  // time; the token is only asked for after it is confirmed, and the server
  // turns a join back without one (attendance_name_required).
  const [attendancePrefill, setAttendancePrefill] = useState("");
  // The meeting's churches or groups, and their pick (src/lib/attendanceGroups.ts).
  const [attendanceGroups, setAttendanceGroups] = useState<string[]>([]);
  const [attendanceGroup, setAttendanceGroup] = useState("");
  const [attendanceLoaded, setAttendanceLoaded] = useState(false);
  const [attendanceError, setAttendanceError] = useState("");

  // The "Display name" on the join screen, when changed: the name everyone in
  // meetings sees from now on (/api/me/display-name).
  const chooseDisplayName = useCallback(async (name: string): Promise<string | null> => {
    try {
      const res = await fetch("/api/me/display-name", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const body = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (!res.ok || !body?.ok) return body?.message || "Your name could not be saved. Try again.";
      await user?.reload().catch(() => {});
      return null;
    } catch {
      return "Your name could not be saved. Check your connection and try again.";
    }
  }, [user]);

  const roomName = decodeURIComponent(params.name);
  const searchParams = useSearchParams();
  // Fall back to using the path slug as the event slug when ?event= is missing.
  // This makes URLs like /room/<slug> (no query) still resolve owner+role correctly,
  // and lets users type a renamed URL without remembering the query string.
  // Always a string: roomName is the route's own non-empty segment. The old
  // trailing `|| undefined` could not happen and typed every consumer as
  // possibly-missing.
  const eventSlug: string = searchParams?.get("event") || roomName;const [pageRoomRole, setPageRoomRole] = useState<string>("guest"); useEffect(() => { if (!eventSlug) return; let cancelled = false; fetch("/api/events/role?slug=" + encodeURIComponent(eventSlug), { cache: "no-store" }).then((r) => r.ok ? r.json() : null).then((j) => { if (!cancelled && j && typeof j.role === "string") setPageRoomRole(j.role); }).catch(() => {}); return () => { cancelled = true; }; }, [eventSlug]);
  useEffect(() => {
    if (!isLoaded || !isSignedIn) return;
    let cancelled = false;
    fetch(`/api/me/full-name?event=${encodeURIComponent(eventSlug)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j: { fullName?: unknown; groups?: unknown; group?: unknown } | null) => {
        if (cancelled) return;
        if (typeof j?.fullName === "string") setAttendancePrefill(j.fullName);
        if (Array.isArray(j?.groups)) setAttendanceGroups(j.groups.filter((g): g is string => typeof g === "string"));
        if (typeof j?.group === "string") setAttendanceGroup(j.group);
      })
      .catch(() => {})
      .finally(() => {
        // An empty field to fill in beats a screen that never lets them type.
        if (!cancelled) setAttendanceLoaded(true);
      });
    return () => { cancelled = true; };
  }, [isLoaded, isSignedIn, eventSlug]);
  const confirmAttendance = useCallback(async (fullName: string, group?: string): Promise<string | null> => {
    try {
      const res = await fetch("/api/me/full-name", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fullName, event: eventSlug, ...(group ? { group } : {}) }),
      });
      const body = (await res.json().catch(() => null)) as { fullName?: string; message?: string } | null;
      if (!res.ok || !body?.fullName) return body?.message || "Your name could not be saved. Try again.";
      setAttendancePrefill(body.fullName);
      if (group) setAttendanceGroup(group);
      setAttendanceError("");
      return null;
    } catch {
      return "Your name could not be saved. Check your connection and try again.";
    }
  }, [eventSlug]);
  // ?join=1 — a "join now" link (a KingsChat message or a notification):
  // go in with this browser's last camera and microphone choices instead of
  // the join screen, after confirming the attendance name (FullNamePrompt).
  // Admission is unchanged: the token route still decides, so someone not
  // invited lands in the waiting room as usual.
  const directJoin = searchParams?.get("join") === "1";
  // What the meeting shows them by: a KingsChat account's username, never
  // the attendance name (src/lib/attendeeName.ts).
  const accountDisplayName = displayNameFor(
    user
      ? {
          firstName: user.firstName,
          lastName: user.lastName,
          username: user.username,
          publicMetadata: user.publicMetadata,
          primaryEmailAddress: user.primaryEmailAddress ? { emailAddress: user.primaryEmailAddress.emailAddress } : null,
        }
      : null,
    "",
  );
  // Per-tab LiveKit identity suffix so the same Clerk user can join from
  // multiple tabs/browsers without being kicked for duplicate identity.
  // Stable across refresh in the same tab via sessionStorage; unique per tab.
  const tabNonce = useMemo(() => {
    if (typeof window === "undefined") return "";
    const KEY = "nc:tabNonce";
    let n = window.sessionStorage.getItem(KEY);
    if (!n) {
      n = (crypto.randomUUID?.() || Math.random().toString(36).slice(2))
        .replace(/-/g, "")
        .slice(0, 16);
      window.sessionStorage.setItem(KEY, n);
    }
    return n;
  }, []);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || !choices) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/livekit/token?room=${encodeURIComponent(roomName)}${eventSlug ? `&event=${encodeURIComponent(eventSlug)}` : ""}${tabNonce ? `&nonce=${encodeURIComponent(tabNonce)}` : ""}`,
          { cache: "no-store" }
        );
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          if (res.status === 403 && body?.error === "waiting_room") {
            if (!cancelled) {
              setWaitingState(body.status === "denied" ? "denied" : "pending");
            }
            try {
              const knock = await fetch("/api/waiting-room", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ op: "knock", slug: eventSlug }),
              });
              // Someone invited to a group meeting is admitted by this very
              // knock; go straight on to the token instead of showing the
              // waiting screen until the next 4-second knock.
              const answer = knock.ok ? await knock.json().catch(() => null) : null;
              if (!cancelled && answer?.status === "admitted") {
                setWaitingState(null);
              }
            } catch { }
            return;
          }
          if (res.status === 400 && body?.error === "attendance_name_required") {
            // Back to the name: the join screen, or the link's own step.
            if (!cancelled) {
              setAttendanceError(body.message || "Enter your full name for attendance");
              setChoices(null);
            }
            return;
          }
          if (res.status === 403 && body?.error === "room_full") {
            // The meeting's own cap, or the whole service (scope "service").
            if (!cancelled) setJoinProblem({ full: true, message: body.message || "This meeting is full." });
            return;
          }
          if (res.status === 403 && body?.error === "wait_for_host") {
            if (!cancelled) {
              setWaitForHost(true);
            }
            return;
          }
          // Prefer the friendly server-side `message` when the API
          // provided one — the bare `error` code (e.g. "room_full") is
          // opaque to the operator; the message spells out the plan,
          // the cap, and the current occupancy so a "why can't people
          // join" support call is instantly diagnosable.
          throw new Error(body.message || body.error || ("HTTP " + res.status));
        }
        const data = (await res.json()) as TokenResponse;
        if (cancelled) return;
        setReceiveMode(receiveModeOf(data));
        setToken(data.token);
        setWsUrl(data.wsUrl);
      } catch (e) {
        if (!cancelled) setError(errorMessage(e) || "Failed to fetch token");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isLoaded, isSignedIn, roomName, choices, eventSlug, waitingState, waitForHost, tabNonce, joinAttempt]);

  // While waiting in the queue, re-knock every 4s. When the host admits us
  // the response flips to "admitted" and we clear waitingState which causes
  // the token-fetch effect above to re-run and pull a real LiveKit token.
  useEffect(() => {
    if (!eventSlug || waitingState !== "pending") return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch("/api/waiting-room", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ op: "knock", slug: eventSlug }),
        });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        if (data.status === "admitted") {
          setWaitingState(null);
        } else if (data.status === "denied") {
          setWaitingState("denied");
        }
      } catch {
        // ignore - try again next tick
      }
    };
    const id = setInterval(tick, 4000);
    return () => { cancelled = true; clearInterval(id); };
  }, [eventSlug, waitingState]);

  // While waiting for host, poll /api/events/host-present every 3s. When the host arrives,
  // clear waitForHost which causes the token-fetch effect above to re-run.
  useEffect(() => {
    if (!waitForHost || !eventSlug) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(
          `/api/events/host-present?slug=${encodeURIComponent(eventSlug)}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        if (data.hostPresent) {
          setWaitForHost(false);
        }
      } catch {
        // ignore - try again next tick
      }
    };
    tick();
    const id = setInterval(tick, 3000);
    return () => { cancelled = true; clearInterval(id); };
  }, [eventSlug, waitForHost]);

  // Invite from the screen before joining: the share menu on a phone, a
  // copied link elsewhere (lib/shareInvite). The short URL when the slug
  // is known; the current location for orphan rooms.
  const copyLink = async () => {
    const outcome = await shareOrCopyInvite(meetingInviteUrl(eventSlug));
    if (outcome === "copied") {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  if (!isLoaded) return <div className="p-8">Loading…</div>;

  if (!isSignedIn) {
    // FRS §9: send the user to our custom /sign-in with redirect_url as a
    // query string param. Clerk's <RedirectToSignIn> uses hash-based routing
    // (URL becomes /sign-in#/?redirect_url=...), which server-rendered
    // page.tsx cannot read via searchParams — so the KingsChat href and the
    // ticket-processing handler both lost redirect_url and the user ended
    // up on the home page after auth.
    if (typeof window !== "undefined") {
      const target = window.location.pathname + (window.location.search || "");
      const url = "/sign-in?redirect_url=" + encodeURIComponent(target);
      window.location.replace(url);
    }
    return <div className="p-8">Redirecting…</div>;
  }

  if (error) {
    return (
      <div className="p-8 max-w-md mx-auto text-center">
        <h1 className="text-xl font-semibold mb-2">Could not join room</h1>
        <p className="text-sm text-white/70 mb-4">
          We couldn&apos;t get a connection token for <strong>{roomName}</strong>.
        </p>
        <p className="text-xs text-rose-300 break-all">{error}</p>
        <a href="/" className="inline-block mt-6 underline text-sm">
          ← Back to home
        </a>
      </div>
    );
  }

  if (!choices && directJoin) {
    return (
      <FullNamePrompt
        roomName={roomName}
        initial={attendancePrefill}
        groups={attendanceGroups}
        group={attendanceGroup}
        loaded={attendanceLoaded}
        error={attendanceError}
        onConfirm={async (fullName, group) => {
          const refused = await confirmAttendance(fullName, group);
          if (refused) return refused;
          setChoices({ username: accountDisplayName || "Guest", attendanceName: fullName, ...getLastChoices() } as LocalUserChoices);
          return null;
        }}
      />
    );
  }

  if (!choices) {
    const defaultUsername = accountDisplayName;

    return (
      <div className="min-h-[calc(100vh-65px)] flex flex-col items-center justify-center p-4 gap-4">
        {/* The room's name and its Invite button are in RoomNameEntry;
            a second copy above it showed two "Invite people" buttons. */}
        <div data-lk-theme="default" className="w-full max-w-xl">
          <RoomNameEntry
            roomName={roomName}
            defaultName={defaultUsername}
            onSubmit={(values) => setChoices(values as LocalUserChoices)}
            onCopyLink={copyLink}
            copied={copied}
            isHost={pageRoomRole === "host"}
            eventSlug={eventSlug}
            attendanceName={attendancePrefill}
            attendanceLoaded={attendanceLoaded}
            attendanceError={attendanceError}
            onConfirmAttendance={confirmAttendance}
            groups={attendanceGroups}
            group={attendanceGroup}
            onChangeDisplayName={chooseDisplayName}
          />
        </div>
      </div>
    );
  }

  if (waitForHost) {
    return (
      <div className="min-h-[calc(100vh-65px)] flex flex-col items-center justify-center p-8 gap-4 text-center">
        <div className="text-3xl">⏳</div>
        <h1 className="text-xl font-semibold">Waiting for the host to start the meeting</h1>
        <p className="text-sm opacity-70 max-w-md">
          The meeting hasn’t started yet. You’ll join automatically as soon as the host arrives.
        </p>
        <div className="text-xs opacity-50">Checking every few seconds…</div>
        <a href="/" className="mt-6 underline text-sm">← Back to home</a>
      </div>
    );
  }

  if (joinProblem) {
    return (
      <JoinProblem
        full={joinProblem.full}
        message={joinProblem.message}
        onRetry={() => {
          setJoinProblem(null);
          setToken(null);
          setWsUrl(null);
          setJoinAttempt((n) => n + 1);
        }}
      />
    );
  }

  if (waitingState) {
    return (
      <div className="min-h-[calc(100vh-65px)] flex flex-col items-center justify-center p-8 gap-3 text-center">
        <h1 className="text-xl font-semibold">
          {waitingState === "denied" ? "Entry denied" : "Waiting for the host…"}
        </h1>
        <p className="text-sm opacity-70 max-w-md">
          {waitingState === "denied"
            ? "The host did not let you in. Reach out to them if this looks wrong."
            : "We let the host know you’re here. You’ll join automatically once they admit you."}
        </p>
        <a href="/" className="mt-6 underline text-sm">
          ← Back to home
        </a>
      </div>
    );
  }
  if (!token || !wsUrl) return <div className="p-8">Connecting…</div>;

  return (
    <RoomContainer
      token={token}
      wsUrl={wsUrl}
      roomName={roomName}
      eventSlug={eventSlug}
      choices={choices}
      // Leaving (or being disconnected) asks how it went: a tap of the stars,
      // and words if something did not work (src/lib/meetingFeedback.ts).
      receiveMode={receiveMode}
      onLeave={() => router.push(afterLeaveUrl(eventSlug))}
      // Refused before ever getting in: say why, never "how did it go?".
      onJoinFailed={() => {
        void explainConnectFailure().then(setJoinProblem);
      }}
    />
  );
}

/**
 * RoleMetadataListener
 *
 * Subscribes to ParticipantMetadataChanged events on the local participant so that
 * server-side role changes (via POST /api/events/[id]/roles) are reflected
 * in the room UI without a rejoin. Must be rendered INSIDE <LiveKitRoom>.
 *
 * FRS §12.11: when the role actually transitions (not the initial resolution
 * that fires on connect) surface a toast so the user knows they were promoted
 * or demoted.
 */
function wireRoleLabel(role: string): string {
  if (role === "host") return "Host";
  if (role === "cohost") return "Moderator";
  return "Participant";
}

function RoleMetadataListener({ onRoleChange }: { onRoleChange: (role: string) => void }) {
  const room = useRoomContext();
  const prevRoleRef = useRef<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  useEffect(() => {
    if (!room) return;
    const notifyIfChanged = (newRole: string) => {
      const prev = prevRoleRef.current;
      if (prev && prev !== newRole) {
        setToast(`You're now a ${wireRoleLabel(newRole)}`);
      }
      prevRoleRef.current = newRole;
    };
    const apply = (_metadata: string | undefined, participant: Participant) => {
      try {
        if (participant.identity !== room.localParticipant.identity) return;
        const md = participant.metadata ? JSON.parse(participant.metadata) : null;
        if (md && typeof md.role === "string") {
          onRoleChange(md.role);
          notifyIfChanged(md.role);
        }
      } catch {
        // ignore malformed metadata
      }
    };
    try {
      const md = room.localParticipant.metadata ? JSON.parse(room.localParticipant.metadata) : null;
      if (md && typeof md.role === "string") {
        onRoleChange(md.role);
        // Seed prev without firing a toast — this is the initial resolution.
        prevRoleRef.current = md.role;
      }
    } catch { }
    room.on(RoomEvent.ParticipantMetadataChanged, apply);
    return () => {
      room.off(RoomEvent.ParticipantMetadataChanged, apply);
    };
  }, [room, onRoleChange]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(t);
  }, [toast]);

  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-room-chrome="true"
      style={{
        position: "fixed",
        top: 24,
        left: "50%",
        transform: "translateX(-50%)",
        zIndex: 90,
        padding: "8px 16px",
        borderRadius: 999,
        background: "rgba(17,17,24,0.9)",
        backdropFilter: "blur(10px)",
        WebkitBackdropFilter: "blur(10px)",
        border: "1px solid rgba(34,211,238,0.35)",
        color: "#e5f8ff",
        fontSize: 13,
        fontWeight: 600,
        letterSpacing: 0.2,
        boxShadow: "0 8px 24px rgba(0,0,0,0.4), 0 0 30px -10px rgba(34,211,238,0.5)",
        pointerEvents: "none",
      }}
    >
      {toast}
    </div>
  );
}

/**
 * RenameRedirectListener
 *
 * Listens for an "event_renamed" data packet from the rename API and hard-
 * redirects everyone in the old LiveKit room to the new URL. Must be rendered
 * INSIDE <LiveKitRoom> so useRoomContext() resolves.
 */
function RenameRedirectListener() {
  const room = useRoomContext();
  useEffect(() => {
    if (!room) return;
    const onData = (payload: Uint8Array) => {
      try {
        const txt = new TextDecoder().decode(payload);
        const msg = JSON.parse(txt) as { type?: string; roomUrl?: string; slug?: string };
        if (msg && msg.type === "event_renamed" && typeof msg.roomUrl === "string") {
          window.location.href = msg.roomUrl;
        } else if (msg && msg.type === "event_deleted") {
          try { alert("This meeting was deleted by the host."); } catch { /* alert blocked */ }
          window.location.href = "/";
        }
      } catch {
        /* ignore non-JSON packets */
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room]);
  return null;
}

/**
 * RenameUrlButton
 *
 * Host-only floating chip that lets the host rename the meeting URL/slug.
 * Old links keep working as aliases. Calling the API broadcasts an
 * event_renamed packet so all current participants redirect to the new URL.
 */
function humanizeRenameError(code?: string): string { switch ((code || "").toLowerCase()) { case "slug_taken": return "That URL is already taken. Try another."; case "invalid_slug": return "Invalid URL. Use lowercase letters, numbers, and dashes."; case "forbidden": return "Only the host can rename this meeting."; case "network_error": return "Network error. Check your connection and try again."; case "rename_failed": return "Rename failed. Please try again."; case "not_found": return "This meeting doesn't exist."; default: return code ? "Rename failed (" + code + ")." : "Rename failed. Please try again."; } }

/**
 * RenameUrlButton
 *
 * Previously a fixed top-right pill that hovered over the video area — but
 * that slot is where every participant tile's HostTileMenu kebab lives, so
 * the pill was covering the ⋮ button on the top-right tile.
 *
 * Now: a normal toolbar entry that lives inside `.room-toolbar` alongside
 * every other action, with `data-in-more="true"` so it collapses into the
 * DesktopMoreMenu on desktop and shows up in the MobileMoreMenu popover on
 * mobile via the same runtime scan. Clicking opens a centered modal — the
 * modal decouples the dropdown UI from any button position, so it never
 * has to anchor to a specific corner of the screen.
 */
function RenameUrlButton({
  roomRole,
  eventSlug,
}: {
  roomRole: string;
  eventSlug?: string;
}) {
  const [open, setOpen] = useState(false);
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const inputId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  // Escape is handled on the dialog itself, below. The trap also puts focus
  // in the slug field, its first control.
  useFocusTrap(dialogRef, open);
  if (roomRole !== "host" || !eventSlug) return null;
  const submit = async () => {
    const cleaned = (next || "").trim().toLowerCase();
    if (!cleaned) return;
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch("/api/events/rename", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ slug: eventSlug, newSlug: cleaned }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; roomUrl?: string };
      if (!res.ok || !j.ok || !j.roomUrl) {
        setErr(humanizeRenameError(j.error));
        setBusy(false);
        return;
      }
      window.location.href = j.roomUrl;
    } catch {
      setErr(humanizeRenameError("network_error"));
      setBusy(false);
    }
  };
  const close = () => {
    if (busy) return;
    setOpen(false);
    setErr(null);
  };
  return (
    <>
      <button
        type="button"
        data-room-chrome="true"
        data-toolbar-item="true"
        data-in-more="true"
        onClick={() => setOpen(true)}
        className={TOOLBAR_BTN_CLASS}
        title="Rename this meeting's URL"
      >
        <PencilLine size={16} aria-hidden />
        Rename URL
      </button>
      {open && (
        <div
          ref={dialogRef}
          tabIndex={-1}
          role="dialog"
          aria-modal="true"
          aria-label="Rename meeting URL"
          onClick={close}
          // Escape from anywhere in the dialog, not only the text field.
          onKeyDown={(e) => {
            if (e.key === "Escape") close();
          }}
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 80,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.7)",
            backdropFilter: "blur(6px)",
            WebkitBackdropFilter: "blur(6px)",
            padding: 16,
            outline: "none",
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="rounded-2xl border border-white/15 bg-zinc-900/98 backdrop-blur p-5 w-full max-w-sm shadow-2xl"
          >
            <div className="text-base font-semibold text-white mb-1">
              Rename meeting URL
            </div>
            <div className="text-[12px] text-white/60 mb-3">
              Lowercase letters, numbers, and dashes. The old link keeps working.
            </div>
            <label
              htmlFor={inputId}
              className="block text-[11px] uppercase tracking-wider text-white/60 mb-1"
            >
              New slug
            </label>
            <input
              id={inputId}
              type="text"
              value={next}
              onChange={(e) => setNext(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && next.trim()) submit();
              }}
              placeholder="my-meeting"
              className="w-full px-3 py-2 rounded-lg bg-black/40 border border-white/10 text-sm text-white outline-none focus:border-cyan-300 focus:ring-2 focus:ring-cyan-300/70"
            />
            {err && (
              <div className="text-[12px] text-rose-300 mt-2">{err}</div>
            )}
            <div className="flex justify-end gap-2 mt-4">
              <button
                type="button"
                onClick={close}
                className="px-3 py-1.5 rounded-lg text-[13px] text-white/70 hover:text-white hover:bg-white/5"
                disabled={busy}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submit}
                className="px-3.5 py-1.5 rounded-lg bg-cyan-500/85 hover:bg-cyan-500 text-[13px] font-medium text-white disabled:opacity-50 disabled:cursor-not-allowed"
                disabled={busy || !next.trim()}
              >
                {busy ? "Renaming…" : "Rename"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function RoomContainer({
  token,
  wsUrl,
  roomName,
  eventSlug,
  choices,
  receiveMode,
  onLeave,
  onJoinFailed,
}: {
  token: string;
  wsUrl: string;
  roomName: string;
  /** Always given: RoomPage falls back to roomName (see eventSlug there). */
  eventSlug: string;
  choices: LocalUserChoices;
  receiveMode: ReceiveMode;
  onLeave: () => void;
  onJoinFailed: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  // A disconnect before the room ever connected is a refused join, not
  // leaving (src/lib/connectOutcome.ts).
  const leaveRef = useRef({ onLeave, onJoinFailed });
  leaveRef.current = { onLeave, onJoinFailed };
  const [watch] = useState(() => connectWatch(() => leaveRef.current));
  // Where room-wide overlays that are rendered from inside the toolbar
  // (the recording indicators) portal to. The toolbar's transform makes it
  // the containing block of anything absolutely positioned inside it, and
  // its opacity and phone-size clipping apply to those children too.
  const [shellEl, setShellEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => setShellEl(containerRef.current), []);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [showChat, setShowChat] = useState(false); const [showWhiteboard, setShowWhiteboard] = useState(false); const [showPolls, setShowPolls] = useState(false); const [showBackgroundPicker, setShowBackgroundPicker] = useState(false); const [showParticipants, setShowParticipants] = useState(false); const [showWaitingRoom, setShowWaitingRoom] = useState(false); const [showTimer, setShowTimer] = useState(false);
  const [showBreakouts, setShowBreakouts] = useState(false);
  const [hideSelf, setHideSelf] = useState(false);
  const [roomRole, setRoomRole] = useState<string>("guest");
  const [ownerUserId, setOwnerUserId] = useState<string | null>(null);
  const [eventId, setEventId] = useState<string | null>(null);
  const [isMeetingLocked, setIsMeetingLocked] = useState(false);
  const [endPinRequired, setEndPinRequired] = useState(false);
  const [inactivityConfig, setInactivityConfig] = useState<{
    enabled?: boolean;
    warningMs?: number;
    responseMs?: number;
    autoRemove?: boolean;
    exemptAdmins?: boolean;
  } | null>(null);

  const [pendingKnockCount, setPendingKnockCount] = useState(0);
  const prevKnockCountRef = useRef(0);
  const knockAudioCtxRef = useRef<AudioContext | null>(null);

  // Attendance beacon (FRS §4). Fires "join" when the room mounts and "leave"
  // on unload or unmount. The LiveKit participant_joined/_left webhooks are
  // the authoritative source when configured; this beacon is the client-side
  // backstop. Deduped by a local flag so a hard nav that triggers both
  // beforeunload and cleanup doesn't emit two "leave" entries.
  useEffect(() => {
    if (!eventSlug) return;
    fetch("/api/attendance/beacon", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: eventSlug, action: "join" }),
      keepalive: true,
    }).catch(() => {});

    let leaveFired = false;
    const fireLeave = (preferSendBeacon: boolean) => {
      if (leaveFired) return;
      leaveFired = true;
      const payload = JSON.stringify({ slug: eventSlug, action: "leave" });
      if (
        preferSendBeacon &&
        typeof navigator !== "undefined" &&
        typeof navigator.sendBeacon === "function"
      ) {
        try {
          navigator.sendBeacon(
            "/api/attendance/beacon",
            new Blob([payload], { type: "application/json" }),
          );
          return;
        } catch {
          // fall through to fetch below
        }
      }
      fetch("/api/attendance/beacon", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: payload,
        keepalive: true,
      }).catch(() => {});
    };
    const onBeforeUnload = () => fireLeave(true);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      fireLeave(false);
    };
  }, [eventSlug]);

  useEffect(() => {
    const isHostOrCohost = roomRole === "host" || roomRole === "cohost";
    if (!isHostOrCohost || !eventSlug || showWaitingRoom) {
      prevKnockCountRef.current = 0;
      return;
    }
    let cancelled = false;
    const playChime = () => {
      try {
        const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        if (!knockAudioCtxRef.current) knockAudioCtxRef.current = new Ctor();
        const ctx = knockAudioCtxRef.current!;
        if (ctx.state === "suspended") ctx.resume().catch(() => { });
        const now = ctx.currentTime;
        [880, 1320].forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.value = freq;
          gain.gain.setValueAtTime(0.0001, now + i * 0.18);
          gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.18 + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.18 + 0.15);
          osc.connect(gain).connect(ctx.destination);
          osc.start(now + i * 0.18);
          osc.stop(now + i * 0.18 + 0.16);
        });
      } catch { }
    };
    const tick = async () => {
      try {
        const res = await fetch(`/api/waiting-room?slug=${encodeURIComponent(eventSlug)}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        const entries = Array.isArray(data.entries) ? data.entries : [];
        const count = entries.filter((e: { status?: string }) => e.status === "pending").length;
        setPendingKnockCount(count);
        if (count > prevKnockCountRef.current) playChime();
        prevKnockCountRef.current = count;
      } catch { }
    };
    tick();
    const id = setInterval(tick, 4000);
    return () => { cancelled = true; clearInterval(id); };
  }, [roomRole, eventSlug, showWaitingRoom]);

  useEffect(() => {
    const onChange = () => setIsFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);


  // Auto-open Polls panel when a peer dispatches the neo-open-polls event
  // (fired from the new-poll notification toast inside PollsPanel).
  useEffect(() => {
    const onOpen = () => setShowPolls(true);
    window.addEventListener('neo-open-polls', onOpen as EventListener);
    return () => window.removeEventListener('neo-open-polls', onOpen as EventListener);
  }, []);
  // Fetch event role (host/cohost/speaker/attendee/viewer/guest) for chrome decisions.
  useEffect(() => {
    if (!eventSlug) return;
    let cancelled = false;
    // Retry on viewer/guest a few times — handles Clerk session hydration race
    // and KV eventual-consistency right after instant-meeting creation, so the
    // owner reliably resolves to "host" instead of being stuck on the first
    // unauthenticated/empty response.
    const delays = [0, 400, 900, 1800, 3500];
    let attempt = 0;
    const tick = () => {
      if (cancelled) return;
      fetch("/api/events/role?slug=" + encodeURIComponent(eventSlug), { cache: "no-store" })
        .then((r) => r.ok ? r.json() : null)
        .then((j) => {
          if (cancelled) return;
          if (j && typeof j.role === "string") {
            setRoomRole(j.role);
            setOwnerUserId(typeof j.ownerUserId === "string" ? j.ownerUserId : null);
            setEventId(typeof j.id === "string" ? j.id : null);
            setIsMeetingLocked(Boolean(j.isLocked));
            setEndPinRequired(Boolean(j.endPinRequired));
            setInactivityConfig(
              j.inactivity && typeof j.inactivity === "object" ? j.inactivity : null,
            );
            const isElevated = j.role === "host" || j.role === "cohost" || j.role === "speaker";
            if (!isElevated && attempt < delays.length - 1) {
              attempt += 1;
              setTimeout(tick, delays[attempt]);
            }
          } else if (attempt < delays.length - 1) {
            attempt += 1;
            setTimeout(tick, delays[attempt]);
          }
        })
        .catch(() => {
          if (!cancelled && attempt < delays.length - 1) {
            attempt += 1;
            setTimeout(tick, delays[attempt]);
          }
        });
    };
    tick();
    return () => { cancelled = true; };
  }, [eventSlug]);

  // The top toolbar's own space. It floats (centred, over the room), so the
  // grid below used to start under it and its first row's names, menus and
  // enlarge buttons were covered. Its height is measured and handed to the
  // grid as --room-toolbar-space (initials-overlay.css): taller when it
  // grows, nothing when it folds away (phones fold it into More).
  // A callback ref: the toolbar remounts if the conference UI recovers
  // from an error (ConferenceErrorBoundary), and the new one is measured.
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    const shell = containerRef.current;
    if (!shell || !toolbarEl) return;
    return watchToolbarSpace(shell, toolbarEl);
  }, [toolbarEl]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const onDbl = (ev: MouseEvent) => {
      // Only a real double-click enlarges a tile on this screen. Spotlight
      // (for everyone) is a menu action now (SpotlightOverlay's
      // requestSpotlight); it used to arrive here as a made-up dblclick and
      // enlarge the tile too.
      if (!ev.isTrusted) return;
      const target = ev.target as HTMLElement | null;
      const tile = target?.closest(".lk-participant-tile") as HTMLElement | null;
      if (!tile) return;
      ev.preventDefault();
      try {
        if (document.fullscreenElement === tile) {
          document.exitFullscreen();
        } else {
          tile.requestFullscreen();
        }
      } catch (e) {
        console.error("Tile fullscreen failed", e);
      }
    };
    root.addEventListener("dblclick", onDbl);
    return () => root.removeEventListener("dblclick", onDbl);
  }, []);

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await containerRef.current?.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (e) {
      console.error("Fullscreen toggle failed", e);
    }
  };


  // Invite people from inside the meeting: the phone's share menu where
  // the browser has one (WhatsApp, KingsChat, SMS…), a copied link where
  // it has not (most desktops).
  const invite = async () => {
    const outcome = await shareOrCopyInvite(meetingInviteUrl(eventSlug));
    if (outcome === "copied") {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <div
      ref={containerRef}
      data-lk-theme="default"
      data-hide-self={hideSelf ? "true" : "false"}
      className="room-shell"
      style={{ position: "relative" }}
    >
      <LiveKitRoom
        serverUrl={wsUrl}
        token={token}
        connect={true}
        // Only the videos on screen, at the size shown: a 700-person meeting
        // overwhelmed phones without it (roomOptions.ts).
        options={ROOM_OPTIONS}
        // Big-meeting receiving: the room subscribes by itself
        // (BigMeetingReceiver) to the people speaking and the cameras on screen.
        connectOptions={{ autoSubscribe: receiveMode.receive !== "selective" }}
        // What was chosen on the join screen, and nothing more (roomOptions.ts);
        // muted on entering a big meeting (src/lib/bigMeeting.ts).
        audio={joinMedia(receiveMode.joinMuted ? false : choices.audioEnabled, choices.audioDeviceId)}
        video={joinMedia(choices.videoEnabled, choices.videoDeviceId)}
        onConnected={watch.onConnected}
        onDisconnected={watch.onDisconnected}
      >
        {/* Inside LiveKitRoom so a UI failure remounts the UI, not the call. */}
        <ConferenceErrorBoundary>
        <HiddenVideosProvider slug={eventSlug}>
        <RoleMetadataListener onRoleChange={setRoomRole} />
        <TileRoleBadges ownerUserId={ownerUserId} />
        <ApplyPrejoinChoices choices={choices} />
        <PresenceHeartbeat eventSlug={eventSlug} />
        {/* Each LiveKit reconnect, and why, to the server (connectionReport.ts). */}
        <ConnectionReporter slug={eventSlug} selective={receiveMode.receive === "selective"} />
        {/* Shown only while the browser is blocking the meeting's sound —
            as it can after joining straight from a notification, with no
            tap on the page yet. One tap starts it. */}
        <div style={{ position: "absolute", top: 72, left: "50%", transform: "translateX(-50%)", zIndex: 60 }}>
          <StartAudio label="Tap to turn on sound" />
        </div>
        <MobileMoreMenu />
        <div
          ref={setToolbarEl}
          data-room-chrome="true"
          className="room-toolbar"
          style={{
            position: "absolute",
            top: 8,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 12,
            display: "flex",
            flexWrap: "nowrap",
            alignItems: "center",
            gap: 6,
            padding: "6px 8px",
            borderRadius: 12,
            background: "rgba(11,16,32,0.75)",
            backdropFilter: "blur(12px)",
            WebkitBackdropFilter: "blur(12px)",
            border: "1px solid rgba(255,255,255,0.08)",
            boxShadow: "0 4px 20px rgba(0,0,0,0.45)",
            maxWidth: "calc(100vw - 24px)",
          }}
        >
          {/* Cluster 1: Communication */}
          <button
            type="button"
            data-room-chrome="true"
            onClick={() => setShowParticipants((v) => !v)}
            className={TOOLBAR_BTN_CLASS}
            title="Show participants"
          >
            <Users size={16} aria-hidden />
            People
          </button>
          <button
            type="button"
            data-room-chrome="true"
            onClick={() => setShowChat(true)}
            className={TOOLBAR_BTN_CLASS}
            title="Toggle chat"
          >
            <MessageSquare size={16} aria-hidden />
            Chat
          </button>
          <button
            type="button"
            data-room-chrome="true"
            data-in-more="true"
            onClick={() => setHideSelf((v) => !v)}
            className={TOOLBAR_BTN_CLASS}
            title="Hide your own video"
          >
            {hideSelf ? <Eye size={16} aria-hidden /> : <EyeOff size={16} aria-hidden />}
            {hideSelf ? "Show me" : "Hide me"}
          </button>

          <div className="self-stretch w-px bg-white/15" aria-hidden />

          {/* Cluster 2: Engagement */}
          <button
            type="button"
            data-room-chrome="true"
            onClick={() => setShowWhiteboard((v) => !v)}
            className={TOOLBAR_BTN_CLASS}
            title="Toggle whiteboard"
          >
            <Presentation size={16} aria-hidden />
            <StableLabel label={showWhiteboard ? "Close whiteboard" : "Whiteboard"} longest="Close whiteboard" />
          </button>
          <button
            type="button"
            data-room-chrome="true"
            onClick={() => setShowPolls((v) => !v)}
            className={TOOLBAR_BTN_CLASS}
            title="Toggle polls"
          >
            <ChartBar size={16} aria-hidden />
            <StableLabel label={showPolls ? "Close polls" : "Polls"} longest="Close polls" />
          </button>
          <button
            type="button"
            data-room-chrome="true"
            data-in-more="true"
            onClick={() => setShowBackgroundPicker(true)}
            className={TOOLBAR_BTN_CLASS}
            title="Change your background"
          >
            <Sparkles size={16} aria-hidden />
            Background
          </button>
          <MeetingPiP slug={eventSlug} />
          {(roomRole === "host" || roomRole === "cohost") && (
            <button
              type="button"
              data-room-chrome="true"
              onClick={() => setShowBreakouts((v) => !v)}
              className={TOOLBAR_BTN_CLASS}
              title="Toggle breakouts"
            >
              <LayoutGrid size={16} aria-hidden />
              <StableLabel label={showBreakouts ? "Close breakouts" : "Breakouts"} longest="Close breakouts" />
            </button>
          )}

          <div className="self-stretch w-px bg-white/15" aria-hidden />

          {/* Cluster 3: Room management */}
          {(roomRole === "host" || roomRole === "cohost") && (
            <button
              type="button"
              data-room-chrome="true"
              onClick={() => setShowWaitingRoom((v) => !v)}
              className={TOOLBAR_BTN_CLASS}
              title="Toggle waiting room"
            >
              <DoorOpen size={16} aria-hidden />
              <StableLabel
                label={showWaitingRoom ? "Close waiting" : (pendingKnockCount > 0 ? `Waiting (${pendingKnockCount})` : "Waiting")}
                longest={pendingKnockCount > 99 ? `Waiting (${pendingKnockCount})` : "Close waiting"}
              />
            </button>
          )}
          {(roomRole === "host" || roomRole === "cohost") && (
            <button
              type="button"
              data-room-chrome="true"
              data-in-more="true"
              onClick={() => setShowTimer((v) => !v)}
              className={TOOLBAR_BTN_CLASS}
              title="Meeting timer"
            >
              <TimerIcon size={16} aria-hidden />
              {showTimer ? "Hide timer" : "Timer"}
            </button>
          )}
          <button
            type="button"
            data-room-chrome="true"
            data-in-more="true"
            onClick={invite}
            className={TOOLBAR_BTN_CLASS}
            title="Invite people: share the meeting link"
          >
            <LinkIcon size={16} aria-hidden />
            {copied ? "Invite copied!" : "Invite"}
          </button>
          <FeedbackButton eventSlug={eventSlug} className={TOOLBAR_BTN_CLASS} />
          <ChangeNameButton className={TOOLBAR_BTN_CLASS} />
          <button
            type="button"
            data-room-chrome="true"
            data-in-more="true"
            onClick={toggleFullscreen}
            className={TOOLBAR_BTN_CLASS}
            title="Toggle fullscreen"
          >
            {isFullscreen ? <Minimize size={16} aria-hidden /> : <Maximize size={16} aria-hidden />}
            {isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          </button>
          <RenameUrlButton roomRole={roomRole} eventSlug={eventSlug} />
          <HiddenVideosBadge roomRole={roomRole} />
          <InactivityToggleButton
            roomRole={roomRole}
            eventId={eventId}
            config={inactivityConfig}
            onConfigChanged={setInactivityConfig}
          />
          <LiveTranslation />
          <MeetingCatchUp />
          <DesktopMoreMenu />

          <div className="self-stretch w-px bg-white/15" aria-hidden />

          {/* Cluster 4: Status + primary actions.
              FRS §2 hides recording/go-live *controls* from non-hosts, but
              non-hosts still need to see the receive-side indicators (flash
              + dot for recording, flash + dot for go-live). Both components
              stay mounted for all roles and gate the toolbar buttons
              internally on roomRole === 'host'. */}
          <ParticipantCountBadge />
          <RecordingControls roomName={roomName} roomRole={roomRole} overlayHost={shellEl} />
          <GoLiveButton roomName={roomName} eventSlug={eventSlug} roomRole={roomRole} />
          <EndMeetingButton slug={eventSlug} roomRole={roomRole} endPinRequired={endPinRequired} />
        </div>
        <RaiseHandButton isHost={roomRole === "host" || roomRole === "cohost"} />
        <SpotlightOverlay isHost={roomRole === "host" || roomRole === "cohost"} />
        <ChatTranscriptDownloader roomName={roomName} />
        <InitialsOverlay />
        <RoomIdleController /><MobileVideoConference hideSelf={hideSelf} onToggleHideSelf={() => setHideSelf((v) => !v)} ownerUserId={ownerUserId} />
        <HostMenuOverlay isHost={roomRole === "host" || roomRole === "cohost"} roomRole={roomRole} slug={eventSlug} />
        <MediaRequestPrompt />
        {/* "Your microphone and camera are locked…" / "You can now turn…" */}
        <MicLockNotice />
        {/* "Your camera is off": asked before sharing a screen; and why a share did not start. */}
        <ShareScreenHost />
        {receiveMode.receive === "selective" && <BigMeetingReceiver joinedMuted={receiveMode.joinMuted && choices.audioEnabled !== false} />}
        <RoomAudioRenderer />
        <BackgroundContinuity eventName={roomName} eventSlug={eventSlug} />
        <HiddenVideoOverlay />
        <LiveCaptions />
        <MeetingScribe />
        <TranscriptNoticeBanner />
        <MeetingTimer
          slug={eventSlug}
          roomRole={roomRole}
          open={showTimer}
          onClose={() => setShowTimer(false)}
        />
        <InactivityDetector roomRole={roomRole} eventSlug={eventSlug} config={inactivityConfig} />
        <CaptionsToggle roomRole={roomRole} roomName={roomName} eventSlug={eventSlug} />
        <ReactionsBar />
        <ChatPanel eventId={roomName} open={showChat} onClose={() => setShowChat(false)} isHost={roomRole === 'host' || roomRole === 'cohost'} />
        <Whiteboard open={showWhiteboard} onClose={() => setShowWhiteboard(false)} />
        <PollsPanel open={showPolls} onClose={() => setShowPolls(false)} />
        <ManageParticipantsPanel open={showParticipants} onClose={() => setShowParticipants(false)} isHost={roomRole === "host" || roomRole === "cohost"} roomRole={roomRole} slug={eventSlug} ownerUserId={ownerUserId} isLocked={isMeetingLocked} onLockChanged={setIsMeetingLocked} />
        <WaitingRoomPanel open={showWaitingRoom} onClose={() => setShowWaitingRoom(false)} eventSlug={eventSlug} isHost={roomRole === "host" || roomRole === "cohost"} />          <BreakoutsPanel open={showBreakouts} onClose={() => setShowBreakouts(false)} isHost={roomRole === "host" || roomRole === "cohost"} eventSlug={eventSlug} /><PlanGateOverlay />
        <SpeakerBadge />
        <RenameRedirectListener />
        <BackgroundPickerPanel
          open={showBackgroundPicker}
          onClose={() => setShowBackgroundPicker(false)}
          roomSlug={roomName}
        />
        </HiddenVideosProvider>
        </ConferenceErrorBoundary>
      </LiveKitRoom>
    </div>
  );
}

/**
 * Tags every participant tile with data-initials and a CSS color variable so
 * the stylesheet can render a colored circular avatar over the silhouette
 * when the camera is off. Re-runs whenever participants change.
 */
function InitialsOverlay() {
  // NUCLEAR: read names from useParticipants() (JWT source of truth) and
  // refuse to mark a tile "ready" until the real name has been present
  // for at least 600ms. Prevents any "GU"/"Guest User" placeholder flash.
  const participants = useParticipants();
  const firstSeenRef = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const PLACEHOLDERS = new Set(["", "guest", "guest user", "unknown", "?"]);
    const READY_DELAY_MS = 600;

    const seen = firstSeenRef.current;
    const now = Date.now();
    const liveIdentities = new Set<string>();
    for (const p of participants) {
      liveIdentities.add(p.identity);
      if (!seen.has(p.identity)) seen.set(p.identity, now);
    }
    for (const id of [...seen.keys()]) {
      if (!liveIdentities.has(id)) seen.delete(id);
    }

    const realNames = new Set<string>();
    for (const p of participants) {
      const n = (p.name || "").trim();
      if (n && !PLACEHOLDERS.has(n.toLowerCase())) realNames.add(n);
    }

    const seenValues = [...seen.values()];
    const earliestSeen = seenValues.length ? Math.min(...seenValues) : now;
    const enoughTimeElapsed = now - earliestSeen >= READY_DELAY_MS;

    const apply = () => {
      const tiles = document.querySelectorAll<HTMLElement>(
        ".lk-participant-tile"
      );
      tiles.forEach((tile) => {
        const nameEl = tile.querySelector<HTMLElement>(
          ".lk-participant-name"
        );
        const raw = (nameEl?.textContent || "").trim();
        const lower = raw.toLowerCase();

        // Hide the captions agent tile from the participant grid. The agent
        // participant joins as a regular LiveKit participant (required for audio
        // subscription) but has no camera/audio of its own, so its placeholder
        // tile shouldn't be visible. Match by identity-style "agent-" name prefix
        // since LiveKit doesn't expose participant.identity as a tile attribute.
        if (raw.startsWith("agent-")) {
          tile.setAttribute("data-nc-hide", "true");
          return;
        }
        tile.removeAttribute("data-nc-hide");

        const nameIsReal =
          raw.length > 0 &&
          !PLACEHOLDERS.has(lower) &&
          realNames.has(raw);

        if (!nameIsReal) {
          tile.removeAttribute("data-initials");
          tile.removeAttribute("data-initials-ready");
          tile.style.removeProperty("--lk-initials-bg");
          return;
        }

        tile.setAttribute("data-initials", getInitials(raw));
        tile.style.setProperty("--lk-initials-bg", stringToColor(raw));

        if (enoughTimeElapsed) {
          tile.setAttribute("data-initials-ready", "true");
        } else {
          tile.removeAttribute("data-initials-ready");
        }
      });
    };

    apply();
    const timeoutId = window.setTimeout(apply, READY_DELAY_MS + 50);

    const root = document.querySelector<HTMLElement>("[data-lk-theme]");
    if (!root) {
      const intervalId = window.setInterval(apply, 100);
      return () => {
        window.clearInterval(intervalId);
        window.clearTimeout(timeoutId);
      };
    }

    const observer = new MutationObserver(apply);
    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-lk-video-muted"],
    });

    return () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
    };
  }, [participants]);

  return null;
}

/**
 * Record button + REC indicator banner + presigned download URL toast.
 *
 * Anyone in the room can start/stop a recording. State is broadcast to all
 * participants over the LiveKit data channel so everyone sees a red REC
 * banner while it's running.
 */
function RecordingControls({
  roomName,
  roomRole,
  overlayHost,
}: {
  roomName: string;
  roomRole: string | null;
  /** The room shell. The REC indicators and the toast portal there: this
   *  component sits inside the toolbar, which would hide and clip them. */
  overlayHost: HTMLElement | null;
}) {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();

  // Local recording state (this client started/stopped). audioEgressId is
  // the parallel audio-only egress (.ogg sidecar) and may be null if that
  // sidecar failed to start — the video egress is still authoritative.
  const [egressId, setEgressId] = useState<string | null>(null);
  const [filepath, setFilepath] = useState<string | null>(null);
  const [audioEgressId, setAudioEgressId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Globally observed recording state (any participant is recording)
  const [remoteRecording, setRemoteRecording] = useState<{
    by: string;
  } | null>(null);

  // Toast for download URL after stop
  const [toast, setToast] = useState<{
    message: string;
    url?: string;
  } | null>(null);

  // LiveKit's own word on whether the room is being recorded, whoever
  // started it. The data message above only arrives from another web
  // client, and only to clients already in the room when it was sent: a
  // recording started from the mobile app, or before this tab joined,
  // never showed REC here.
  const [lkRecording, setLkRecording] = useState<boolean>(
    () => !!room?.isRecording,
  );
  useEffect(() => {
    if (!room) return;
    setLkRecording(!!room.isRecording);
    const onStatus = (recording: boolean) => {
      setLkRecording(recording);
      // Nothing is recording at all: a REC left from a lost "stopped"
      // message would otherwise stay up for the rest of the meeting.
      if (!recording) setRemoteRecording(null);
    };
    room.on(RoomEvent.RecordingStatusChanged, onStatus);
    return () => {
      room.off(RoomEvent.RecordingStatusChanged, onStatus);
    };
  }, [room]);

  // This tab stopped its recording and LiveKit has not yet said so: egress
  // takes a few seconds to finish the file, and room.isRecording stays true
  // until it has. Without this, those seconds read as a recording started
  // elsewhere — "Being recorded from another device", button disabled.
  const [finishing, setFinishing] = useState(false);
  useEffect(() => {
    if (!finishing) return;
    if (!lkRecording) {
      setFinishing(false);
      return;
    }
    // If LiveKit's word never comes, stop waiting rather than hide a
    // recording someone really did start.
    const t = setTimeout(() => setFinishing(false), 60_000);
    return () => clearTimeout(t);
  }, [finishing, lkRecording]);

  const isRecording = !!egressId || !!remoteRecording || (lkRecording && !finishing);
  /** Recording, but started somewhere else: this tab cannot stop it (the
   *  stop route needs an egress id only the starter has), and Record would
   *  start a second one. */
  const recordingElsewhere = isRecording && !egressId;
  const isHost = roomRole === "host" || roomRole === "cohost";
  // Added by name (the token's canRecord) records too.
  const mayRecord = useMemo(() => {
    if (isHost) return true;
    try {
      return (JSON.parse(localParticipant?.metadata || "{}") as { canRecord?: boolean }).canRecord === true;
    } catch {
      return false;
    }
  }, [isHost, localParticipant?.metadata]);

  // Brief "Recording started" flash shown to non-hosts on the false→true
  // transition. Hosts keep the full persistent REC banner; non-hosts get a
  // 3.5s flash + a small always-on REC pill (privacy notice). Mid-recording
  // joiners only see the pill — the data-channel message isn't replayed, so
  // they won't get the flash. Acceptable trade-off; see PR for follow-up.
  const [showStartFlash, setShowStartFlash] = useState(false);
  const wasRecordingRef = useRef(false);
  useEffect(() => {
    if (!isHost && isRecording && !wasRecordingRef.current) {
      wasRecordingRef.current = true;
      setShowStartFlash(true);
      const t = setTimeout(() => setShowStartFlash(false), 3500);
      return () => clearTimeout(t);
    }
    if (!isRecording && wasRecordingRef.current) {
      wasRecordingRef.current = false;
      setShowStartFlash(false);
    }
  }, [isRecording, isHost]);

  // Recording duration tracking (PR #24): wall-clock since the local
  // start, or since first observing a remote recording flip on.
  const [recordingStartedAt, setRecordingStartedAt] = useState<number | null>(null);
  const [recordingNow, setRecordingNow] = useState<number>(() => Date.now());
  useEffect(() => {
    if (isRecording) {
      setRecordingStartedAt((prev) => prev ?? Date.now());
      const t = setInterval(() => setRecordingNow(Date.now()), 1000);
      return () => clearInterval(t);
    } else {
      setRecordingStartedAt(null);
    }
  }, [isRecording]);
  const recordingElapsed = (() => {
    if (!isRecording || !recordingStartedAt) return null;
    const total = Math.max(0, Math.floor((recordingNow - recordingStartedAt) / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n: number) => n.toString().padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  })();

  // Subscribe to recording state messages from other participants.
  useEffect(() => {
    if (!room) return;
    const onData = (payload: Uint8Array, participant?: Participant) => {
      try {
        const msg = JSON.parse(new TextDecoder().decode(payload));
        if (msg?.type === "recording") {
          if (msg.active) {
            setRemoteRecording({
              by: msg.by || participant?.name || participant?.identity || "Someone",
            });
          } else {
            setRemoteRecording(null);
          }
        }
      } catch {
        // ignore
      }
    };
    room.on(RoomEvent.DataReceived, onData);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
    };
  }, [room, roomRole]);

  // Expose record toggle to MobileControlBar so it can trigger this directly
  // instead of proxying a .click() to the (CSS-hidden) top-toolbar button.
  useEffect(() => {
    (window as Window & { __ncRecordToggle?: () => void }).__ncRecordToggle = () => {
      if (busy) return;
      if (egressId) {
        stop();
      } else {
        start();
      }
    };
    return () => {
      try { delete (window as Window & { __ncRecordToggle?: () => void }).__ncRecordToggle; } catch { }
    };
  });

  const broadcast = async (active: boolean) => {
    try {
      const me =
        localParticipant.name || localParticipant.identity || "Someone";
      const payload = new TextEncoder().encode(
        JSON.stringify({ type: "recording", active, by: me })
      );
      await localParticipant.publishData(payload, { reliable: true });
    } catch (e) {
      console.error("publishData recording failed", e);
    }
  };

  const doStart = async () => {
    if (busy || isRecording) return;
    setBusy(true);
    try {
      const res = await fetch("/api/livekit/egress/start", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ room: roomName }),
      });
      const data = await res.json();
      // The server's sentence where it gave one (a plan refusal says what
      // to do); its code otherwise.
      if (!res.ok) throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
      setEgressId(data.egressId);
      setFilepath(data.filepath);
      setAudioEgressId(data.audioEgressId ?? null);
      setRemoteRecording({
        by: localParticipant.name || localParticipant.identity || "You",
      });
      await broadcast(true);
      // Near the plan's monthly recording hours, the server says so here;
      // left up long enough to read.
      // Nobody sending sound or video yet: the server says the recorder waits.
      const extra = [data.warning, data.notice].filter((s): s is string => typeof s === "string" && s !== "").join(" ");
      setToast({ message: extra ? `Recording started. ${extra}` : "Recording started" });
      setTimeout(() => setToast(null), extra ? 10000 : 3000);
    } catch (e) {
      console.error("start recording failed", e);
      // Longer visible time on failure — 5 s is too short to read a
      // real error message like "Missing env: LIVEKIT_API_KEY" or the
      // LiveKit egress-worker-unreachable text. 12 s gives the operator
      // a chance to actually see what broke.
      setToast({ message: `Could not start recording: ${errorMessage(e) || e}` });
      setTimeout(() => setToast(null), 12000);
    } finally {
      setBusy(false);
    }
  };

  // Who records: hosts, cohosts, and anyone the owner added to the meeting
  // by name (the token marks them canRecord) — the owner's decision of
  // 2026-10-15, replacing host-only (2026-09-28). The server checks again.
  const start = doStart;

  const stop = async () => {
    if (busy || !egressId) return;
    setBusy(true);
    try {
      const res = await fetch("/api/livekit/egress/stop", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ egressId, filepath, audioEgressId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setFinishing(true);
      setEgressId(null);
      setFilepath(null);
      setAudioEgressId(null);
      setRemoteRecording(null);
      await broadcast(false);
      if (data.nothingRecorded) {
        // The recorder never began, so there is no file: the server's words.
        setToast({ message: typeof data.message === "string" ? data.message : "Nothing was recorded." });
        setTimeout(() => setToast(null), 10000);
      } else if (data.downloadUrl) {
        setToast({
          message: "Recording ready (link valid for 24h)",
          url: data.downloadUrl,
        });
      } else {
        setToast({ message: "Recording stopped (file uploading…)" });
        setTimeout(() => setToast(null), 5000);
      }
    } catch (e) {
      console.error("stop recording failed", e);
      setToast({ message: `Could not stop recording: ${errorMessage(e) || e}` });
      setTimeout(() => setToast(null), 5000);
    } finally {
      setBusy(false);
    }
  };

  // Portalled to the room shell (see overlayHost). Vertical position comes
  // from initials-overlay.css: below the toolbar where it shows, at the top
  // where it folds into the More menu.
  const overlays = (
    <>
      {/* Host/cohost: full persistent REC banner with live timer */}
      {isHost && isRecording && (
        <div
          data-room-chrome="true"
          className="nc-rec-banner"
          style={{
            position: "absolute",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 11,
            display: "flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 10px",
            borderRadius: 999,
            background: "rgba(220, 38, 38, 0.95)",
            color: "#fff",
            fontSize: 12,
            fontWeight: 700,
            letterSpacing: 0.5,
            boxShadow: "0 2px 6px rgba(0,0,0,0.25)",
          }}
        >
          <span
            className="nc-rec-pulse"
            aria-hidden
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: "#fff",
              boxShadow: "0 0 6px #fff",
            }}
          />
          REC          {recordingElapsed ? (
            <span style={{ fontWeight: 600, opacity: 0.95, marginLeft: 4 }}>
              {recordingElapsed}
            </span>
          ) : null}

          {remoteRecording?.by ? (
            <span style={{ fontWeight: 400, opacity: 0.9 }}>
              · {remoteRecording.by}
            </span>
          ) : null}
        </div>
      )}

      {/* Non-host: brief "Recording started" flash on the false→true edge */}
      {!isHost && isRecording && (
        <div
          data-room-chrome="true"
          className="nc-rec-flash"
          role="status"
          aria-live="polite"
          style={{
            position: "absolute",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 11,
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 14px",
            borderRadius: 999,
            background: "rgba(17,17,24,0.85)",
            backdropFilter: "blur(8px)",
            WebkitBackdropFilter: "blur(8px)",
            border: "1px solid rgba(239,68,68,0.4)",
            color: "rgb(252,165,165)",
            fontSize: 12,
            fontWeight: 600,
            letterSpacing: 0.3,
            boxShadow: "0 2px 8px rgba(0,0,0,0.35)",
            pointerEvents: "none",
            opacity: showStartFlash ? 1 : 0,
            transition: showStartFlash
              ? "opacity 200ms ease-out"
              : "opacity 300ms ease-in",
          }}
        >
          <span
            className="nc-rec-soft-pulse"
            aria-hidden
            style={{
              width: 8,
              height: 8,
              borderRadius: "50%",
              background: "#ef4444",
              boxShadow: "0 0 6px rgba(239,68,68,0.7)",
            }}
          />
          Recording started
        </div>
      )}

      {/* Non-host: persistent small REC pill, the continuous privacy notice.
          Where the hosts' banner sits, so "recording" has one place for
          everyone. A word, not only a red dot, and one screen readers can
          find; the flash above is what announces the start. */}
      {!isHost && isRecording && (
        <div
          data-room-chrome="true"
          className="nc-rec-banner"
          role="img"
          aria-label="Recording in progress"
          title="Recording in progress"
          style={{
            position: "absolute",
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 11,
            display: "flex",
            alignItems: "center",
            gap: 5,
            padding: "2px 8px",
            borderRadius: 999,
            background: "rgba(220, 38, 38, 0.95)",
            color: "#fff",
            fontSize: 11,
            fontWeight: 700,
            lineHeight: "16px",
            letterSpacing: 0.5,
            boxShadow: "0 2px 6px rgba(0,0,0,0.25)",
            pointerEvents: "none",
          }}
        >
          <span
            className="nc-rec-soft-pulse"
            aria-hidden
            style={{ width: 6, height: 6, borderRadius: "50%", background: "#fff" }}
          />
          <span aria-hidden>REC</span>
        </div>
      )}

      {/* Toast (e.g. download URL). While it shows, the Spotlight hint
          steps aside (initials-overlay.css): it sat over a message taller
          than one line and hid it. */}
      {toast && (
        <div
          data-room-chrome="true"
          className="nc-room-toast"
          style={{
            position: "absolute",
            bottom: 80,
            left: "50%",
            transform: "translateX(-50%)",
            zIndex: 12,
            maxWidth: 420,
            padding: "10px 14px",
            background: "rgba(17,17,24,0.95)",
            color: "#fff",
            borderRadius: 8,
            fontSize: 13,
            boxShadow: "0 8px 24px rgba(0,0,0,0.4)",
            display: "flex",
            alignItems: "center",
            gap: 10,
          }}
        >
          <span>{toast.message}</span>
          {toast.url && (
            <a
              href={toast.url}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                color: "#60a5fa",
                textDecoration: "underline",
                fontWeight: 600,
              }}
            >
              Download
            </a>
          )}
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss"
            title="Dismiss"
            className="ml-1.5 rounded-full p-1 text-white/70 hover:text-white hover:bg-white/10 transition"
          >
            <X size={14} aria-hidden />
          </button>
        </div>
      )}
    </>
  );

  return (
    <>
      {overlayHost && createPortal(overlays, overlayHost)}

      {/* Record button — sits in the room toolbar cluster 4 alongside Go Live.
          Hosts, cohosts, and people added to the meeting by name. */}
      {mayRecord && (
        <button
          type="button"
          data-room-chrome="true"
          onClick={egressId ? stop : start}
          disabled={busy || recordingElsewhere || finishing}
          title={egressId ? "Stop recording" : finishing ? "Saving the recording…" : recordingElsewhere ? "Being recorded from another device" : "Start recording"}
          className={
            (egressId
              ? "inline-flex items-center gap-1.5 rounded-lg border border-red-500 bg-red-600/90 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-red-500 active:scale-[0.98] transition"
              : "inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-transparent px-2.5 py-1.5 text-xs text-neutral-200 hover:bg-white/10 hover:border-white/25 active:scale-[0.98] transition") +
            (busy ? " opacity-60 cursor-wait" : "")
          }
        >
          {/* One icon slot and one width for every state, so starting or
              stopping doesn't shift the toolbar under the pointer. */}
          <span
            className={"inline-block h-2 w-2 " + (egressId && !busy ? "bg-white" : "rounded-full bg-red-500")}
            aria-hidden
          />
          <StableLabel
            label={busy ? "…" : egressId ? "Stop recording" : finishing ? "Saving…" : recordingElsewhere ? "Recording…" : "Record"}
            longest="Stop recording"
          />
        </button>
      )}
    </>
  );
}

/**
 * BackgroundPickerPanel
 *
 * Inside <LiveKitRoom>: renders the background-effects modal with 6 tiles
 * (None, Blur, Office, Library, Gradient, Upload/Custom) wired to LiveKit's
 * @livekit/track-processors. Persists selection in localStorage and restores
 * it on mount. Custom uploads are keyed per room slug.
 */
function BackgroundPickerPanel({
  open,
  onClose,
  roomSlug,
}: {
  open: boolean;
  onClose: () => void;
  roomSlug: string;
}) {
  const { localParticipant } = useLocalParticipant();
  const [bgMode, setBgMode] = useState<BackgroundMode>({ type: "none" });
  const [customDataUrl, setCustomDataUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  useFocusTrap(cardRef, open, onClose);

  // Restore saved background on mount (once local participant is available).
  useEffect(() => {
    if (!localParticipant || !roomSlug) return;
    const saved = loadBackgroundMode(roomSlug);
    setBgMode(saved);
    setCustomDataUrl(getCustomBackgroundDataUrl(roomSlug));
    if (saved.type !== "none") {
      applyBackground(localParticipant, saved).catch((e) =>
        console.warn("Failed to restore background:", e),
      );
    }
  }, [localParticipant, roomSlug]);

  // Reset scroll to top when modal opens — kept from prior fix.
  useEffect(() => {
    if (open && cardRef.current) {
      cardRef.current.scrollTop = 0;
    }
  }, [open]);

  async function handleSelect(mode: BackgroundMode) {
    setBgMode(mode);
    saveBackgroundMode(mode, roomSlug);
    if (mode.type === "custom") setCustomDataUrl(mode.dataUrl);
    if (localParticipant) {
      try {
        await applyBackground(localParticipant, mode);
      } catch (e) {
        console.error("Failed to apply background:", e);
      }
    }
  }

  function handleUploadClick() {
    fileInputRef.current?.click();
  }

  async function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      e.target.value = "";
      return;
    }
    try {
      const img = await createImageBitmap(file);
      const MAX = 1920;
      const scale = Math.min(1, MAX / Math.max(img.width, img.height));
      const w = Math.round(img.width * scale);
      const h = Math.round(img.height * scale);
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx?.drawImage(img, 0, 0, w, h);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      await handleSelect({ type: "custom", dataUrl });
    } catch (err) {
      console.error("Failed to read uploaded image:", err);
    } finally {
      e.target.value = "";
    }
  }

  function handleClearCustom() {
    clearCustomBackground(roomSlug);
    setCustomDataUrl(null);
    if (bgMode.type === "custom") {
      handleSelect({ type: "none" });
    }
  }

  if (!open) return null;

  const isActive = (m: BackgroundMode) => {
    if (m.type !== bgMode.type) return false;
    if (m.type === "preset" && bgMode.type === "preset") return m.key === bgMode.key;
    return true;
  };

  const tileBase =
    "relative aspect-square rounded-xl border border-white/15 text-xs transition flex items-end justify-center pb-2 overflow-hidden";
  const ring = (active: boolean) =>
    active ? " ring-2 ring-purple-300 ring-offset-2 ring-offset-[#0b1020]" : "";

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        ref={cardRef}
        onClick={(e) => e.stopPropagation()}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bg-picker-title"
        className="outline-none w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-3xl border border-white/10 bg-[#0b1020]/95 p-6 md:p-8 backdrop-blur-xl shadow-[0_0_80px_-20px_rgba(168,85,247,0.45)]"
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Sparkles size={18} className="text-purple-300" />
            <h3 id="bg-picker-title" className="text-lg font-semibold text-white">Background</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="rounded-full p-1.5 text-white/50 hover:text-white hover:bg-white/10 transition"
          >
            <X size={18} aria-hidden />
          </button>
        </div>

        <p className="mt-3 text-sm text-white/60">
          Replace or blur your background. Pick a preset or upload your own.
        </p>

        <div className="mt-5 grid grid-cols-3 gap-3">
          <button
            type="button"
            onClick={() => handleSelect({ type: "none" })}
            aria-pressed={isActive({ type: "none" })}
            className={tileBase + " bg-gradient-to-br from-slate-800/40 to-slate-900/60 text-white/70 hover:bg-white/10" + ring(isActive({ type: "none" }))}
          >
            None
          </button>

          <button
            type="button"
            onClick={() => handleSelect({ type: "blur" })}
            aria-pressed={isActive({ type: "blur" })}
            className={tileBase + " bg-gradient-to-br from-slate-700/40 to-slate-900/40 text-white/70 hover:from-slate-700/60 hover:to-slate-900/60" + ring(isActive({ type: "blur" }))}
            style={{ backdropFilter: "blur(4px)" }}
          >
            Blur
          </button>

          <button
            type="button"
            onClick={() => handleSelect({ type: "preset", key: "office" })}
            aria-pressed={isActive({ type: "preset", key: "office" })}
            className={tileBase + " bg-cover bg-center text-white hover:opacity-90" + ring(isActive({ type: "preset", key: "office" }))}
            style={{ backgroundImage: "url('/backgrounds/office.jpg')" }}
          >
            <span className="bg-black/40 px-1.5 py-0.5 rounded">Office</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelect({ type: "preset", key: "library" })}
            aria-pressed={isActive({ type: "preset", key: "library" })}
            className={tileBase + " bg-cover bg-center text-white hover:opacity-90" + ring(isActive({ type: "preset", key: "library" }))}
            style={{ backgroundImage: "url('/backgrounds/library.jpg')" }}
          >
            <span className="bg-black/40 px-1.5 py-0.5 rounded">Library</span>
          </button>

          <button
            type="button"
            onClick={() => handleSelect({ type: "preset", key: "gradient" })}
            aria-pressed={isActive({ type: "preset", key: "gradient" })}
            className={tileBase + " bg-cover bg-center text-white hover:opacity-90" + ring(isActive({ type: "preset", key: "gradient" }))}
            style={{ backgroundImage: "url('/backgrounds/gradient.jpg')" }}
          >
            <span className="bg-black/40 px-1.5 py-0.5 rounded">Gradient</span>
          </button>

          {customDataUrl ? (
            <div
              className={tileBase + " bg-cover bg-center text-white" + ring(isActive({ type: "custom", dataUrl: customDataUrl }))}
              style={{ backgroundImage: `url('${customDataUrl}')` }}
            >
              <button
                type="button"
                onClick={() => handleSelect({ type: "custom", dataUrl: customDataUrl })}
                aria-pressed={isActive({ type: "custom", dataUrl: customDataUrl })}
                className="absolute inset-0 flex items-end justify-center pb-2 hover:opacity-90 transition"
                aria-label="Use custom background"
              >
                <span className="bg-black/40 px-1.5 py-0.5 rounded">Custom</span>
              </button>
              <button
                type="button"
                onClick={handleClearCustom}
                aria-label="Remove custom background"
                className="absolute top-1 right-1 rounded-full bg-black/60 p-1 text-white/80 hover:text-white hover:bg-black/80 transition"
              >
                <X size={12} aria-hidden />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={handleUploadClick}
              className="aspect-square rounded-xl border border-dashed border-white/30 bg-white/5 text-xs text-white/70 hover:bg-white/10 hover:border-white/50 transition flex flex-col items-center justify-center gap-1"
            >
              <Upload size={20} aria-hidden />
              Upload
            </button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileChange}
        />

        <p className="mt-4 text-[11px] text-white/60">
          Tip: Background effects can slow down older devices. We&apos;ll auto-disable if performance drops.
        </p>
      </div>
    </div>
  );
}

function getInitials(name: string): string {
  const trimmed = (name || "").trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function stringToColor(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i++) {
    hash = input.charCodeAt(i) + ((hash << 5) - hash);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue} 60% 45%)`;
}

/**
 * Inside <LiveKitRoom>: subscribes to chat messages and, on disconnect,
 * triggers a download of the transcript as a .txt file.
 */
function ChatTranscriptDownloader({ roomName }: { roomName: string }) {
  const room = useRoomContext();
  const { chatMessages } = useChat();
  const messagesRef = useRef(chatMessages);

  useEffect(() => {
    messagesRef.current = chatMessages;
  }, [chatMessages]);

  useEffect(() => {
    if (!room) return;
    const handleDisconnect = () =>
      downloadTranscript(roomName, messagesRef.current);
    room.on(RoomEvent.Disconnected, handleDisconnect);
    return () => {
      room.off(RoomEvent.Disconnected, handleDisconnect);
    };
  }, [room, roomName]);

  return null;
}

function downloadTranscript(
  roomName: string,
  messages: ReadonlyArray<{
    from?: { identity?: string; name?: string };
    message: string;
    timestamp: number;
  }>
) {
  if (!messages || messages.length === 0) return;
  const lines = messages.map((m) => {
    const time = new Date(m.timestamp).toISOString();
    const who = m.from?.name || m.from?.identity || "unknown";
    return `[${time}] ${who}: ${m.message}`;
  });
  const blob = new Blob([lines.join("\n")], {
    type: "text/plain;charset=utf-8",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${BRAND.id}-${roomName}-${new Date()
    .toISOString()
    .slice(0, 19)
    .replace(/[:T]/g, "-")}.txt`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 100);
}



