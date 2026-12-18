import { auth } from "@clerk/nextjs/server";
import { kv } from "@/lib/kv";
import { SIMULCAST_MAIN, featuredKey, type FeaturedState } from "@/lib/simulcast";
import { getRosterPhoto, rosterPhotoBytes, rosterPhotoUrl, rosterPhotosShown } from "@/lib/rosterPhotos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/video/room/photo?room=<slug>&slot=<n>&v=<version>
 *
 * One roster photo (src/lib/rosterPhotos.ts). Signed in — the boards,
 * which all need an account — any slot's. Signed out — the player's
 * audience — only the photo of whoever is featured on air right now,
 * which the lower third already names; any other slot answers 404 as if
 * it had none. Public in src/middleware.ts for that one case. With photos
 * off on screens (rosterPhotosShown), nobody's.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const room = (url.searchParams.get("room")?.trim() || SIMULCAST_MAIN).replace(/[^a-zA-Z0-9._-]/g, "").slice(0, 64);
  const slot = Number(url.searchParams.get("slot"));
  const none = () => new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!rosterPhotosShown()) return none();
  if (!Number.isInteger(slot) || slot <= 0 || slot > 100_000) return none();

  const photo = await getRosterPhoto(room, slot);
  if (!photo) return none();

  const { userId } = await auth();
  if (!userId) {
    const featured = await kv.get<FeaturedState>(featuredKey(room)).catch(() => null);
    if (!featured?.photo || featured.photo !== rosterPhotoUrl(room, slot, photo)) return none();
  }

  let bytes: Uint8Array;
  try {
    bytes = await rosterPhotoBytes(photo);
  } catch (e) {
    console.warn("[video/room/photo] read failed", room, slot, (e as Error).message);
    return none();
  }
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: {
      "Content-Type": photo.type,
      "Content-Length": String(bytes.length),
      // The URL carries the picture's version, so a cached copy is never stale.
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
