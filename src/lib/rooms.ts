import { kv } from "@/lib/kv";
import { SIMULCAST_MAIN } from "@/lib/simulcast";
import { listCodes, mintCodes, wipeRoom } from "@/lib/participantCodes";
import { ensureRoomBroadcasts } from "@/lib/amsMainTrack";

/**
 * Registry of video rooms.
 *
 * A "room" is one event's worth of participant slots, codes, layouts,
 * featured pointer, preview pointer, queues — everything downstream is
 * keyed by room slug. This registry exists so a producer can create a
 * second event without editing env vars, and so the /video/rooms list
 * has something to show.
 *
 * The default room from SIMULCAST_MAIN (usually "neoconf") predates this
 * registry: it has codes but never had a registry entry. To avoid it
 * disappearing from the list, listRooms and getRoom both synthesise an
 * entry for it when codes exist but no registry record does.
 */

export interface Room {
  slug: string;
  name: string;
  slotCount: number;
  createdAt: number;
}

const roomsKey = () => "neo:video:rooms";

/** Same shape as queue slugs: lowercase alphanumerics + dashes, 1-32 chars. */
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export function normaliseSlug(raw: string): string {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
}

export function isValidSlug(s: string): boolean {
  return SLUG_RE.test(s);
}

function parse(val: Room | string | null | undefined, slug: string): Room | null {
  if (!val) return null;
  const r = typeof val === "string" ? (JSON.parse(val) as Room) : val;
  return {
    slug,
    name: r.name,
    slotCount: r.slotCount,
    createdAt: r.createdAt ?? 0,
  };
}

async function synthDefault(): Promise<Room | null> {
  const codes = await listCodes(SIMULCAST_MAIN);
  if (codes.length === 0) return null;
  return {
    slug: SIMULCAST_MAIN,
    name: SIMULCAST_MAIN,
    slotCount: codes.length,
    createdAt: 0,
  };
}

export async function listRooms(): Promise<Room[]> {
  const all = await kv.hgetall<Record<string, Room | string>>(roomsKey());
  const rooms: Room[] = [];
  if (all) {
    for (const [slug, val] of Object.entries(all)) {
      const r = parse(val, slug);
      if (r) rooms.push(r);
    }
  }
  if (!rooms.some((r) => r.slug === SIMULCAST_MAIN)) {
    const def = await synthDefault();
    if (def) rooms.push(def);
  }
  return rooms.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getRoom(slug: string): Promise<Room | null> {
  const val = await kv.hget<Room | string>(roomsKey(), slug);
  const r = parse(val, slug);
  if (r) return r;
  if (slug === SIMULCAST_MAIN) return synthDefault();
  return null;
}

/**
 * Provision a new room. Mints participant codes as part of the same call
 * because a room without codes is useless — no one can join.
 */
export async function createRoom(
  slug: string,
  name: string,
  slotCount: number,
): Promise<Room> {
  const room: Room = { slug, name, slotCount, createdAt: Date.now() };
  await kv.hset(roomsKey(), { [slug]: JSON.stringify(room) });
  await mintCodes(slug, slotCount);
  // Pre-create the AMS broadcast objects the room needs: the
  // `<slug>-room` multi-track wrapper AND the `<slug>-video` subtrack
  // wired as its child. Missing either is a class of bug we've hit
  // twice — the wrapper gap gave us a black dashboard mid-event on
  // 2026-09-10, and the missing subtrack made the recording toggle
  // fail with "No stream for this id: <slug>-video". The /status and
  // /recording routes also self-heal if AMS ever GCs them, but
  // pre-creating means the very first broadcast just works.
  await ensureRoomBroadcasts(slug, name);
  return room;
}

/**
 * Delete a room: its codes, claims, layouts, queues and roster go first
 * (wipeRoom), then its registry entry, so the slug is free to use again.
 * The default room (SIMULCAST_MAIN) is never deleted: the hub and boards
 * fall back to it when no room is named. Returns false when there was no
 * such room.
 */
export async function deleteRoom(slug: string): Promise<boolean> {
  if (slug === SIMULCAST_MAIN) throw new Error("The default room can't be deleted.");
  if (!(await getRoom(slug))) return false;
  await wipeRoom(slug);
  await kv.hdel(roomsKey(), slug);
  return true;
}
