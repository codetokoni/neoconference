import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { RoomServiceClient } from "livekit-server-sdk";
import { addSegments, cleanRoom, meetingTranscript, type IncomingSegment } from "@/lib/meetingTranscript";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/meeting-transcript?room=<livekit room>  { segments: [{ id, speaker, text }] }
 *
 * Participants' pages send the meeting's finished caption sentences, so
 * "What did I miss?" has a transcript to summarise. Signed-in only; each
 * sentence is kept once however many pages send it (see meetingTranscript).
 */
export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  const room = cleanRoom(new URL(req.url).searchParams.get("room"));
  if (!room) return NextResponse.json({ ok: false, error: "room required" }, { status: 400 });

  let body: { segments?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 });
  }
  const segments = (Array.isArray(body.segments) ? body.segments : [])
    .filter((s): s is IncomingSegment => Boolean(s) && typeof s === "object")
    .slice(0, 50);

  const added = await addSegments(room, segments);
  return NextResponse.json({ ok: true, added });
}

/** Is this account in the meeting right now (any of its tabs or devices)? */
async function inMeetingNow(room: string, userId: string): Promise<boolean> {
  const apiKey = process.env.LIVEKIT_API_KEY;
  const apiSecret = process.env.LIVEKIT_API_SECRET;
  const wsUrl = process.env.NEXT_PUBLIC_LIVEKIT_URL;
  if (!apiKey || !apiSecret || !wsUrl) return false;
  const svc = new RoomServiceClient(wsUrl, apiKey, apiSecret);
  const people = await Promise.race([
    svc.listParticipants(room),
    new Promise<never>((_, no) => setTimeout(() => no(new Error("LiveKit did not answer")), 5000)),
  ]);
  return people.some((p) => (p.identity || "").split("#")[0] === userId);
}

/**
 * GET /api/meeting-transcript?room=<livekit room>[&since=<ms>]
 *
 * The whole caption transcript so far (with `since`, only what was stored
 * after that time, for a page that already has the rest), to read, copy or download in the
 * meeting. Only for someone in the meeting right now: it is what they could
 * hear, and it stays out of reach of anyone who merely knows the room's name.
 */
export async function GET(req: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const room = cleanRoom(url.searchParams.get("room"));
  if (!room) return NextResponse.json({ ok: false, error: "room required" }, { status: 400 });
  const since = Math.max(0, Number(url.searchParams.get("since")) || 0);

  let inside = false;
  try {
    inside = await inMeetingNow(room, userId);
  } catch (e) {
    console.error("[meeting-transcript] could not check who is in the meeting", room, e);
    return NextResponse.json(
      { ok: false, error: "We could not check that you are in this meeting. Try again in a moment." },
      { status: 503 },
    );
  }
  if (!inside) {
    return NextResponse.json({ ok: false, error: "The transcript is for people in the meeting." }, { status: 403 });
  }

  const { rows, trimmed } = await meetingTranscript(room, since);
  return NextResponse.json(
    { ok: true, trimmed, lines: rows.map((r) => ({ id: r.id, speaker: r.speaker, text: r.text, ts: r.ts })) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
