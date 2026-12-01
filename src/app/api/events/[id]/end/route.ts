// src/app/api/events/[id]/end/route.ts
// FRS §6: Owner+Host may end the meeting for everyone. Marks the event ended,
// force-disconnects any active LiveKit participants, then kicks off a best-
// effort background AI summary so the host gets a recap automatically.
//
// Path param may be either the event id or the event slug — mirrors the same
// fallthrough used by /api/events/[id]/roles so in-room controls that only
// hold the slug can hit this route without a lookup.

import { NextResponse, type NextRequest } from "next/server";
import { RoomServiceClient } from "livekit-server-sdk";
import { eventStore } from "@/lib/eventStore";
import { authorize } from "@/lib/authz";
import { verifyMeetingPassword } from "@/lib/eventPassword";
import { canEnd, endNeedsPin, stillAhead } from "@/lib/meetingLifecycle";
import { activity } from "@/lib/activity";
import { queueSession } from "@/lib/attendanceGroups";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const ev = (await eventStore.byId(id)) ?? (await eventStore.bySlug(id));
  if (!ev) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const gate = await authorize(ev, "meeting:end");
  if (!gate.ok) return gate.response;

  // FRS §6: when the meeting has an End Meeting PIN configured, require the
  // caller to submit the matching plaintext. Body is optional — a body-less
  // POST from a room without a PIN keeps the historical behaviour. Platform
  // admins pass without it (endNeedsPin), and each time is logged so it can
  // be traced — only when no correct PIN came with it, so the log is a list
  // of real bypasses.
  if (ev.endPin) {
    let submittedPin = "";
    try {
      const bodyText = await req.text();
      if (bodyText) {
        const parsed = JSON.parse(bodyText) as { pin?: unknown };
        if (typeof parsed?.pin === "string") submittedPin = parsed.pin.trim();
      }
    } catch {
      // Empty body / malformed JSON both fall through to the missing-pin path.
    }
    const pinOk = Boolean(submittedPin) && verifyMeetingPassword(submittedPin, ev.endPin);
    if (!pinOk && endNeedsPin(ev, gate.actor)) {
      return NextResponse.json(
        { error: "invalid_pin", message: "End Meeting PIN required." },
        { status: 403 }
      );
    }
    if (!pinOk) {
      console.info("[end] platform admin ended a PIN-protected meeting without its PIN", {
        eventId: ev.id,
        slug: ev.slug,
        userId: gate.actor.userId,
      });
    }
  }
  // An always-open room is emptied, not ended: everyone is disconnected
  // below, and the room stays open for its owner to come back to as host.
  // One ended before its set time is only an early run: it goes back to
  // 'scheduled' for its time (stillAhead).
  const next = canEnd(ev)
    ? await eventStore.update(ev.id, (prev) =>
        stillAhead(prev, Date.now())
          ? { ...prev, state: "scheduled" as const, updatedAt: new Date().toISOString() }
          : {
              ...prev,
              state: "ended",
              // Ended on purpose: rejoiners come back as attendees (FRS §7.4).
              endedBy: "host" as const,
              endedAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }
      )
    : ev;

  if (canEnd(ev)) {
    const startedMs = Date.parse(ev.startedAt || "");
    // Its attendance by church or group goes out a few minutes from now
    // (src/lib/attendanceGroups.ts). Never holds up ending the meeting.
    await queueSession(ev, Date.now()).catch((err) => console.warn("[end] could not queue attendance by group", err));
    await activity.record("meeting.ended", {
      userId: gate.actor.userId,
      props: { eventId: ev.id, by: "host", minutes: Number.isFinite(startedMs) ? Math.max(0, Math.round((Date.now() - startedMs) / 60_000)) : null },
    });
  }

  // Force-disconnect any active LiveKit participants. Abrupt (no graceful
  // "meeting ended" message) — adding a graceful toast/redirect requires a
  // parallel sendData + client handler in the room page. Out of scope here.
  try {
    const wsUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL || process.env.LIVEKIT_URL;
    const apiKey = process.env.LIVEKIT_API_KEY;
    const apiSecret = process.env.LIVEKIT_API_SECRET;
    if (wsUrl && apiKey && apiSecret) {
      const httpUrl = wsUrl.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
      const svc = new RoomServiceClient(httpUrl, apiKey, apiSecret);
      await svc.deleteRoom(ev.livekitRoom);
    }
  } catch (e) {
    console.warn("[events/end] deleteRoom failed:", e);
  }

  // Fire-and-forget: ask the summary endpoint to generate a recap.
  // We intentionally do not await this so the response stays fast.
  try {
    const proto = req.headers.get("x-forwarded-proto") || "https";
    const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
    if (host) {
      const url = `${proto}://${host}/api/events/${ev.id}/summary`;
      const cookie = req.headers.get("cookie") || "";
      // No await on purpose.
      fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ trigger: "event-end" }),
      }).catch(() => {});
      // Also kick off chapter derivation (best-effort)
      const chaptersUrl = `${proto}://${host}/api/events/${ev.id}/chapters`;
      fetch(chaptersUrl, {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
      }).catch(() => {});
    }
  } catch {
    // Ignore: summary is best-effort.
  }

  return NextResponse.json({ ok: true, event: next });
}


