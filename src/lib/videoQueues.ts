import { kv } from "@/lib/kv";

/**
 * Named queues of participants staged for air.
 *
 * A queue is an ordered list of streamIds. The producer stages who is coming
 * up next; the top entry takes one click to go on air. Queues are stored
 * alongside layouts in KV so they survive reloads and stay shared between
 * operators — a queue is not per-operator.
 *
 * Kept as a hash keyed by slug rather than one KV entry per queue, so
 * listing them for the index page is a single HGETALL.
 */

export interface Queue {
  slug: string;
  name: string;
  order: string[];
  /** Left over from when auto-add was a switch; ignored. Every queue now
   *  adds people to its end as they go live. */
  auto?: boolean;
  /** Everyone who has ever been in this queue. Auto-add skips them, so
   *  someone removed or taken to air is not put straight back. */
  seen?: string[];
  /** When each auto-added entry was added (ms), so a save from a page
   *  that has not seen it yet does not drop it. */
  addedAt?: Record<string, number>;
  /** Entries seen live while in the queue (value: first seen, ms). Only
   *  they are taken out for going off air; someone staged by hand who
   *  has not gone live yet stays. */
  liveAt?: Record<string, number>;
  /** When an entry that had been live was first seen off air (ms). */
  offSince?: Record<string, number>;
  /** Taken out for being off air (value: when, ms). Unlike someone removed
   *  by hand or taken to air, they join the end again when live. */
  away?: Record<string, number>;
}

/** Off air this long (ms), and someone who was live leaves the queue. */
export const OFF_AIR_DROP_MS = 60_000;

const queuesKey = (room: string) => `neo:video:queues:${room}`;

/** Slug shape: 1-32 chars, lowercase alphanumerics and dashes only. */
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

/**
 * Slugs that collide with existing paths under /video/room/. A queue
 * with slug "moderate" (or any of these) would be shadowed by the
 * static route of the same name once we expose queues at
 * /video/room/<slug>, so the API refuses them at create time. Keep
 * this in sync with the folder names under src/app/video/room/.
 */
export const RESERVED_QUEUE_SLUGS = new Set([
  "moderate",
  "cameras",
  "names",
  "queue",
  "queues",
  "roster",
]);

export function normaliseSlug(raw: string): string {
  return String(raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 32);
}

export function isValidSlug(s: string): boolean {
  return SLUG_RE.test(s) && !RESERVED_QUEUE_SLUGS.has(s);
}

function parse(val: Queue | string | null | undefined, slug: string): Queue | null {
  if (!val) return null;
  const q = typeof val === "string" ? (JSON.parse(val) as Queue) : val;
  return {
    slug,
    name: q.name,
    order: Array.isArray(q.order) ? q.order : [],
    seen: Array.isArray(q.seen) ? q.seen : [],
    addedAt: q.addedAt && typeof q.addedAt === "object" ? q.addedAt : {},
    liveAt: q.liveAt && typeof q.liveAt === "object" ? q.liveAt : {},
    offSince: q.offSince && typeof q.offSince === "object" ? q.offSince : {},
    away: q.away && typeof q.away === "object" ? q.away : {},
  };
}

export async function listQueues(room: string): Promise<Queue[]> {
  const all = await kv.hgetall<Record<string, Queue | string>>(queuesKey(room));
  if (!all) return [];
  const out: Queue[] = [];
  for (const [slug, val] of Object.entries(all)) {
    const q = parse(val, slug);
    if (q) out.push(q);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getQueue(room: string, slug: string): Promise<Queue | null> {
  const val = await kv.hget<Queue | string>(queuesKey(room), slug);
  return parse(val, slug);
}

export async function createQueue(room: string, slug: string, name: string): Promise<Queue> {
  const q: Queue = { slug, name, order: [], seen: [], addedAt: {}, liveAt: {}, offSince: {}, away: {} };
  await kv.hset(queuesKey(room), { [slug]: JSON.stringify(q) });
  return q;
}

export async function updateQueue(
  room: string,
  slug: string,
  patch: { name?: string; order?: string[]; since?: number },
): Promise<Queue | null> {
  const existing = await getQueue(room, slug);
  if (!existing) return null;
  let order = patch.order ?? existing.order;
  const addedAt = { ...(existing.addedAt ?? {}) };
  if (patch.order && typeof patch.since === "number") {
    // Entries auto-added after the page making this save last loaded the
    // queue are not in its list; keep them rather than drop them.
    const sent = new Set(patch.order);
    const unseen = existing.order.filter((sid) => !sent.has(sid) && (addedAt[sid] ?? 0) > patch.since!);
    // Likewise, people taken out for going off air after that page loaded
    // are still in its list; leave them out rather than put them back.
    const away = existing.away ?? {};
    order = [...patch.order.filter((sid) => !((away[sid] ?? 0) > patch.since!)), ...unseen];
  }
  const seen = Array.from(new Set([...(existing.seen ?? []), ...existing.order, ...order]));
  const inOrder = new Set(order);
  for (const sid of Object.keys(addedAt)) if (!inOrder.has(sid)) delete addedAt[sid];
  const liveAt = keep(existing.liveAt, inOrder);
  const offSince = keep(existing.offSince, inOrder);
  // Someone put back by hand is in the queue again, not away.
  const away = { ...(existing.away ?? {}) };
  for (const sid of order) delete away[sid];
  const next: Queue = {
    slug,
    name: patch.name ?? existing.name,
    order,
    seen,
    addedAt,
    liveAt,
    offSince,
    away,
  };
  await kv.hset(queuesKey(room), { [slug]: JSON.stringify(next) });
  return next;
}

function keep(rec: Record<string, number> | undefined, ids: Set<string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [sid, t] of Object.entries(rec ?? {})) if (ids.has(sid)) out[sid] = t;
  return out;
}

/**
 * Keep a queue in step with who is live, for every queue:
 * - someone who was live while in the queue and has been off air for
 *   OFF_AIR_DROP_MS leaves it;
 * - everyone live (given in slot order) who has never been in the queue,
 *   or left it for being off air, joins its end.
 * Someone removed by hand or taken to air is not put back. `live` null
 * means the media server did not answer: nothing changes. Writes only
 * when something changed.
 */
export async function syncQueueWithLive(
  room: string,
  q: Queue,
  live: string[] | null,
  now = Date.now(),
): Promise<Queue> {
  if (!live) return q;
  const isLive = new Set(live);
  const liveAt = { ...(q.liveAt ?? {}) };
  const offSince = { ...(q.offSince ?? {}) };
  const away = { ...(q.away ?? {}) };
  const addedAt = { ...(q.addedAt ?? {}) };
  let changed = false;

  const order: string[] = [];
  for (const sid of q.order) {
    if (isLive.has(sid)) {
      if (liveAt[sid] === undefined) {
        liveAt[sid] = now;
        changed = true;
      }
      if (offSince[sid] !== undefined) {
        delete offSince[sid];
        changed = true;
      }
      order.push(sid);
      continue;
    }
    // Staged by hand and not live yet: stays until they have been live.
    // Someone the queue added itself was live then (addedAt), including
    // those added before liveAt was kept.
    if (liveAt[sid] === undefined && addedAt[sid] === undefined) {
      order.push(sid);
      continue;
    }
    if (offSince[sid] === undefined) {
      offSince[sid] = now;
      changed = true;
      order.push(sid);
    } else if (now - offSince[sid] < OFF_AIR_DROP_MS) {
      order.push(sid);
    } else {
      away[sid] = now;
      delete offSince[sid];
      delete liveAt[sid];
      delete addedAt[sid];
      changed = true;
    }
  }

  const seen = new Set([...(q.seen ?? []), ...q.order]);
  const inOrder = new Set(order);
  const fresh = live.filter((sid) => !inOrder.has(sid) && (!seen.has(sid) || away[sid] !== undefined));
  for (const sid of fresh) {
    order.push(sid);
    seen.add(sid);
    addedAt[sid] = now;
    liveAt[sid] = now;
    delete away[sid];
    changed = true;
  }

  if (!changed) return q;
  const next: Queue = { ...q, order, seen: [...seen], addedAt, liveAt, offSince, away };
  await kv.hset(queuesKey(room), { [q.slug]: JSON.stringify(next) });
  return next;
}

/** What a page needs: the bookkeeping fields stay on the server. */
export function publicQueue(q: Queue) {
  return { slug: q.slug, name: q.name, order: q.order };
}

export async function deleteQueue(room: string, slug: string): Promise<void> {
  await kv.hdel(queuesKey(room), slug);
}
