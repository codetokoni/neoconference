// src/app/api/livekit/webhook/route.ts
//
// LiveKit webhook handler. Configure this URL in your LiveKit Cloud project
// settings (Webhooks tab) — it must point to:
//   https://www.neoconference.app/api/livekit/webhook
//
// Subscribed events:
//   - egress_ended    -> auto-submit transcription job
//   - room_started    -> set NeoEvent.startedAt if unset (idempotent)
//   - room_finished   -> transition an in-progress NeoEvent ('live' or
//                        'waiting') to 'ended' with
//                        endedAt from webhook timestamp (idempotent)
//
// Signature verification is handled by livekit-server-sdk's WebhookReceiver,
// which validates the Authorization header against the project's API secret.
// On signature mismatch we return 200 OK rather than 401 so LiveKit doesn't
// retry endlessly during transient misconfigurations.

import { NextResponse } from 'next/server';
import { WebhookReceiver } from 'livekit-server-sdk';
import { submitTranscribeJob, isTranscribeConfigured } from '@/lib/transcribe';
import { isAudioKey, slugFromRecordingKey } from '@/lib/eventRecordings';
import { publicOrigin } from '@/lib/publicOrigin';
import { eventStore } from '@/lib/eventStore';
import { recordAttendance } from '@/lib/attendance';
import { nameForJoin } from '@/lib/attendanceName';
import { enforceMicLockFor, type LkParticipant } from '@/lib/micLock';
import { partnerParticipantEvent, partnerRoomClosed } from '@/lib/partners/attendanceHooks';
import { disconnectReasonName } from '@/lib/disconnectReason';
import { addRecordedSeconds, egressSeconds } from '@/lib/recordingUsage';
import { indexEgressEnded } from '@/lib/content/files';
import { activity } from '@/lib/activity';
import { recordingReminder } from '@/lib/comms/reminders';
import { recordWebhookEvent, recordWebhookRejection } from '@/lib/webhookMetrics';
import {
  canEnd,
  endsWhenRoomFinishes,
  goesLiveWhenRoomStarts,
  stillAhead,
} from '@/lib/meetingLifecycle';
import { clearedForNewSession } from '@/lib/waitingRoom';
import { egressOutcome, recordMediaEvent } from '@/lib/ops/media';
import { markSessionStart, queueSession } from '@/lib/attendanceGroups';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function requiredEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error('Missing env: ' + name);
  return v;
}

/**
 * LiveKit emits unix seconds in `createdAt`. Some SDK builds vary; defensively
 * handle either seconds or milliseconds. Falls back to now on invalid input.
 *
 * WebhookReceiver.receive gives a protobuf WebhookEvent, whose int64
 * `createdAt` is a bigint (0 when absent). Only numbers were read until
 * 2026-11-06, so every event fell back to the time it arrived here: a
 * meeting's start and end, and the order check on webhooks that arrive late.
 */
function isoFromWebhookCreatedAt(raw: unknown): string {
  const createdAt =
    typeof raw === 'bigint' ? Number(raw) : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : raw;
  if (typeof createdAt !== 'number' || !Number.isFinite(createdAt) || createdAt <= 0) {
    return new Date().toISOString();
  }
  const ms = createdAt > 1e11 ? createdAt : createdAt * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return new Date().toISOString();
  return d.toISOString();
}

export async function POST(req: Request) {
  try {
    const apiKey = requiredEnv('LIVEKIT_API_KEY');
    const apiSecret = requiredEnv('LIVEKIT_API_SECRET');
    const receiver = new WebhookReceiver(apiKey, apiSecret);

    // LiveKit signs the raw request body. We must pass it as a string along
    // with the Authorization header (which contains the signature JWT).
    const body = await req.text();
    const authHeader = req.headers.get('Authorization') || '';

    type LKEgressInfo = {
      egressId?: string;
      roomId?: string;
      roomName?: string;
      status?: number | string;
      error?: string;
      endedAt?: unknown;
      file?: { filename?: string; location?: string; size?: unknown };
      fileResults?: Array<{ filename?: string; location?: string; size?: unknown }>;
    };
    type LKParticipant = {
      /** This connection's id: a reconnect or second tab is another sid. */
      sid?: string;
      identity?: string;
      name?: string;
      metadata?: string;
      /** livekit.DisconnectReason on participant_left: a number, or its name in JSON form. */
      disconnectReason?: number | string;
    };
    type LKWebhookEvent = {
      event?: string;
      egressInfo?: LKEgressInfo;
      room?: { name?: string };
      participant?: LKParticipant;
      createdAt?: number;
    };

    const event = (await receiver.receive(body, authHeader)) as unknown as LKWebhookEvent;

    // Telemetry: bump per-event counters so /api/admin/verify-webhooks can
    // report which subscriptions are actually landing. Fire-and-forget.
    if (event?.event) {
      void recordWebhookEvent(event.event);
    }

    // ----- participant_joined / participant_left: attendance capture (§4) --
    if (event?.event === 'participant_joined' || event?.event === 'participant_left') {
      const roomName = event.room?.name;
      const participant = event.participant;
      if (!roomName || !participant?.identity) {
        return NextResponse.json({ ok: true, ignored: 'participant_event_missing_fields' });
      }
      const ev = await eventStore.bySlug(roomName);
      if (!ev) {
        return NextResponse.json({ ok: true, ignored: 'event_not_found', roomName });
      }
      let role = '';
      let client = '';
      try {
        const md = participant.metadata ? JSON.parse(participant.metadata) : null;
        if (md && typeof (md as { role?: unknown }).role === 'string') {
          role = (md as { role: string }).role;
        }
        if (md && typeof (md as { client?: unknown }).client === 'string') {
          client = (md as { client: string }).client.slice(0, 100);
        }
      } catch {
        // metadata is optional
      }
      const ts = Date.parse(isoFromWebhookCreatedAt(event.createdAt));
      const baseIdentity = participant.identity.split('#')[0];
      const left = event.event === 'participant_left';
      // The "Full name for attendance" they confirmed before joining
      // (src/lib/attendanceName.ts), recorded on this join's entry.
      const attendanceName = !left && baseIdentity.startsWith('user_') ? await nameForJoin(baseIdentity) : '';
      await recordAttendance(ev.id, {
        ts: Number.isFinite(ts) ? ts : Date.now(),
        action: left ? 'leave' : 'join',
        userId: baseIdentity || null,
        name: participant.name || baseIdentity || '',
        role,
        source: 'webhook',
        // Why they went, in LiveKit's words. Without it a room that
        // emptied in a minute reads the same whether everyone pressed
        // Leave or everyone's link dropped.
        ...(left ? { reason: disconnectReasonName(participant.disconnectReason) } : {}),
        ...(client ? { client } : {}),
        ...(attendanceName ? { attendanceName } : {}),
      });
      // A partner zone's room: prayer sessions and each visitor's prayer time.
      if (ev.partner) {
        await partnerParticipantEvent(ev, roomName, {
          identity: baseIdentity,
          sid: participant.sid || '',
          ts: Number.isFinite(ts) ? ts : Date.now(),
          left,
        });
      }
      if (!left) {
        // Locked microphones (src/lib/micLock.ts): a reconnect may reuse a
        // token from before the lock or the unlock.
        await enforceMicLockFor(ev.id, roomName, participant as unknown as LkParticipant);
        await activity.record('meeting.joined', {
          userId: baseIdentity.startsWith('user_') ? baseIdentity : null,
          account: ev.ownerUserId,
          ts: Number.isFinite(ts) ? ts : undefined,
          props: { eventId: ev.id, role: role || null, guest: !baseIdentity.startsWith('user_') },
        });
      }
      return NextResponse.json({ ok: true, recorded: event.event, eventId: ev.id });
    }

    // ----- track_published: a microphone published while it is locked -----
    // (a client with an old token, between joining and the join's update).
    if (event?.event === 'track_published') {
      const roomName = event.room?.name;
      const participant = event.participant;
      const source = (event as { track?: { source?: number | string } }).track?.source;
      const isMic = source === 2 || source === 'MICROPHONE';
      if (!roomName || !participant?.identity || !isMic) {
        return NextResponse.json({ ok: true, ignored: 'track_not_microphone' });
      }
      const ev = await eventStore.bySlug(roomName);
      if (!ev) return NextResponse.json({ ok: true, ignored: 'event_not_found', roomName });
      const r = await enforceMicLockFor(ev.id, roomName, participant as unknown as LkParticipant);
      return NextResponse.json({ ok: true, micLock: r });
    }

    // ----- room_finished: transition NeoEvent state 'live' -> 'ended' -----
    if (event?.event === 'room_finished') {
      // Every outcome below that does not end a meeting is written down.
      // room_finished had fired 224 times with 7 rooms still open and no
      // record of which 7 or why; the counters only say an event arrived,
      // because they are bumped before the handler runs.
      const roomName = event.room?.name;
      if (!roomName) {
        await recordWebhookRejection({
          event: 'room_finished',
          room: '',
          reason: 'no_room',
        });
        return NextResponse.json({ ok: true, ignored: 'room_finished_no_room' });
      }
      const ev = await eventStore.bySlug(roomName);
      if (!ev) {
        await recordWebhookRejection({
          event: 'room_finished',
          room: roomName,
          reason: 'event_not_found',
        });
        return NextResponse.json({ ok: true, ignored: 'event_not_found', roomName });
      }
      // The room emptied: this session's admissions and refusals end with
      // it, for every room including always-open ones. Before, a person
      // admitted once skipped that room's waiting room for good, and one
      // refused once could never knock again. Done first, because every
      // branch below returns.
      // A partner zone's prayer session ends with its room.
      if (ev.partner) await partnerRoomClosed(ev, roomName);
      const cleared = clearedForNewSession(ev);
      if (cleared) {
        await eventStore.update(ev.id, (prev) => ({
          ...prev,
          ...(clearedForNewSession(prev) ?? {}),
        }));
        console.info('[webhook] waiting room reset', roomName);
      }
      // An always-open room emptying is not a meeting ending. Marking it
      // 'ended' here, every time the last person left, is what made its
      // owner rejoin as an attendee.
      if (!canEnd(ev)) {
        // Its session did end, though: that is when its attendance by
        // church or group goes out (src/lib/attendanceGroups.ts).
        await queueSession(ev, Date.parse(isoFromWebhookCreatedAt(event.createdAt))).catch((err) =>
          console.warn('[webhook] could not queue attendance by group', err),
        );
        await recordWebhookRejection({
          event: 'room_finished',
          room: roomName,
          reason: 'permanent_room',
          state: ev.state,
          eventId: ev.id,
        });
        return NextResponse.json({
          ok: true,
          transitioned: false,
          reason: 'permanent_room',
          eventId: ev.id,
        });
      }
      // 'waiting' counts as open, not just 'live'. Checking only for
      // 'live' meant a meeting whose attendees were still in the waiting
      // room when the room closed could never be ended by this webhook at
      // all — it sat open until someone noticed months later. So does a
      // 'scheduled' one whose time has come (see endsWhenRoomFinishes).
      if (!endsWhenRoomFinishes(ev, Date.now())) {
        await recordWebhookRejection({
          event: 'room_finished',
          room: roomName,
          reason: 'not_in_progress',
          state: ev.state,
          eventId: ev.id,
        });
        return NextResponse.json({
          ok: true,
          transitioned: false,
          reason: 'not_in_progress',
          state: ev.state,
          eventId: ev.id,
        });
      }
      const endedAt = isoFromWebhookCreatedAt(event.createdAt);
      await eventStore.update(ev.id, (prev) =>
        // An early run of a meeting whose time is still ahead: back to
        // 'scheduled' for it (stillAhead).
        stillAhead(prev, Date.now())
          ? { ...prev, state: 'scheduled' as const, updatedAt: new Date().toISOString() }
          : {
              ...prev,
              state: 'ended',
              // Emptied, not ended by anyone: rejoining keeps roles and reopens it.
              endedBy: 'room_empty' as const,
              // This close's own time. Only a meeting in progress gets here, so a
              // stored endedAt is left over from an earlier end — keeping it, as
              // `prev.endedAt || endedAt` did, recorded a restarted meeting as
              // ending hours before it did.
              endedAt,
              updatedAt: new Date().toISOString(),
            }
      );
      const startedMs = Date.parse(ev.startedAt || '');
      // Its attendance by church or group goes out a few minutes from now
      // (src/lib/attendanceGroups.ts). Never holds up the webhook's answer.
      await queueSession(ev, Date.parse(endedAt)).catch((err) => console.warn('[webhook] could not queue attendance by group', err));
      await activity.record('meeting.ended', {
        userId: ev.ownerUserId,
        props: {
          eventId: ev.id,
          by: 'room_empty',
          minutes: Number.isFinite(startedMs) ? Math.max(0, Math.round((Date.parse(endedAt) - startedMs) / 60_000)) : null,
        },
      });
      return NextResponse.json({ ok: true, transitioned: true, eventId: ev.id, endedAt });
    }

    // ----- room_started: set startedAt, and a due meeting is now live -----
    if (event?.event === 'room_started') {
      const roomName = event.room?.name;
      if (!roomName) {
        return NextResponse.json({ ok: true, ignored: 'room_started_no_room' });
      }
      const ev = await eventStore.bySlug(roomName);
      if (!ev) {
        return NextResponse.json({ ok: true, ignored: 'event_not_found', roomName });
      }
      // This session starts now, even for a meeting that started long ago
      // (src/lib/attendanceGroups.ts). Before the early return below.
      await markSessionStart(ev.id, Date.parse(isoFromWebhookCreatedAt(event.createdAt))).catch((err) =>
        console.warn('[webhook] could not mark the session start', err),
      );
      const now = Date.now();
      const goLive = goesLiveWhenRoomStarts(ev, now);
      if (ev.startedAt && !goLive) {
        return NextResponse.json({ ok: true, transitioned: false, reason: 'already_started', eventId: ev.id });
      }
      const startedAt = isoFromWebhookCreatedAt(event.createdAt);
      await eventStore.update(ev.id, (prev) => {
        // Re-checked on the stored copy: another writer may have moved it.
        if (!goesLiveWhenRoomStarts(prev, now)) {
          return { ...prev, startedAt: prev.startedAt || startedAt, updatedAt: new Date().toISOString() };
        }
        // Back on after emptying: its old end no longer stands. (undefined
        // is dropped when the event is stored.)
        return {
          ...prev,
          state: 'live' as const,
          startedAt: prev.startedAt || startedAt,
          endedAt: undefined,
          endedBy: undefined,
          updatedAt: new Date().toISOString(),
        };
      });
      if (goLive) console.info('[webhook] meeting went live', roomName);
      await activity.record('meeting.started', { userId: ev.ownerUserId, props: { eventId: ev.id, by: 'room_started' } });
      return NextResponse.json({ ok: true, transitioned: true, live: goLive, eventId: ev.id, startedAt });
    }

    // We only auto-transcribe when a recording egress finished writing.
    if (event?.event !== 'egress_ended') {
      return NextResponse.json({ ok: true, ignored: event?.event || 'unknown' });
    }

    const egressInfo = event.egressInfo;

    // Operations > Media: every egress outcome (recordings, their audio
    // sidecars and livestreams), with the failures. Awaited; never throws.
    const egress = egressOutcome(egressInfo?.status, egressInfo?.error);
    await recordMediaEvent(
      'recording',
      egress.ok,
      [egressInfo?.roomName, egressInfo?.egressId].filter(Boolean).join(' ') || 'egress',
      egress.ok ? undefined : `${egress.label}${egressInfo?.error ? ': ' + egressInfo.error : ''}`
    );

    // A livestream that ended — stopped, the room closed, or every
    // destination failed — must stop being "live on YouTube" on the event.
    if (egressInfo?.egressId && egressInfo.roomName) {
      const ev = await eventStore.bySlug(egressInfo.roomName);
      if (ev?.livestream?.egressId === egressInfo.egressId) {
        await eventStore.update(ev.id, (prev) => ({ ...prev, livestream: undefined, updatedAt: new Date().toISOString() }));
        return NextResponse.json({ ok: true, livestream: 'ended', egressId: egressInfo.egressId, error: egressInfo.error || undefined });
      }
    }

    // The admin file index (Content): the recording (or its audio
    // sidecar) is ready, or failed. Never throws.
    await indexEgressEnded(egressInfo);

    // Extract the R2 key that egress wrote to. LiveKit gives us either a
    // single file or an array depending on egress type.
    const fileFromInfo = egressInfo?.file?.filename;
    const fileFromResults = egressInfo?.fileResults?.[0]?.filename;
    const filename = fileFromInfo || fileFromResults || '';
    if (!filename) {
      return NextResponse.json({ ok: true, skipped: 'no file path on egress' });
    }

    // Each recording produces two egress_ended events: one for the .mp4
    // video and one for the .ogg audio sidecar. Only transcribe off the
    // video file so we don't queue a duplicate Deepgram job per recording.
    // The sidecar is named "<base>.m4a.mp4", which ends in .mp4 too, so the
    // extension alone let it through and each recording was transcribed
    // twice. (The video's job sends Deepgram that sidecar anyway.)
    if (!filename.toLowerCase().endsWith('.mp4') || isAudioKey(filename)) {
      return NextResponse.json({ ok: true, skipped: 'audio_sidecar', filename });
    }

    // egress writes 'recordings/user_xxx/event-slug/timestamp.mp4'. We pass
    // the full key as the recordingKey. Try to extract the event slug from
    // the path so we can later attach the transcript to the event.
    const eventSlug = slugFromRecordingKey(filename);

    // Count the recording's length against its owner's monthly hours
    // (lib/recordingUsage). Before transcription, which may be switched
    // off: the hours are spent either way. The slug's owner stands in for
    // recordings started before egress/start remembered whose they were.
    let usage: Awaited<ReturnType<typeof addRecordedSeconds>> | undefined;
    try {
      const fallbackOwner = eventSlug
        ? (await eventStore.bySlug(eventSlug))?.ownerUserId
        : undefined;
      usage = await addRecordedSeconds(
        egressInfo?.egressId || '',
        egressSeconds(egressInfo as Parameters<typeof egressSeconds>[0]),
        Date.now(),
        fallbackOwner
      );
      if (!usage.counted) console.warn('[webhook] recording not counted:', usage.reason, filename);
      else {
        await activity.record('recording.finished', {
          userId: usage.owner,
          account: usage.owner,
          props: { eventSlug: eventSlug || null, seconds: usage.seconds, egressId: egressInfo?.egressId || null },
        });
        if (usage.owner) await recordingReminder(usage.owner);
      }
    } catch (err) {
      console.warn('[webhook] recording usage failed', err);
    }

    if (!isTranscribeConfigured()) {
      // Provider is in stub mode — webhook is still 200, we just don't run.
      return NextResponse.json({
        ok: true,
        skipped: 'transcribe provider not configured',
        filename,
        usage,
      });
    }

    // Kick the transcribe job. With a callback origin this returns once
    // the audio is uploaded; Deepgram posts the transcript to
    // /api/transcribe/deepgram when it is done.
    const job = await submitTranscribeJob({
      recordingKey: filename,
      eventSlug,
      callbackUrlBase: publicOrigin(req),
    });

    return NextResponse.json({
      ok: true,
      jobId: job.id,
      status: job.status,
      filename,
      eventSlug,
      usage,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    // Always return 200 on signature mismatch / bad payload so LiveKit doesn't
    // retry endlessly; surface the error in the response body for debugging.
    return NextResponse.json({ ok: false, error: message }, { status: 200 });
  }
}
