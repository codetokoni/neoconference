import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { kv } from "@/lib/kv";
import { SIMULCAST_MAIN, featuredKey, type FeaturedState } from "@/lib/simulcast";
import { photoUrlForStream } from "@/lib/rosterPhotos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function room(req: Request) {
  const r = new URL(req.url).searchParams.get("room")?.trim();
  return (r || SIMULCAST_MAIN).replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
}

// Same control-char strip + length cap on every text field. Condition
// is longer than label because roster conditions are often comma-
// separated clinical notes ("SOFT TISSUE CARCINOMA, ANEMIA").
function cleanText(raw: unknown, cap: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.replace(/[\x00-\x1F\x7F]/g, "").trim().slice(0, cap);
  return trimmed || undefined;
}

/**
 * Puts one participant on air, or clears back to the programme feed.
 *
 * Featuring is deliberately NOT a mixing operation: the watch page opens a
 * second peer connection straight to the participant's own stream id and
 * swaps the rendered element once it has frames. Nothing is re-encoded, and
 * clearing is instant because the programme connection was never dropped.
 *
 * `condition` and `country` are captured at feature time so the watch
 * page can render them as a lower third on the featured video without
 * a separate lookup. They come from the roster meta on whichever
 * board triggered the feature (Camera, Name, Queue).
 *
 * Requires a signed-in Clerk account (any account — no role gate).
 * Featuring a participant on air mutates broadcast state and needs a
 * name on the audit trail; middleware handles the primary gate, this
 * is defense-in-depth.
 */
export async function POST(req: Request) {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  const r = room(req);

  let body: {
    streamId?: string | null;
    label?: string;
    condition?: string;
    country?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 });
  }

  const streamId = String(body.streamId ?? "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "")
    .slice(0, 128);

  if (!streamId) {
    await kv.del(featuredKey(r));
    return NextResponse.json({ ok: true, featured: null });
  }

  const photo = await photoUrlForStream(r, streamId);
  const featured: FeaturedState = {
    streamId,
    label: cleanText(body.label, 64) ?? streamId,
    condition: cleanText(body.condition, 200),
    country: cleanText(body.country, 60),
    ...(photo ? { photo } : {}),
    at: Date.now(),
  };

  await kv.set(featuredKey(r), featured);
  return NextResponse.json({ ok: true, featured });
}

export async function GET(req: Request) {
  const featured = await kv.get<FeaturedState>(featuredKey(room(req)));
  return NextResponse.json(
    { ok: true, featured: featured ?? null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
