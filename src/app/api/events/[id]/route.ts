// src/app/api/events/[id]/route.ts
// Owner-only PATCH for editable event metadata.
// Whitelisted fields only: name, description, scheduledAt, visibility, password, waitingRoomEnabled,
// waitForHost, feedbackContact and attendanceGroups (paid plans).

import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { eventStore } from "@/lib/eventStore";
import { assertOwnerOrAdmin } from "@/lib/roles";
import { hashMeetingPassword } from "@/lib/eventPassword";
import { cleanContact, contactAllowed, contactReach } from "@/lib/meetingFeedback";
import { getPlanForUserId } from "@/lib/plan";
import type { EventVisibility, NeoEvent } from "@/types/event";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const VISIBILITIES: ReadonlyArray<EventVisibility> = ["public", "unlisted", "private"];

/**
 * GET: the meeting as its owner manages it — for the app's Manage page,
 * which has no server component to read the event with. Owner or admin,
 * like PATCH. Takes the id or the slug. Never the PIN or password
 * themselves: only whether one is set.
 */
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const ev = (await eventStore.byId(id)) ?? (await eventStore.bySlug(id));
  if (!ev) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const check = await assertOwnerOrAdmin(ev, userId);
  if (!check.ok) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return NextResponse.json({
    ok: true,
    event: {
      id: ev.id,
      slug: ev.slug,
      name: ev.name,
      description: ev.description ?? null,
      state: ev.state,
      visibility: ev.visibility,
      scheduledAt: ev.scheduledAt ?? null,
      startedAt: ev.startedAt ?? null,
      endedAt: ev.endedAt ?? null,
      updatedAt: ev.updatedAt,
      waitingRoomEnabled: Boolean(ev.waitingRoomEnabled),
      waitForHost: ev.waitForHost !== false,
      replayEnabled: ev.replayEnabled !== false,
      isLocked: Boolean(ev.isLocked),
      isPermanent: Boolean(ev.isPermanent),
      browserOnPhones: Boolean(ev.browserOnPhones),
      endPinSet: Boolean(ev.endPin),
      hasPassword: Boolean(ev.password),
      feedbackContact: ev.feedbackContact ?? null,
      attendanceGroups: ev.attendanceGroups ?? null,
    },
  });
}

export async function PATCH(
  req: Request,
  ctx: { params: Promise<{ id: string }> }
) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const ev = await eventStore.byId(id);
  if (!ev) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const check = await assertOwnerOrAdmin(ev, userId);
  if (!check.ok) return NextResponse.json({ error: "forbidden" }, { status: 403 });

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch {}

  const patch: Partial<NeoEvent> = {};
  if (typeof body.name === "string") {
    const v = body.name.trim();
    if (v.length === 0 || v.length > 200) return NextResponse.json({ error: "invalid_name" }, { status: 400 });
    patch.name = v;
  }
  if (typeof body.description === "string") patch.description = body.description.slice(0, 4000);
  if (typeof body.scheduledAt === "string") {
    const v = body.scheduledAt.trim();
    if (v) {
      const d = new Date(v);
      if (isNaN(d.getTime())) return NextResponse.json({ error: "invalid_scheduledAt" }, { status: 400 });
      patch.scheduledAt = d.toISOString();
    } else {
      patch.scheduledAt = undefined;
    }
  }
  if (typeof body.visibility === "string" && VISIBILITIES.includes(body.visibility as EventVisibility)) {
    patch.visibility = body.visibility as EventVisibility;
  }
  // FRS §12.2: password persisted as an scrypt hash, not plaintext. An empty
  // input clears the field (hashMeetingPassword returns undefined).
  if (typeof body.password === "string") patch.password = hashMeetingPassword(body.password.slice(0, 80));
  // FRS §6: optional End Meeting PIN. Same hash treatment as password.
  // Enforce a 4-char minimum when set — anything shorter isn't a barrier.
  if (typeof body.endPin === "string") {
    const rawPin = body.endPin.trim().slice(0, 64);
    if (rawPin.length > 0 && rawPin.length < 4) {
      return NextResponse.json({ error: "pin_too_short" }, { status: 400 });
    }
    patch.endPin = hashMeetingPassword(rawPin);
  }
  if (typeof body.waitingRoomEnabled === "boolean") patch.waitingRoomEnabled = body.waitingRoomEnabled;
  // Off: people can join before anyone is in the meeting (the token route's gate).
  if (typeof body.waitForHost === "boolean") patch.waitForHost = body.waitForHost;
  // Public replay: on by default; false keeps recordings to the hosts.
  if (typeof body.replayEnabled === "boolean") patch.replayEnabled = body.replayEnabled;
  // Phones open the link in the browser, without the app screen.
  if (typeof body.browserOnPhones === "boolean") patch.browserOnPhones = body.browserOnPhones;

  // FRS §11 inactivity config: whole object PATCH-able. Individual fields
  // are validated so the client can't stash arbitrary data; unset means the
  // client falls through to its defaults.
  if (body.inactivity && typeof body.inactivity === "object") {
    const raw = body.inactivity as Record<string, unknown>;
    const next: NonNullable<NeoEvent["inactivity"]> = {};
    if (typeof raw.enabled === "boolean") next.enabled = raw.enabled;
    if (typeof raw.warningMs === "number" && Number.isFinite(raw.warningMs)) {
      next.warningMs = Math.max(30_000, Math.min(3_600_000, Math.floor(raw.warningMs)));
    }
    if (typeof raw.responseMs === "number" && Number.isFinite(raw.responseMs)) {
      next.responseMs = Math.max(10_000, Math.min(300_000, Math.floor(raw.responseMs)));
    }
    if (typeof raw.autoRemove === "boolean") next.autoRemove = raw.autoRemove;
    if (typeof raw.exemptAdmins === "boolean") next.exemptAdmins = raw.exemptAdmins;
    patch.inactivity = Object.keys(next).length > 0 ? next : undefined;
  }

  // Where feedback on this meeting is sent (src/lib/meetingFeedback.ts):
  // a KingsChat handle and/or an email, on a paid plan; null clears it.
  if ("feedbackContact" in body) {
    const contact = cleanContact(body.feedbackContact);
    if (contact === "invalid") return NextResponse.json({ error: "invalid_feedback_contact" }, { status: 400 });
    if (contact && !contactAllowed(await getPlanForUserId(ev.ownerUserId))) {
      return NextResponse.json({ error: "plan_required" }, { status: 402 });
    }
    patch.feedbackContact = contact ?? undefined;
  }

  // Attendance by church or group (src/lib/attendanceGroups.ts), on a paid
  // plan; null clears the list.
  if ("attendanceGroups" in body) {
    const { cleanGroups } = await import("@/lib/attendanceGroups");
    // { groups: [...] } sets the list (an empty one clears it); null clears it.
    const sent = body.attendanceGroups as { groups?: unknown } | null;
    const groups = sent === null ? null : cleanGroups(sent?.groups ?? []);
    if (groups && "problem" in groups) return NextResponse.json({ error: "invalid_attendance_groups", message: groups.problem }, { status: 400 });
    if (groups && !contactAllowed(await getPlanForUserId(ev.ownerUserId))) {
      return NextResponse.json({ error: "plan_required" }, { status: 402 });
    }
    patch.attendanceGroups = groups ? { groups } : undefined;
  }

  if (Object.keys(patch).length === 0) {
    return NextResponse.json({ error: "no_fields" }, { status: 400 });
  }

  const next = await eventStore.update(ev.id, (prev) => ({
    ...prev,
    ...patch,
    updatedAt: new Date().toISOString(),
  }));
  // Saving a feedback contact says whether a KingsChat message can reach it.
  const reach = "feedbackContact" in patch ? { feedbackReach: await contactReach(ev.ownerUserId, patch.feedbackContact ?? null) } : {};
  return NextResponse.json({ ok: true, event: next, ...reach });
}
