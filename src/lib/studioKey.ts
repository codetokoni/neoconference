import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The Studio's secret key, one per room.
 *
 * The Studio publishes the programme every viewer watches and the
 * interpreter booths, and it needs no account (guest broadcasters). Its
 * bare link was being opened by participants on their phones, and the next
 * phone to press Go live after the broadcaster stopped would have become
 * the programme (19 Dec 2026). The page now needs `&key=` too: an HMAC of
 * the room, so there is nothing to store, the admin hub can print it, and
 * no other room's key can be worked out from one.
 *
 * Server-only. The secret is STUDIO_KEY_SECRET when set, else the AMS REST
 * key the site already holds, else Clerk's secret key; with none of them
 * the key is null and only a signed-in video admin gets in.
 */
function secret(): string | null {
  const s =
    process.env.STUDIO_KEY_SECRET?.trim() ||
    process.env.AMS_REST_KEY?.trim() ||
    process.env.CLERK_SECRET_KEY?.trim();
  return s || null;
}

export function studioKey(room: string): string | null {
  const s = secret();
  if (!s) return null;
  return createHmac("sha256", s).update(`studio:${room}`).digest("base64url").slice(0, 16);
}

export function isStudioKey(room: string, given: string | null | undefined): boolean {
  const want = studioKey(room);
  if (!want || !given) return false;
  const a = Buffer.from(want);
  const b = Buffer.from(given.trim());
  return a.length === b.length && timingSafeEqual(a, b);
}
