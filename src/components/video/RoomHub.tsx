"use client";

import { useCallback, useEffect, useState } from "react";
import BroadcasterCard from "./BroadcasterCard";
import HealthStrip from "./HealthStrip";
import JoinLockToggle from "./JoinLockToggle";
import RecordingPanel from "./RecordingPanel";
import RosterPanel from "./RosterPanel";
import TimerControl from "./TimerControl";
import ViewerFeedPanel from "./ViewerFeedPanel";
import { broadcastEndpointsForRoom } from "@/lib/broadcastUrls";
import { roomLink } from "@/lib/simulcast";

interface ScreenBlock {
  screen: number;
  from: number;
  to: number;
  total: number;
  live: number;
  claimedNoCamera: number;
  neverClaimed: number;
}

interface Summary {
  ok: true;
  room: string;
  mainTrack: string;
  totalSlots: number;
  codePrefix: string;
  counts: {
    live: number;
    claimedNoCamera: number;
    neverClaimed: number;
  };
  screens: number;
  perScreen: number;
  screenBlocks: ScreenBlock[];
  featured: { streamId: string; label: string; at: number } | null;
}

/**
 * Hub for the control room. Deliberately renders no video — its job is to
 * point the producer at the right board on the right screen and show the
 * numbers that decide whether doors can open. Polls the summary endpoint
 * every few seconds; the boards themselves each own their own connection.
 */
/**
 * "admin" — the secret URL, `/video/room`. Shows everything: link handouts
 * to distribute, roster upload/download, boards, screens.
 *
 * "moderator" — the URL admins hand out at `/video/room/moderate`. Shows
 * only what an operator running the boards needs: on-air state, counts,
 * boards, per-screen cards. No copyable URLs, no roster.
 */
export type RoomHubRole = "admin" | "moderator";

interface QueueMeta {
  slug: string;
  name: string;
  order: string[];
}

export default function RoomHub({
  room,
  role = "admin",
  studioKey,
}: {
  room: string;
  role?: RoomHubRole;
  /** The room's Studio key, given only by the admin page (server-side). */
  studioKey?: string;
}) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [queues, setQueues] = useState<QueueMeta[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [joinUrl, setJoinUrl] = useState("");
  const [streamingUrl, setStreamingUrl] = useState("");
  const [studioUrl, setStudioUrl] = useState("");
  const [moderatorUrl, setModeratorUrl] = useState("");

  useEffect(() => {
    // Handout URLs for the DEFAULT room drop the `?room=` param
    // (every destination page defaults to it anyway). Named rooms
    // still carry `?room=<slug>` so a second event's links reach
    // the right room. This is what `roomLink` collapses per the
    // sitewide URL policy (#220 / #221) — an earlier version of this
    // effect kept the query for "consistency across every room's
    // handouts", but the operator prefers short URLs on the default
    // room over that consistency.
    const origin = window.location.origin;
    const q = roomLink(room);
    setJoinUrl(`${origin}/video/join${q}`);
    setStreamingUrl(`${origin}/video/dashboard${q}`);
    // The Studio needs its key (studioKey.ts) to open.
    setStudioUrl(`${origin}/video/studio${roomLink(room, { key: studioKey })}`);
    // Moderator URL is the sanitised handout — /video/room/moderate, not
    // this /video/room admin URL. Admins hand it out; nobody sees the
    // admin URL unless they know it.
    setModeratorUrl(`${origin}/video/room/moderate${q}`);
  }, [room, studioKey]);

  const load = useCallback(async () => {
    try {
      const r = await fetch(`/api/video/room/summary?room=${encodeURIComponent(room)}`, {
        cache: "no-store",
      });
      const j = await r.json();
      if (!j.ok) {
        setErr(j.error === "forbidden" ? "You do not have control-room access." : "Could not load.");
        return;
      }
      setErr(null);
      setSummary(j as Summary);
    } catch {
      /* transient */
    }
    // Fetch queues in parallel so the hub shows them without waiting
    // for a moderator to click through to the queue list. A queues
    // fetch failing shouldn't kill the summary render, so it's a
    // second try/catch.
    try {
      const qr = await fetch(`/api/video/queues?room=${encodeURIComponent(room)}`, {
        cache: "no-store",
      });
      const qj = await qr.json();
      if (qj.ok) setQueues(qj.queues as QueueMeta[]);
    } catch {
      /* transient */
    }
  }, [room]);

  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [load]);

  if (err) return <p className="text-sm text-red-400">{err}</p>;
  if (!summary) {
    return (
      <p className="font-mono text-xs uppercase tracking-[0.14em] text-white/45">
        Loading…
      </p>
    );
  }

  const s = summary;

  return (
    <div className="flex flex-col gap-6">
      {/* Ops health strip. Visible to both admin and moderator so
          whoever's watching the boards spots a translation-worker
          outage or an AMS drop before the audience does. */}
      <HealthStrip room={s.room} />

      {/* Lock the join page before the programme, open it when ready. */}
      <JoinLockToggle room={s.room} />

      <div className="grid gap-4 rounded-xl border border-white/12 bg-[#141C22] p-4 lg:grid-cols-[minmax(0,1fr)_auto]">
        <div className="flex flex-col gap-1">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-amber-300/90">
            On air
          </span>
          <span className="text-xl font-bold text-white">
            {s.featured ? s.featured.label : "Programme feed"}
          </span>
        </div>
        <div className="grid grid-cols-3 gap-4 lg:min-w-[360px]">
          <Stat value={s.counts.live} total={s.totalSlots} label="live" tone="emerald" />
          <Stat value={s.counts.claimedNoCamera} label="joined, no camera" tone="amber" />
          <Stat value={s.counts.neverClaimed} label="never claimed" tone="muted" />
        </div>
      </div>

      {role === "admin" && (
      <div className="grid gap-3 rounded-xl border border-white/12 bg-[#141C22] p-4 md:grid-cols-2 xl:grid-cols-4">
        <div className="flex flex-col gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
            Join link — participants
          </span>
          <Copyable value={joinUrl || "/video/join"} label="join link" />
          <p className="text-xs text-white/60">
            Send this to participants. They enter their code to claim their tile.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
            Streaming link — audience
          </span>
          <Copyable value={streamingUrl || "/video/dashboard"} label="streaming link" />
          <p className="text-xs text-white/60">
            Send this to everyone watching the show. Programme feed with language
            selector; no login required.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
            Studio link — broadcaster
          </span>
          <Copyable value={studioUrl || "/video/studio"} label="studio link" />
          <p className="text-xs text-white/60">
            Send this to whoever pushes the programme feed. Picks camera or
            screen, quality preset, or an interpreter booth for audio. Its key
            lets anyone holding it go live, so send it only to the broadcaster
            and interpreters, never to participants.
          </p>
        </div>
        <div className="flex flex-col gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
            Moderator link — this hub
          </span>
          <Copyable value={moderatorUrl || "/video/room"} label="moderator link" />
          <p className="text-xs text-white/60">
            Send this to moderators running the boards. Staff login required —
            it opens the hub and boards for this room.
          </p>
        </div>
        {(() => {
          // Rendered inline so the endpoints object is derived once
          // per room and passed to BroadcasterCard as a plain prop.
          // Returns null when AMS_HTTP is malformed — the card
          // silently disappears rather than showing broken URLs.
          const endpoints = broadcastEndpointsForRoom(s.room);
          return endpoints ? <BroadcasterCard endpoints={endpoints} /> : null;
        })()}

        <div className="flex flex-col gap-2">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
            Personal codes
          </span>
          <div className="flex items-baseline gap-2 rounded-md border border-white/12 bg-[#0B1319] px-3 py-2">
            <span className="font-mono text-lg font-semibold tracking-wider text-emerald-300">
              {s.totalSlots}
            </span>
            <span className="text-xs text-white/60">slots minted</span>
          </div>
          <p className="text-xs text-white/60">
            Each participant gets a random 6-digit passcode (e.g.{" "}
            <span className="font-mono text-white/80">528401</span>). Numeric
            only — easy to type on a mobile keypad — and random so knowing
            one code tells you nothing about anyone else&apos;s.
          </p>
        </div>
      </div>
      )}

      {role === "admin" && <ViewerFeedPanel room={s.room} />}

      {role === "admin" && <RosterPanel room={s.room} />}

      {role === "admin" && <TimerControl room={s.room} />}

      {role === "admin" && <RecordingPanel room={s.room} />}

      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
          Boards
        </h2>
        <div className="grid gap-3 md:grid-cols-2">
          <BoardCard
            href={`/video/room/cameras${roomLink(s.room, { display: role === "moderator" ? 1 : undefined })}`}
            title="Camera board"
            subtitle={
              role === "moderator"
                ? "Grid of live cameras — projection-friendly display view."
                : "Grid of live cameras — drag, hide, feature to air."
            }
            costHint="One viewer slot per live camera in the room."
          />
          <BoardCard
            href={`/video/room/names${roomLink(s.room, {
              display: role === "moderator" ? 1 : undefined,
              codes: role === "moderator" ? 1 : undefined,
            })}`}
            title="Name board"
            subtitle={
              role === "moderator"
                ? "Who is here and who is not, with their join codes, without the video."
                : "Who is here and who is not, without the video."
            }
            costHint="Zero viewer slots used. Poll only."
            cheap
          />
        </div>
      </section>

      <section className="flex flex-col gap-3">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
            Queues
          </h2>
          <a
            href={`/video/room/queue${roomLink(s.room)}`}
            className="font-mono text-[10.5px] uppercase tracking-[0.12em] text-emerald-300 hover:text-emerald-200"
          >
            Manage →
          </a>
        </div>
        {queues.length === 0 ? (
          <a
            href={`/video/room/queue${roomLink(s.room)}`}
            className="rounded-lg border border-white/12 bg-[#101820] p-4 text-sm text-white/60 transition hover:border-white/25 hover:bg-white/[0.04]"
          >
            No queues yet. Create one to stage the participants who are online out
            of the crowd so you can feature them one click at a time.
          </a>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {queues.map((q) => {
              // Moderator role opens each queue in display mode so the
              // projected view shows a clean tile grid, no producer
              // chrome. Admin role keeps the editable board.
              const displayN = role === "moderator" ? 1 : undefined;
              return (
                <a
                  key={q.slug}
                  href={`/video/room/${encodeURIComponent(q.slug)}${roomLink(s.room, { display: displayN })}`}
                  className="flex flex-col gap-1.5 rounded-lg border border-white/12 bg-[#101820] p-4 transition hover:border-white/25 hover:bg-white/[0.04]"
                >
                  <h3 className="text-base font-semibold text-white">{q.name}</h3>
                  <p className="text-xs text-white/60">
                    {q.order.length} staged
                  </p>
                  <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/35">
                    /video/room/{q.slug}
                  </p>
                </a>
              );
            })}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
          Screens
        </h2>
        <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {s.screenBlocks.map((b) => (
            <ScreenCard key={b.screen} room={s.room} block={b} role={role} />
          ))}
        </div>
      </section>
    </div>
  );
}

function Stat({
  value,
  total,
  label,
  tone,
}: {
  value: number;
  total?: number;
  label: string;
  tone: "emerald" | "amber" | "muted";
}) {
  const colour =
    tone === "emerald"
      ? "text-emerald-300"
      : tone === "amber"
        ? "text-amber-300"
        : "text-white/70";
  return (
    <div className="flex flex-col gap-0.5">
      <span className={"text-2xl font-bold " + colour}>
        {value}
        {typeof total === "number" && (
          <span className="text-sm text-white/45"> / {total}</span>
        )}
      </span>
      <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/45">
        {label}
      </span>
    </div>
  );
}

function BoardCard({
  href,
  title,
  subtitle,
  costHint,
  disabled,
  cheap,
}: {
  href: string;
  title: string;
  subtitle: string;
  costHint: string;
  disabled?: boolean;
  cheap?: boolean;
}) {
  const inner = (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-lg font-semibold text-white">{title}</h3>
        {cheap && (
          <span className="rounded-sm border border-emerald-500/40 bg-emerald-500/10 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-emerald-300">
            free
          </span>
        )}
        {disabled && (
          <span className="rounded-sm border border-white/12 px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.14em] text-white/45">
            soon
          </span>
        )}
      </div>
      <p className="text-sm text-white/60">{subtitle}</p>
      {costHint && (
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-white/35">
          {costHint}
        </p>
      )}
    </>
  );

  const classes =
    "flex flex-col gap-1.5 rounded-lg border border-white/12 bg-[#101820] p-4 transition";

  if (disabled) return <div className={classes + " opacity-50"}>{inner}</div>;
  return (
    <a href={href} className={classes + " hover:border-white/25 hover:bg-white/[0.04]"}>
      {inner}
    </a>
  );
}

function ScreenCard({
  room,
  block,
  role,
}: {
  room: string;
  block: ScreenBlock;
  role: RoomHubRole;
}) {
  // Moderators open the Camera board in display mode — the boards
  // are typically projected on a physical screen for the room to
  // see, so the producer chrome (drag/hide/on-air strip) would just
  // be visual noise on the projected view. Admins get the editable
  // board by default and can opt into display mode from a link on
  // that page.
  const cameraHref = `/video/room/cameras${roomLink(room, {
    screen: block.screen,
    display: role === "moderator" ? 1 : undefined,
  })}`;
  // The moderator's name board carries the join codes: moderators read a
  // participant their code from it. (The projector view without codes is
  // still "Present on screen" on the admin board.)
  const nameHref = `/video/room/names${roomLink(room, {
    screen: block.screen,
    display: role === "moderator" ? 1 : undefined,
    codes: role === "moderator" ? 1 : undefined,
  })}`;
  return (
    <div className="flex flex-col gap-3 rounded-lg border border-white/12 bg-[#101820] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <div className="flex flex-col">
          <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-white/45">
            Screen {block.screen}
          </span>
          <span className="text-sm font-semibold text-white">
            Participants {block.from} to {block.to}
          </span>
        </div>
        <div className="flex flex-col items-end leading-tight">
          <span className="text-lg font-bold text-emerald-300">
            {block.live}
            <span className="text-sm text-white/45">/{block.total}</span>
          </span>
          <span className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-white/45">
            live
          </span>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 rounded-md border border-white/10 bg-black/30 p-2 text-[11px]">
        <span className="text-amber-300/90">
          <b>{block.claimedNoCamera}</b>{" "}
          <span className="text-white/45">joined, no camera</span>
        </span>
        <span className="text-white/60">
          <b>{block.neverClaimed}</b>{" "}
          <span className="text-white/45">never claimed</span>
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        <a
          href={cameraHref}
          className="rounded-md border border-white/12 px-3 py-1.5 text-xs text-white hover:bg-white/10"
          title={
            role === "moderator"
              ? `Camera board (display mode) — Screen ${block.screen}, slots ${block.from}-${block.to}, projection-friendly`
              : `Camera board — only Screen ${block.screen} (slots ${block.from}-${block.to})`
          }
        >
          Camera board
        </a>
        <a
          href={nameHref}
          className="rounded-md border border-white/12 px-3 py-1.5 text-xs text-white hover:bg-white/10"
          title={
            role === "moderator"
              ? `Name board (display mode) — Screen ${block.screen}, slots ${block.from}-${block.to}, projection-friendly`
              : `Name board — Screen ${block.screen} (slots ${block.from}-${block.to})`
          }
        >
          Name board
        </a>
      </div>
    </div>
  );
}

function Copyable({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    if (!value) return;
    navigator.clipboard.writeText(value).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <button
      type="button"
      onClick={copy}
      className="inline-flex items-center gap-2 rounded-md border border-white/12 bg-[#0B1319] px-3 py-1.5 font-mono text-xs text-white hover:bg-white/10"
      aria-label={`Copy ${label}`}
    >
      <span className="truncate">{value || "—"}</span>
      <span className="font-sans text-[10px] uppercase tracking-[0.14em] text-white/60">
        {copied ? "copied" : "copy"}
      </span>
    </button>
  );
}
