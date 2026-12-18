// src/lib/rosterPhotos.ts
//
// A roster's photos: one per slot, from a Word roster (src/lib/rosterDocx.ts)
// whose rows carry a picture. The picture is kept in R2 and the slot points
// at it:
//
//   neo:video:photos:<room>    hash slot → JSON { key, type, v }
//   video/roster-photos/<room>/<slot>-<v>.<ext>   the picture (R2)
//
// The boards show it beside the name and country, and the player's lower
// third shows the featured person's (served by /api/video/room/photo).

import { createHash } from "node:crypto";
import { kv } from "@/lib/kv";
import { deleteObject, getObjectBytes, putObject } from "@/lib/r2";
import { listCodes, rosterPhotosKey } from "@/lib/participantCodes";
import { fileId, forgetFile, indexUpload } from "@/lib/content/files";
import type { RosterPhoto } from "@/lib/rosterDocx";

export interface StoredPhoto {
  key: string;
  type: string;
  /** Changes with the picture, so a browser never shows an old one. */
  v: string;
}

function parse(raw: unknown): StoredPhoto | null {
  if (!raw) return null;
  try {
    const p = (typeof raw === "string" ? JSON.parse(raw) : raw) as StoredPhoto;
    return p && typeof p.key === "string" && typeof p.v === "string" ? p : null;
  } catch {
    return null;
  }
}

/** Every slot's photo in a room. */
export async function listRosterPhotos(room: string): Promise<Map<number, StoredPhoto>> {
  const all = ((await kv.hgetall(rosterPhotosKey(room))) ?? {}) as Record<string, unknown>;
  const out = new Map<number, StoredPhoto>();
  for (const [slot, raw] of Object.entries(all)) {
    const p = parse(raw);
    if (p && Number(slot) > 0) out.set(Number(slot), p);
  }
  return out;
}

export async function getRosterPhoto(room: string, slot: number): Promise<StoredPhoto | null> {
  return parse(await kv.hget(rosterPhotosKey(room), String(slot)));
}

/**
 * Whether screens show roster photos at all. Off since 2026-12-18 (the
 * owner asked for none on any screen); photos are still stored with each
 * upload, so ROSTER_PHOTOS_ON_SCREENS=1 brings them back everywhere at once.
 * Off, the boards and the on-air state carry no photo link, and every
 * screen shows what it shows for someone without a photo.
 */
export function rosterPhotosShown(): boolean {
  return process.env.ROSTER_PHOTOS_ON_SCREENS?.trim() === "1";
}

/** Where a slot's photo is shown from. */
export function rosterPhotoUrl(room: string, slot: number, p: StoredPhoto): string {
  return `/api/video/room/photo?room=${encodeURIComponent(room)}&slot=${slot}&v=${p.v}`;
}

/** The photo of whoever streams as `streamId` in the room, as its URL; undefined when none. */
export async function photoUrlForStream(room: string, streamId: string): Promise<string | undefined> {
  if (!rosterPhotosShown()) return undefined;
  try {
    const c = (await listCodes(room)).find((x) => x.streamId === streamId);
    if (!c) return undefined;
    const p = await getRosterPhoto(room, c.slot);
    return p ? rosterPhotoUrl(room, c.slot, p) : undefined;
  } catch (e) {
    console.warn("[roster-photos] lookup failed", room, (e as Error).message);
    return undefined;
  }
}

export async function rosterPhotoBytes(p: StoredPhoto): Promise<Uint8Array> {
  return getObjectBytes(p.key);
}

/**
 * Keep the photos of one upload: `rows` are the slots it wrote, each with
 * its picture or none. A slot written without a picture loses the one it
 * had, so a re-upload never leaves a photo on someone else's name.
 * Returns how many were kept; a picture that cannot be stored is left out
 * (the name still shows) and counted in `failed`.
 */
export async function saveRosterPhotos(
  room: string,
  rows: { slot: number; photo?: RosterPhoto }[],
  ownerId: string,
): Promise<{ saved: number; failed: number }> {
  const before = await listRosterPhotos(room);
  const record: Record<string, string> = {};
  const drop: number[] = [];
  let saved = 0;
  let failed = 0;
  for (const { slot, photo } of rows) {
    if (!(slot > 0)) continue;
    if (!photo) {
      if (before.has(slot)) drop.push(slot);
      continue;
    }
    const v = createHash("sha256").update(photo.bytes).digest("hex").slice(0, 12);
    const key = `video/roster-photos/${room}/${slot}-${v}.${photo.ext}`;
    if (before.get(slot)?.key === key) {
      saved++;
      continue; // the same picture in the same place
    }
    try {
      await putObject(key, photo.bytes, photo.type, { cacheControl: "private, max-age=31536000, immutable" });
    } catch (e) {
      console.error("[roster-photos] store failed", room, slot, (e as Error).message);
      failed++;
      continue;
    }
    record[String(slot)] = JSON.stringify({ key, type: photo.type, v } satisfies StoredPhoto);
    saved++;
    await indexUpload({
      storage: "r2",
      key,
      type: "roster",
      ownerId,
      eventSlug: room,
      name: `${room} slot ${slot} photo.${photo.ext}`,
      size: photo.bytes.length,
      contentType: photo.type,
      body: photo.bytes,
    });
  }
  if (Object.keys(record).length) await kv.hset(rosterPhotosKey(room), record);
  if (drop.length) await kv.hdel(rosterPhotosKey(room), ...drop.map(String));
  // The pictures replaced or dropped: out of storage, best-effort.
  const gone = [...drop, ...Object.keys(record).map(Number)]
    .map((slot) => before.get(slot))
    .filter((p): p is StoredPhoto => Boolean(p));
  await removeObjects(gone);
  return { saved, failed };
}

async function removeObjects(photos: StoredPhoto[]): Promise<void> {
  for (const p of photos) {
    try {
      await deleteObject(p.key);
      await forgetFile(fileId("r2", p.key));
    } catch (e) {
      console.warn("[roster-photos] remove failed", p.key, (e as Error).message);
    }
  }
}

/** Remove a room's photos (all, or some slots') from storage and from the slots. */
export async function clearRosterPhotos(room: string, slots?: number[]): Promise<number> {
  const all = await listRosterPhotos(room);
  const chosen = slots ? slots.filter((s) => all.has(s)) : [...all.keys()];
  if (!chosen.length) return 0;
  await removeObjects(chosen.map((s) => all.get(s)!));
  await kv.hdel(rosterPhotosKey(room), ...chosen.map(String));
  return chosen.length;
}
