import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { kv } from "@/lib/kv";
import {
  AMS_REST,
  amsFetch,
  SIMULCAST_MAIN,
  featuredKey,
  fetchSubtracks,
  type FeaturedState,
} from "@/lib/simulcast";
import {
  claimedCodes,
  listCodes,
  lookupCode,
  roomMainTrack,
  signOutCode,
  signedOutCodes,
} from "@/lib/participantCodes";
import { listRosterPhotos, rosterPhotoUrl, rosterPhotosShown, type StoredPhoto } from "@/lib/rosterPhotos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Tiles per screen. 50 inbound streams is already an operator's whole budget.
 * Not exported: a route module may export only handlers and route config,
 * and Next's generated types reject anything else. The summary route keeps
 * its own copy.
 */
const PER_SCREEN = 50;

export interface RoomLayout {
  /** Stream ids in display order. Anything unlisted falls in by slot. */
  order: string[];
  /** Stream ids the operator has pushed off this screen. */
  hidden: string[];
}

const layoutKey = (room: string, screen: number | "all") =>
  `neo:video:layout:${room}:${screen}`;

function room(req: Request) {
  const r = new URL(req.url).searchParams.get("room")?.trim();
  return (r || SIMULCAST_MAIN).replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
}

function screenNo(req: Request) {
  const n = Number(new URL(req.url).searchParams.get("screen") ?? 1);
  return Number.isFinite(n) && n >= 1 && n <= 20 ? Math.floor(n) : 1;
}

/**
 * `?screen=all` means "every participant across every screen." The name
 * board uses it because attendance-at-a-glance for the whole event is
 * cheaper than making a floor manager click through Screen 1 / Screen 2 /
 * … / Screen 10 tabs to find one name.
 */
function isAllScreens(req: Request) {
  const raw = new URL(req.url).searchParams.get("screen")?.trim().toLowerCase();
  return raw === "all";
}

// Moderator-tier: GET reads layout, PATCH mutates hide/order, DELETE
// stops one broadcast + releases one code claim. All require a signed-in
// Clerk account (any account — no role gate). Middleware already
// bounces anonymous traffic; this is defense-in-depth.
async function guard() {
  const { userId } = await auth();
  if (!userId) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  return null;
}

/**
 * Everything one control-room screen needs in a single call: who exists, who
 * is actually publishing, who is on air, and how this screen is arranged.
 *
 * Layout is shared rather than per-operator on purpose — a screen is a
 * physical output someone is projecting, so it has to look the same to
 * everyone who touches it.
 */
export async function GET(req: Request) {
  const denied = await guard();
  if (denied) return denied;

  const r = room(req);
  const all = isAllScreens(req);
  const screen = screenNo(req);

  const [codes, claimed, layout, featuredRaw] = await Promise.all([
    listCodes(r),
    claimedCodes(r),
    // All-screens view has its own shared layout key so drag/hide/restore
    // still persist across sessions when the operator flattens the whole
    // room into one board.
    kv.get<RoomLayout>(layoutKey(r, all ? "all" : screen)),
    kv.get<FeaturedState>(featuredKey(r)).catch(() => null),
  ]);

  let liveIds = new Set<string>();
  let subsFetched = false;
  try {
    const subs = await fetchSubtracks(roomMainTrack(r));
    liveIds = new Set(
      subs.filter((b) => b.status === "broadcasting").map((b) => b.streamId),
    );
    subsFetched = true;
  } catch (e) {
    // AMS unreachable or refusing its REST API (a 403 for every request on
    // 2026-12-18): we can't tell who is broadcasting. Rather than show
    // everyone dark, anyone who has joined counts as live, so boards try
    // their video (a camera that isn't on is retried at most every 15 s).
    console.warn("[video/room] AMS live list failed", r, (e as Error).message);
  }

  // Self-heal a stale featured pointer whose publisher has gone away without
  // clearing KV — matches the status route so the ON AIR badge and the
  // dashboard picture agree. Only clear when we actually reached AMS: if
  // the fetch failed above we can't tell alive from unreachable.
  let featured: FeaturedState | null = featuredRaw ?? null;
  if (featured && subsFetched && !liveIds.has(featured.streamId)) {
    await kv.del(featuredKey(r)).catch(() => {});
    featured = null;
  }

  // Signed out by a moderator, and nobody has joined with the code since.
  // A page opened before join sessions keeps reconnecting its camera, so
  // such a slot is never shown live, and its stream is stopped again (at
  // most every 5 s per slot) whenever a board refreshes.
  const signedOut = await signedOutCodes(r, codes, claimed);
  const kicks = codes.filter((c) => signedOut.has(c.code) && liveIds.has(c.streamId));
  // Nor stays on air: their old page would bring them back to air.
  if (featured && codes.some((c) => signedOut.has(c.code) && c.streamId === featured!.streamId)) {
    await kv.del(featuredKey(r)).catch(() => {});
    featured = null;
  }
  await Promise.all(
    kicks.map(async (c) => {
      const due = await kv.set(`neo:video:kick:${r}:${c.slot}`, 1, { nx: true, ex: 5 });
      if (!due) return;
      let stopped = false;
      try {
        const res = await amsFetch(`${AMS_REST}/broadcasts/${encodeURIComponent(c.streamId)}`, {
          method: "DELETE",
          cache: "no-store",
          signal: AbortSignal.timeout(6000),
        });
        stopped = res.ok;
      } catch {
        /* tried again on the next refresh */
      }
      console.info(
        "[video-join] " +
          JSON.stringify({ room: r, slot: c.slot, outcome: "stopped_after_sign_out", streamId: c.streamId, amsStopped: stopped }),
      );
    }),
  );

  const from = (screen - 1) * PER_SCREEN + 1;
  const to = screen * PER_SCREEN;

  // Roster photos (Word rosters), when screens show them at all; a board
  // still shows names when they can't be read.
  const photos = rosterPhotosShown()
    ? await listRosterPhotos(r).catch((e) => {
        console.warn("[video/room] photos read failed", r, (e as Error).message);
        return new Map<number, StoredPhoto>();
      })
    : new Map<number, StoredPhoto>();

  const participants = codes
    .filter((c) => all || (c.slot >= from && c.slot <= to))
    .map((c) => ({
      slot: c.slot,
      name: c.name,
      code: c.code,
      streamId: c.streamId,
      live: (subsFetched ? liveIds.has(c.streamId) : claimed.has(c.code)) && !signedOut.has(c.code),
      claimed: claimed.has(c.code),
      signedOut: signedOut.has(c.code),
      // Roster meta (country, condition, contact, …) travels through so
      // Spotlight can show it. Undefined for rooms that never had a
      // roster uploaded.
      meta: c.meta,
      // Their photo's URL, when the roster had one for them.
      photo: photos.has(c.slot) ? rosterPhotoUrl(r, c.slot, photos.get(c.slot)!) : undefined,
    }));

  return NextResponse.json(
    {
      ok: true,
      room: r,
      screen: all ? "all" : screen,
      perScreen: PER_SCREEN,
      screens: Math.max(1, Math.ceil(codes.length / PER_SCREEN)),
      mainTrack: roomMainTrack(r),
      participants,
      layout: layout ?? { order: [], hidden: [] },
      featured,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

/** Saves the arrangement of one screen — or the shared all-screens layout. */
export async function PATCH(req: Request) {
  const denied = await guard();
  if (denied) return denied;

  const r = room(req);
  const all = isAllScreens(req);
  const screen = screenNo(req);

  let body: { order?: unknown; hidden?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Bad request." }, { status: 400 });
  }

  const clean = (v: unknown) =>
    (Array.isArray(v) ? v : [])
      .map((x) => String(x).replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 128))
      .filter(Boolean)
      // The all-screens board can hold every roster row; per-screen
      // boards can't hold more than the screen's tile budget plus a
      // hidden tray, so cap accordingly.
      .slice(0, all ? 1000 : PER_SCREEN * 2);

  const layout: RoomLayout = { order: clean(body.order), hidden: clean(body.hidden) };
  await kv.set(layoutKey(r, all ? "all" : screen), layout);

  return NextResponse.json({ ok: true, layout });
}

/**
 * Removes a participant: stops their broadcast at the server and frees the
 * code so it can be handed to someone else. Their browser will see the
 * publish end rather than silently keep a dead connection open.
 */
export async function DELETE(req: Request) {
  const denied = await guard();
  if (denied) return denied;

  const r = room(req);
  const url = new URL(req.url);
  const streamId = (url.searchParams.get("streamId") ?? "")
    .replace(/[^a-zA-Z0-9._-]/g, "")
    .slice(0, 128);
  const code = url.searchParams.get("code") ?? "";

  if (!streamId) {
    return NextResponse.json({ ok: false, error: "streamId required" }, { status: 400 });
  }

  let stopped = false;
  try {
    const res = await amsFetch(`${AMS_REST}/broadcasts/${encodeURIComponent(streamId)}`, {
      method: "DELETE",
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    stopped = res.ok;
  } catch {
    /* fall through — the claim still gets released */
  }

  // Signed out, not just freed: the participant's page would otherwise
  // reconnect its camera on its own a few seconds later.
  if (code) await signOutCode(r, code);
  console.info(
    "[video-join] " +
      JSON.stringify({ room: r, slot: (await lookupCode(r, code))?.slot ?? null, outcome: "signed_out_by_moderator", streamId, amsStopped: stopped }),
  );

  return NextResponse.json({ ok: true, stopped, streamId });
}
