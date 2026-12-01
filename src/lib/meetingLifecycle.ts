// src/lib/meetingLifecycle.ts
//
// Ending meetings that already ended.
//
// A NeoEvent becomes 'live' when someone starts it and should become
// 'ended' when LiveKit tells us the room finished. That webhook is the
// primary mechanism and it works — when it arrives. When it does not, the
// event stays 'live' forever: nothing else ever revisits the decision.
// Meetings on the production account were still marked live 128 days
// after they finished, which is how the mobile dashboard ended up
// offering four-month-old rooms as today's meetings.
//
// A webhook can be missed for reasons we cannot control: a subscription
// that was never saved on the LiveKit side, a deploy that was down for
// the one delivery attempt, a signature mismatch (which the handler
// answers 200 to, on purpose, so LiveKit stops retrying). Every one of
// those leaves a permanently wrong row. So the webhook is backed by
// reconciliation: ask LiveKit which rooms actually exist, and end the
// in-progress meetings whose rooms do not.
//
// The reconciler is deliberately conservative. It ends a meeting only
// when LiveKit answered successfully AND the room is absent from that
// answer AND the meeting has been in progress longer than a grace
// period. A failed lookup ends nothing.

import type { NeoEvent, EventState } from "@/types/event";

/**
 * States that mean "this meeting is open right now".
 *
 * 'waiting' belongs here and was the second half of the bug: the
 * room_finished handler only transitioned from 'live', so a meeting whose
 * attendees were still in the waiting room when the room closed could
 * never be ended by the webhook at all.
 */
export const IN_PROGRESS_STATES: readonly EventState[] = ["live", "waiting"];

export function isInProgress(state: EventState): boolean {
  return IN_PROGRESS_STATES.includes(state);
}

/**
 * Whether this meeting can be over at all.
 *
 * A personal room is created `isPermanent` and shown as "Always open".
 * Nothing here treated it differently: the room_finished webhook marked
 * it 'ended' every time the last person left, the sweep did the same once
 * it had sat empty for an hour, and ending it for everyone did too. After
 * that the token route gave everyone who rejoined — the owner included —
 * the 'attendee' role, so an owner lost host controls in their own room.
 *
 * An empty permanent room is simply not in use. Everyone can still be
 * disconnected from it; it just never becomes an ended meeting.
 */
export function canEnd(ev: Pick<NeoEvent, "isPermanent">): boolean {
  return !ev.isPermanent;
}

/**
 * How far ahead of its time a meeting may start and count as under way.
 * Joining earlier than this is someone checking the room, not the meeting.
 */
export const EARLY_START_MS = 15 * 60 * 1000;

/**
 * Whether LiveKit opening this meeting's room means it is now live.
 *
 * Nothing else did it unless someone pressed Start on the web dashboard: a
 * meeting made from the phone's Start, or joined by its link, stayed
 * 'scheduled' while it ran. room_finished then refused to end it — 17 of
 * the last 43 refusals it recorded were exactly that — so those meetings
 * were never over.
 *
 * Only a meeting that is due. A host checking tomorrow's room today must
 * not make it live, or their leaving would end it and they would come back
 * tomorrow as an attendee (see rejoinDropsToAttendee).
 */
export function goesLiveWhenRoomStarts(
  ev: Pick<NeoEvent, "state" | "scheduledAt" | "endedBy">,
  now: number
): boolean {
  // Closed only because it emptied: people are back, so it is on again.
  // One ended on purpose stays ended.
  if (endedByEmptyRoom(ev)) return true;
  if (ev.state !== "scheduled") return false;
  const at = ev.scheduledAt ? Date.parse(ev.scheduledAt) : NaN;
  return Number.isNaN(at) || at - now <= EARLY_START_MS;
}

/**
 * Whether a meeting's set time is still ahead, so ending it now does not end
 * the meeting.
 *
 * FALA2026 was set for 2 Dec 2026 at 09:00 UTC and held a day early; a host
 * ended that early run, and the meeting was 'ended' for good. Its link would
 * have shown "This event has ended" to everyone arriving at the set time,
 * and a host coming back would have rejoined as an attendee. Ending a run
 * before the set time (the End button, the room closing, the sweep) now
 * leaves it 'scheduled' for its time, its roles and link intact.
 */
export function stillAhead(ev: Pick<NeoEvent, "scheduledAt">, now: number): boolean {
  const at = ev.scheduledAt ? Date.parse(ev.scheduledAt) : NaN;
  return Number.isFinite(at) && at > now;
}

/** How long after a meeting emptied its link still opens the room. */
export const REJOIN_WINDOW_MS = 3 * 60 * 60 * 1000;

/**
 * Whether the meeting's link (/<slug> or /e/<slug>) opens the room itself
 * rather than the meeting's page.
 *
 * A scheduled meeting used to open its page: the start time and nothing to
 * press, with only hosts offered Start now. FALA2026 (1 Dec 2026) was under
 * way a day before its set time, so it was still 'scheduled', and everyone
 * clicking its link landed on that page instead of the meeting. The room
 * already holds people until the host arrives (wait for host), so the link
 * goes there whatever the time.
 *
 * So does a meeting that closed only because everyone left (endedBy
 * 'room_empty') in the last REJOIN_WINDOW_MS: joining reopens it with
 * everyone's roles (see goesLiveWhenRoomStarts, rejoinDropsToAttendee), and
 * a link that showed "This event has ended" turned back people who had
 * dropped for a moment. Longer after, it is a meeting that is over.
 *
 * The page stays for a meeting someone ended (its thanks, Restart and
 * recordings) and for a paid one not yet live (where tickets are bought).
 */
export function linkOpensRoom(
  ev: { state?: string; isPermanent?: boolean; endedBy?: string; endedAt?: string; tickets?: Array<{ active?: boolean }> },
  now = Date.now()
): boolean {
  if (ev.isPermanent) return true;
  if (ev.state === "live" || ev.state === "waiting") return true;
  if (ev.state === "ended" && ev.endedBy === "room_empty") {
    const at = Date.parse(ev.endedAt || "");
    return Number.isFinite(at) && now - at < REJOIN_WINDOW_MS;
  }
  if (ev.state !== "scheduled") return false;
  return !(ev.tickets || []).some((t) => t.active);
}

/**
 * Whether the room emptying ends this meeting.
 *
 * A meeting in progress, as before. And one still marked 'scheduled' whose
 * time has come: a host who joined more than EARLY_START_MS early and
 * stayed through it never saw the room start again, so it never went live.
 * One whose time is still ahead was only a look at the room.
 */
export function endsWhenRoomFinishes(
  ev: Pick<NeoEvent, "state" | "scheduledAt" | "isPermanent">,
  now: number
): boolean {
  if (!canEnd(ev)) return false;
  if (isInProgress(ev.state)) return true;
  if (ev.state !== "scheduled") return false;
  const at = ev.scheduledAt ? Date.parse(ev.scheduledAt) : NaN;
  return Number.isNaN(at) || at <= now;
}

/**
 * Whether rejoining this meeting drops every role to 'attendee'.
 *
 * FRS §7.4: roles are restored only until the meeting is formally ended.
 * A permanent room is never formally ended — including ones already
 * marked 'ended' by the webhook before this rule existed, which is why
 * this checks the flag and not just the state.
 */
/**
 * Whether joining this meeting should set it back to 'live'.
 *
 * Only for an always-open room stored as 'ended' — the state the
 * room_finished webhook left personal rooms in, every time they emptied,
 * before canEnd existed. Rejoining one already restores host (see
 * rejoinDropsToAttendee), but anything else reading the state still saw an
 * ended meeting. 'archived' is a deletion and stays deleted.
 */
export function reopensOnJoin(
  ev: Pick<NeoEvent, "state" | "isPermanent">
): boolean {
  return !canEnd(ev) && ev.state === "ended";
}

export function rejoinDropsToAttendee(
  ev: Pick<NeoEvent, "state" | "isPermanent" | "endedBy">
): boolean {
  // "Formally ended" is someone ending it. A room that closed because
  // everyone had left — which since meetings go live on joining is most
  // of them — is not: the owner coming back to their own meeting was
  // tagged attendee, and Mute everyone muted them in it.
  return ev.state === "ended" && canEnd(ev) && ev.endedBy !== "room_empty";
}

/**
 * Whether ending this meeting needs its End Meeting PIN from this caller.
 *
 * The PIN is a second lock among the people who may end a meeting at all
 * (owner and host): one host cannot close it over another's head, and a
 * stray tap cannot close it for everyone. Platform admins are not on that
 * ladder — they end meetings from outside, often abandoned or misbehaving
 * ones, and having to find the owner's PIN defeated the point: the admin
 * page's End simply failed on any meeting with one. They pass, and the
 * end route logs that they did.
 */
export function endNeedsPin(
  ev: Pick<NeoEvent, "endPin">,
  caller: { isPlatformAdmin: boolean }
): boolean {
  return Boolean(ev.endPin) && !caller.isPlatformAdmin;
}

/** Whether this meeting closed only because its room emptied. */
export function endedByEmptyRoom(ev: Pick<NeoEvent, "state" | "endedBy">): boolean {
  return ev.state === "ended" && ev.endedBy === "room_empty";
}

/**
 * How long a meeting may be in progress with no LiveKit room before we
 * conclude it is over.
 *
 * Not zero: a meeting is marked live by /api/events/[id]/start, and the
 * LiveKit room is not created until the first participant connects. A
 * sweep in that window would end a meeting seconds after someone opened
 * it. An hour is far longer than that gap and far shorter than the four
 * months these were sitting at.
 */
export const DEFAULT_GRACE_MS = 60 * 60 * 1000;

export interface SweepDecision {
  /** In-progress, room gone, past the grace period: end these. */
  end: NeoEvent[];
  /** In-progress and LiveKit still has the room: leave alone. */
  stillActive: NeoEvent[];
  /** In-progress, room gone, but too recent to be sure. */
  tooRecent: NeoEvent[];
}

/**
 * When a meeting was last known to be going.
 *
 * startedAt is the honest answer where we have it. updatedAt is the
 * fallback, and it is a fallback rather than the primary because any
 * unrelated edit to the event would otherwise keep resetting the clock.
 */
export function inProgressSince(ev: NeoEvent): number | null {
  for (const raw of [ev.startedAt, ev.updatedAt]) {
    const t = Date.parse(raw || "");
    if (Number.isFinite(t)) return t;
  }
  return null;
}

/**
 * Decide, from a list of events and the set of rooms LiveKit says exist,
 * which meetings are over.
 *
 * Pure on purpose: the judgement is the part worth testing, and it can be
 * tested without LiveKit, without KV and without a network.
 *
 * `activeRooms` must be the result of a *successful* listRooms call.
 * Passing an empty set because the call failed would end every meeting on
 * the account, so callers must not do that — see sweepStaleMeetings.
 */
export function decideSweep(params: {
  events: NeoEvent[];
  activeRooms: Set<string>;
  now: number;
  graceMs?: number;
}): SweepDecision {
  const { events, activeRooms, now } = params;
  const graceMs = params.graceMs ?? DEFAULT_GRACE_MS;

  const decision: SweepDecision = { end: [], stillActive: [], tooRecent: [] };

  for (const ev of events) {
    if (!isInProgress(ev.state)) continue;
    // An always-open room is empty most of the time; that is not over.
    if (!canEnd(ev)) continue;

    const room = (ev.livekitRoom || ev.slug || "").toLowerCase();
    if (room && activeRooms.has(room)) {
      decision.stillActive.push(ev);
      continue;
    }

    const since = inProgressSince(ev);
    // No usable timestamp means no way to tell how long it has been open,
    // and guessing would risk ending a meeting that started a minute ago.
    if (since === null || now - since < graceMs) {
      decision.tooRecent.push(ev);
      continue;
    }

    decision.end.push(ev);
  }

  return decision;
}

/**
 * The best honest end time we have.
 *
 * We do not know when the room actually closed — that is precisely the
 * information the missing webhook would have carried. updatedAt is the
 * last moment we know something was true about this meeting, so it is
 * used rather than "now", which would claim a meeting that finished in
 * May ended today.
 */
export function inferredEndedAt(ev: NeoEvent): string {
  return ev.endedAt || ev.updatedAt || new Date().toISOString();
}

export interface SweepSummary {
  ok: boolean;
  scanned: number;
  ended: number;
  stillActive: number;
  tooRecent: number;
  failed: number;
  endedSlugs: string[];
  /** Set when LiveKit could not be reached; nothing is changed. */
  error?: string;
}

/**
 * Run the reconciliation.
 *
 * Fails closed: if LiveKit cannot be asked which rooms exist, no meeting
 * is touched and the summary says why. The alternative — treating an
 * error as "no rooms are active" — would end every meeting on the
 * account, which is a far worse failure than leaving them stale.
 */
export async function sweepStaleMeetings(deps: {
  listAll: () => Promise<NeoEvent[]>;
  listActiveRooms: () => Promise<string[]>;
  endMeeting: (ev: NeoEvent) => Promise<void>;
  now?: number;
  graceMs?: number;
}): Promise<SweepSummary> {
  const now = deps.now ?? Date.now();

  const events = await deps.listAll();
  const candidates = events.filter((ev) => isInProgress(ev.state));

  const base: SweepSummary = {
    ok: true,
    scanned: candidates.length,
    ended: 0,
    stillActive: 0,
    tooRecent: 0,
    failed: 0,
    endedSlugs: [],
  };

  if (candidates.length === 0) return base;

  let activeRooms: Set<string>;
  try {
    const names = await deps.listActiveRooms();
    activeRooms = new Set(
      names.map((n) => (n || "").toLowerCase()).filter((n) => n.length > 0)
    );
  } catch (e) {
    return {
      ...base,
      ok: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }

  const decision = decideSweep({
    events: candidates,
    activeRooms,
    now,
    graceMs: deps.graceMs,
  });

  base.stillActive = decision.stillActive.length;
  base.tooRecent = decision.tooRecent.length;

  for (const ev of decision.end) {
    try {
      await deps.endMeeting(ev);
      base.ended += 1;
      base.endedSlugs.push(ev.slug);
    } catch {
      // One event failing to write must not stop the rest being fixed.
      base.failed += 1;
    }
  }

  return base;
}
