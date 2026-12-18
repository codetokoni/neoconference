import { NextResponse } from "next/server";
import { requireRole } from "@/lib/roles";
import {
  createRoom,
  deleteRoom,
  getRoom,
  isValidSlug,
  listRooms,
  normaliseSlug,
} from "@/lib/rooms";
import { isVideoRoomAdmin } from "@/lib/videoAdmin";
import { SIMULCAST_MAIN } from "@/lib/simulcast";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function guard() {
  const actor = await requireRole(["admin", "staff"]);
  return actor
    ? null
    : NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
}

async function guardAdmin() {
  const denied = await guard();
  if (denied) return denied;
  if (!(await isVideoRoomAdmin())) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  return null;
}

export async function GET() {
  const denied = await guardAdmin();
  if (denied) return denied;
  const rooms = await listRooms();
  return NextResponse.json(
    { ok: true, rooms },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/**
 * Create a room. Slug is derived from `name` when the client omits one.
 * slotCount clamps to 1..500 — a Vercel KV hash can hold thousands, but
 * a producer scrolling 500+ tiles is already beyond what one operator
 * should handle.
 */
export async function POST(req: Request) {
  const denied = await guardAdmin();
  if (denied) return denied;

  let body: { slug?: unknown; name?: unknown; slotCount?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 });
  }

  const name = String(body.name ?? "").trim().slice(0, 60);
  if (!name) {
    return NextResponse.json({ ok: false, error: "Name required." }, { status: 400 });
  }
  const slug = normaliseSlug(String(body.slug ?? "") || name);
  if (!slug || !isValidSlug(slug)) {
    return NextResponse.json({ ok: false, error: "Bad slug." }, { status: 400 });
  }
  const slotCount = Math.max(1, Math.min(500, Number(body.slotCount ?? 50) || 50));

  const existing = await getRoom(slug);
  if (existing) {
    return NextResponse.json(
      { ok: false, error: "A room with that slug already exists." },
      { status: 409 },
    );
  }

  const room = await createRoom(slug, name, slotCount);
  return NextResponse.json({ ok: true, room });
}

/**
 * Delete a room (?slug=): its codes, claims, layouts, queues and roster,
 * then the room itself. The default room is kept: everything falls back
 * to it when no room is named.
 */
export async function DELETE(req: Request) {
  const denied = await guardAdmin();
  if (denied) return denied;

  const slug = new URL(req.url).searchParams.get("slug") ?? "";
  if (!isValidSlug(slug)) {
    return NextResponse.json({ ok: false, error: "Bad slug." }, { status: 400 });
  }
  if (slug === SIMULCAST_MAIN) {
    return NextResponse.json(
      { ok: false, error: "The default room can't be deleted." },
      { status: 409 },
    );
  }
  if (!(await deleteRoom(slug))) {
    return NextResponse.json({ ok: false, error: "No such room." }, { status: 404 });
  }
  console.info(`[video-rooms] deleted ${slug}`);
  return NextResponse.json({ ok: true });
}
