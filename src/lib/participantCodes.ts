import { kv } from "@/lib/kv";
import { SIMULCAST_MAIN } from "@/lib/simulcast";

/**
 * Personal join codes for the participant grid.
 *
 * A code carries a slot, so "Child 17" is named and positioned before anyone
 * arrives. Claiming is a separate NX key rather than a field on the record,
 * because "has this code already got a camera running" has to be atomic — two
 * people pasting the same code must not both go live.
 */

export interface ParticipantCode {
  /** What the participant types, e.g. 4KQ2-17 */
  code: string;
  /** 1-based position on the control-room screen */
  slot: number;
  /** Tile label, e.g. "Child 17" or "EMMANUEL" once a roster is uploaded */
  name: string;
  /** AMS stream id this participant publishes to */
  streamId: string;
  /**
   * Free-form roster columns kept alongside the code so the download
   * round-trip preserves them. Keys are lowercased header names
   * ("country", "condition", "contact"). Old records without this field
   * are handled everywhere as if the meta object were empty.
   */
  meta?: Record<string, string>;
}

/** Codes never outlive the event by much; claims free up on their own. */
const CLAIM_TTL_SECONDS = 12 * 60 * 60;

/** Ambiguous glyphs removed: no O/0, I/1, S/5. */
const ALPHABET = "ABCDEFGHJKLMNPQRTUVWXYZ2346789";

const codesKey = (room: string) => `neo:video:codes:${room}`;
const claimKey = (room: string, code: string) => `neo:video:claim:${room}:${code}`;
const prefixKey = (room: string) => `neo:video:codeprefix:${room}`;
/** Slot → its roster photo (src/lib/rosterPhotos.ts); dropped with the slot or the roster. */
export const rosterPhotosKey = (room: string) => `neo:video:photos:${room}`;

export const roomMainTrack = (room = SIMULCAST_MAIN) => `${room}-room`;
export const participantStreamId = (room: string, slot: number) =>
  `${room}-p${String(slot).padStart(2, "0")}`;

export function normaliseCode(raw: string): string {
  return String(raw ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
}

/** 4KQ2-17 and 4kq217 are the same code. */
function keyForCode(raw: string): string {
  return normaliseCode(raw);
}

function randomChars(length: number): string {
  let out = "";
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < length; i += 1) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

function randomPrefix(): string {
  return randomChars(4);
}

/**
 * Length of the numeric passcode handed to participants. 6 digits
 * gives ~1 M combinations; birthday-paradox collision in a 150-slot
 * room is ~1 %, eliminated by the retry loop in mintCodes. Long
 * enough that brute-forcing over a rate-limited join endpoint is
 * hopeless, short enough that a participant on a mobile keypad can
 * type it without mistakes.
 */
const NUMERIC_CODE_LENGTH = 6;

/**
 * Generate a random numeric passcode. Digits only — the operator's
 * original PASSCODE columns (SEEN_DOXA_2, SEEN_JULY_DAY_2_ZOE)
 * always looked like this (860684, 272794, 574651), and switching
 * to alphanumeric confused people typing them off a mailer.
 */
function randomNumericCode(): string {
  let out = "";
  const bytes = new Uint8Array(NUMERIC_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  for (let i = 0; i < NUMERIC_CODE_LENGTH; i += 1) out += String(bytes[i] % 10);
  return out;
}

/** Kept as a thin re-export for callers that already imported it. */
export function formatCode(_prefix: string, code: string): string {
  return code;
}

/**
 * Mint codes for slots 1..count that don't already have one. Reuses
 * the room's existing prefix so previously issued codes keep working
 * when the list is extended, and skips slots that are already minted
 * so those participants don't have the code changed under them.
 *
 * Suffixes are random (see randomSuffix) — sequential IDs would let
 * a participant holding QAEX-07 guess QAEX-01…QAEX-06 and grab an
 * unclaimed slot.
 */
export async function mintCodes(
  room: string,
  count: number,
): Promise<{ prefix: string; codes: ParticipantCode[] }> {
  const stored = await kv.get<string>(prefixKey(room));
  const prefix = stored ?? randomPrefix();
  if (!stored) await kv.set(prefixKey(room), prefix);

  // Pull existing codes so we can (a) skip slots that already have a
  // code and (b) avoid handing out a code that's already in use in
  // this room.
  const already = await listCodes(room);
  const filledSlots = new Set(already.map((c) => c.slot));
  const usedCodes = new Set(already.map((c) => c.code));

  const codes: ParticipantCode[] = [];
  const record: Record<string, string> = {};

  for (let slot = 1; slot <= count; slot += 1) {
    if (filledSlots.has(slot)) continue;
    let code = randomNumericCode();
    while (usedCodes.has(code)) code = randomNumericCode();
    usedCodes.add(code);
    const entry: ParticipantCode = {
      code,
      slot,
      name: `Child ${slot}`,
      streamId: participantStreamId(room, slot),
    };
    codes.push(entry);
    record[keyForCode(code)] = JSON.stringify(entry);
  }

  if (codes.length) await kv.hset(codesKey(room), record);
  return { prefix, codes };
}

/**
 * Reissue every code in the room with a fresh random suffix. Names,
 * meta, slots, and streamIds are preserved; only the code changes.
 *
 * Anyone still holding an old code loses access immediately — that's
 * the whole point (rotating away from predictable QAEX-01…QAEX-150
 * codes so guessing stops working). Active claims are dropped so the
 * next join is a fresh claim on the new code.
 *
 * The prefix is reused so admins can still recognise which room a
 * code belongs to at a glance.
 */
export async function regenerateCodes(
  room: string,
): Promise<{ regenerated: number }> {
  const existing = await listCodes(room);
  if (!existing.length) return { regenerated: 0 };

  const usedCodes = new Set<string>();
  const record: Record<string, string> = {};
  for (const c of existing) {
    let code = randomNumericCode();
    while (usedCodes.has(code)) code = randomNumericCode();
    usedCodes.add(code);
    const next: ParticipantCode = { ...c, code };
    record[keyForCode(next.code)] = JSON.stringify(next);
  }
  // The whole hash gets replaced — the old codes' hash keys don't
  // match the new ones (each code normalises to a different key), so
  // without a del the old entries would linger and double every slot.
  await kv.del(codesKey(room));
  await kv.hset(codesKey(room), record);

  // Old claim locks are keyed by the old normalised code and would
  // otherwise become undeletable orphans until their TTL expires.
  await deleteMatching(`neo:video:claim:${room}:*`);

  return { regenerated: existing.length };
}

export async function listCodes(room: string): Promise<ParticipantCode[]> {
  const all = await kv.hgetall<Record<string, ParticipantCode | string>>(codesKey(room));
  if (!all) return [];
  return Object.values(all)
    .map((v) => (typeof v === "string" ? (JSON.parse(v) as ParticipantCode) : v))
    .sort((a, b) => a.slot - b.slot);
}

/**
 * Apply an uploaded roster: rename existing codes to the roster's names
 * and attach any extra columns as meta. If the roster references slots
 * beyond what's currently minted, the missing codes are minted first so
 * the room grows to fit.
 *
 * Slots not covered by the roster keep their previous name — an admin
 * uploading a partial roster (say, only slots 1..30 of a 50-slot room)
 * shouldn't blank out the last 20 tiles. If they want a smaller room
 * they can delete and recreate.
 */
export async function applyRoster(
  room: string,
  rows: { slot: number; name: string; meta?: Record<string, string> }[],
  opts?: { append?: boolean },
): Promise<{
  updated: number;
  created: number;
  /** Lowest slot this upload wrote to (0 when nothing named landed). */
  slotStart: number;
  /** Highest slot this upload wrote to (0 when nothing named landed). */
  slotEnd: number;
  /** The slot each row landed in, in the order given (0 for a row that did not). */
  slots: number[];
}> {
  const existing = await listCodes(room);
  const bySlot = new Map(existing.map((c) => [c.slot, c]));

  // Append mode: ignore whatever S/N the incoming xlsx says, and place
  // the new rows immediately after the last CUSTOMISED slot. A slot is
  // "customised" when its name has been renamed away from the default
  // "Child N" or it carries roster meta — so uploading the very first
  // xlsx into a fresh room still starts at slot 1 (nothing customised
  // yet), while a second upload lands after the first upload's block.
  const isDefault = (c: ParticipantCode) =>
    c.name === `Child ${c.slot}` && (!c.meta || Object.keys(c.meta).length === 0);
  if (opts?.append) {
    let lastCustom = 0;
    for (const c of existing) if (!isDefault(c)) lastCustom = Math.max(lastCustom, c.slot);
    rows = rows.map((r, i) => ({ ...r, slot: lastCustom + i + 1 }));
  }

  const maxSlot = rows.reduce(
    (m, r) => Math.max(m, r.slot),
    existing.length ? existing[existing.length - 1].slot : 0,
  );
  let created = 0;
  if (maxSlot > existing.length) {
    await mintCodes(room, maxSlot);
    created = maxSlot - existing.length;
    const refreshed = await listCodes(room);
    refreshed.forEach((c) => bySlot.set(c.slot, c));
  }

  const record: Record<string, string> = {};
  let updated = 0;
  let slotStart = Number.POSITIVE_INFINITY;
  let slotEnd = 0;
  const slots: number[] = [];
  for (const r of rows) {
    slots.push(0);
    const cur = bySlot.get(r.slot);
    if (!cur) continue;
    const name = r.name.trim();
    if (!name) continue;
    slots[slots.length - 1] = r.slot;
    const next: ParticipantCode = {
      ...cur,
      name,
      meta: r.meta && Object.keys(r.meta).length ? r.meta : cur.meta,
    };
    record[keyForCode(cur.code)] = JSON.stringify(next);
    updated += 1;
    if (r.slot < slotStart) slotStart = r.slot;
    if (r.slot > slotEnd) slotEnd = r.slot;
  }
  if (Object.keys(record).length) await kv.hset(codesKey(room), record);

  return {
    updated,
    created,
    slotStart: Number.isFinite(slotStart) ? slotStart : 0,
    slotEnd,
    slots,
  };
}

/**
 * Edit one participant after upload. Admins use this to fix roster
 * typos — a misspelled name, a wrong condition — without re-uploading
 * the whole spreadsheet.
 *
 * `meta` merges: keys with an empty string value are DELETED (so an
 * admin can clear a stale column), other values overwrite. `name`
 * replaces when non-empty; an empty string is treated as "leave alone"
 * because the tile has to show something.
 *
 * Returns the updated record, or null when the slot doesn't exist.
 */
export async function updateParticipant(
  room: string,
  slot: number,
  patch: { name?: string; meta?: Record<string, string> },
): Promise<ParticipantCode | null> {
  const existing = await listCodes(room);
  const cur = existing.find((c) => c.slot === slot);
  if (!cur) return null;

  let name = cur.name;
  if (typeof patch.name === "string") {
    const trimmed = patch.name.trim();
    if (trimmed) name = trimmed;
  }

  let meta = cur.meta;
  if (patch.meta) {
    const next: Record<string, string> = { ...(cur.meta ?? {}) };
    for (const [k, v] of Object.entries(patch.meta)) {
      const key = k.toLowerCase().trim();
      if (!key) continue;
      const val = String(v ?? "").trim();
      if (val) next[key] = val;
      else delete next[key];
    }
    meta = Object.keys(next).length ? next : undefined;
  }

  const nextEntry: ParticipantCode = { ...cur, name, meta };
  await kv.hset(codesKey(room), {
    [keyForCode(cur.code)]: JSON.stringify(nextEntry),
  });
  return nextEntry;
}

/**
 * Add one participant by hand — a name, and any roster columns — the
 * way an append-mode upload adds a row: into the slot after the last
 * customised one (renamed from "Child N", or carrying meta). That slot's
 * unused default code is taken over when one is there; otherwise a code
 * is minted for that one slot.
 *
 * Unlike applyRoster, it mints only that slot, so a slot deleted earlier
 * (a gap) is not brought back as an empty "Child N" tile.
 *
 * Returns the new record, or null for an empty name.
 */
export async function addParticipant(
  room: string,
  input: { name: string; meta?: Record<string, string> },
): Promise<ParticipantCode | null> {
  const name = (input.name ?? "").trim();
  if (!name) return null;
  const meta: Record<string, string> = {};
  for (const [k, v] of Object.entries(input.meta ?? {})) {
    const key = k.toLowerCase().trim();
    const val = String(v ?? "").trim();
    if (key && val) meta[key] = val;
  }

  const existing = await listCodes(room);
  const isDefault = (c: ParticipantCode) =>
    c.name === `Child ${c.slot}` && (!c.meta || Object.keys(c.meta).length === 0);
  let lastCustom = 0;
  for (const c of existing) if (!isDefault(c)) lastCustom = Math.max(lastCustom, c.slot);
  const slot = lastCustom + 1;

  const reused = existing.find((c) => c.slot === slot);
  let code: string;
  if (reused) {
    code = reused.code;
  } else {
    if (!(await kv.get<string>(prefixKey(room)))) await kv.set(prefixKey(room), randomPrefix());
    const used = new Set(existing.map((c) => c.code));
    code = randomNumericCode();
    while (used.has(code)) code = randomNumericCode();
  }

  const entry: ParticipantCode = {
    code,
    slot,
    name,
    streamId: reused?.streamId ?? participantStreamId(room, slot),
    ...(Object.keys(meta).length ? { meta } : {}),
  };
  await kv.hset(codesKey(room), { [keyForCode(code)]: JSON.stringify(entry) });
  return entry;
}

/**
 * Remove one participant from the roster entirely — the code stops
 * working immediately, the tile disappears, and any active claim on
 * that code is released. If the deleted slot was the last one, the
 * room shrinks; otherwise the slot number becomes a gap.
 *
 * Returns whether the slot existed. Idempotent — deleting a missing
 * slot is not an error.
 */
export async function deleteParticipant(
  room: string,
  slot: number,
): Promise<{ deleted: boolean }> {
  const existing = await listCodes(room);
  const cur = existing.find((c) => c.slot === slot);
  if (!cur) return { deleted: false };
  const key = keyForCode(cur.code);
  await kv.hdel(codesKey(room), key);
  await kv.del(claimKey(room, key));
  await kv.hdel(rosterPhotosKey(room), String(slot));
  return { deleted: true };
}

/**
 * Reset every slot's name back to "Child N" and clear all meta,
 * without touching the codes themselves. Participants who already
 * have their code keep the same one; only the boards go back to
 * unlabeled tiles. Also drops the stored xlsx template so a
 * subsequent download reflects the reset state instead of overlaying
 * the previous upload's layout onto the blanked names.
 */
export async function resetRosterMeta(room: string): Promise<{ reset: number }> {
  const existing = await listCodes(room);
  if (!existing.length) return { reset: 0 };
  const record: Record<string, string> = {};
  for (const c of existing) {
    const next: ParticipantCode = {
      code: c.code,
      slot: c.slot,
      name: `Child ${c.slot}`,
      streamId: c.streamId,
    };
    record[keyForCode(c.code)] = JSON.stringify(next);
  }
  await kv.hset(codesKey(room), record);
  await kv.del(`neo:video:rosterfile:${room}`);
  await kv.del(rosterPhotosKey(room));
  return { reset: existing.length };
}

/**
 * Wipe every trace of this room's roster and broadcast state — codes,
 * code prefix, featured pointer, preview pointer, per-screen layouts,
 * all claim locks, stored xlsx template, and any queues on the room.
 * The room's registry entry is NOT touched; the slug still exists,
 * and the next upload starts from a clean slate (new code prefix, new
 * codes minted).
 *
 * Uses scan-and-delete for pattern-shaped keys (layouts, claims,
 * queues) to catch every screen number and every claim without
 * enumerating them by hand.
 */
export async function wipeRoom(room: string): Promise<void> {
  await Promise.all([
    kv.del(codesKey(room)),
    kv.del(prefixKey(room)),
    kv.del(`neo:video:featured:${room}`),
    kv.del(`neo:video:preview:${room}`),
    kv.del(`neo:video:rosterfile:${room}`),
    kv.del(`neo:video:rosterbatches:${room}`),
    kv.del(rosterPhotosKey(room)),
  ]);
  const patterns = [
    `neo:video:layout:${room}:*`,
    `neo:video:claim:${room}:*`,
    `neo:video:signout:${room}:*`,
    `neo:video:queues:${room}:*`,
    `neo:video:rosterbatch:${room}:*`,
  ];
  for (const pattern of patterns) await deleteMatching(pattern);
}

/**
 * Delete every key matching a glob. Walks the keyspace with SCAN: the
 * live database refuses KEYS outright ("total number of keys is too
 * large"), which made room delete and code regeneration fail half-done.
 */
async function deleteMatching(match: string): Promise<void> {
  let cursor: string | number = 0;
  do {
    const [next, keys] = (await kv.scan(cursor, { match, count: 1000 })) as [string | number, string[]];
    if (keys.length) await kv.del(...(keys as [string, ...string[]]));
    cursor = next;
  } while (String(cursor) !== "0");
}

export async function lookupCode(room: string, raw: string): Promise<ParticipantCode | null> {
  const key = keyForCode(raw);
  if (!key) return null;
  const v = await kv.hget<ParticipantCode | string>(codesKey(room), key);
  if (!v) return null;
  return typeof v === "string" ? (JSON.parse(v) as ParticipantCode) : v;
}

export type ClaimResult =
  | {
      ok: true;
      entry: ParticipantCode;
      rejoined: boolean;
      /** How the code was got: a free code, this device's own, or taken
       *  over from another device whose slot was not live. */
      how: "new" | "rejoined" | "took_over";
      /** The device that held it before a takeover. */
      previousHolder?: string;
    }
  | { ok: false; reason: "unknown_code" }
  | { ok: false; reason: "in_use"; entry: ParticipantCode; holder: string };

/**
 * Claims a code for one device. The same device may re-claim its own code
 * freely — participants reload, lose wifi and come back, and being locked out
 * of your own slot mid-event is worse than the sharing it would prevent.
 *
 * Another device's claim only stands while that slot is live (`isLive`, the
 * slot's stream on AMS). A claim outlives its device — a closed tab, the
 * link opened in WhatsApp then in Chrome, a phone swapped for a laptop —
 * and held the person's own code away from them for 12 hours. When nothing
 * is sending on the slot, the new device takes the code over.
 */
export async function claimCode(
  room: string,
  raw: string,
  deviceId: string,
  isLive: (streamId: string) => Promise<boolean>,
): Promise<ClaimResult> {
  const entry = await lookupCode(room, raw);
  if (!entry) return { ok: false, reason: "unknown_code" };

  const key = claimKey(room, keyForCode(raw));
  const won = await kv.set(key, deviceId, { nx: true, ex: CLAIM_TTL_SECONDS });
  if (won) return { ok: true, entry, rejoined: false, how: "new" };

  const holder = await kv.get<string>(key);
  if (holder && holder === deviceId) {
    await kv.expire(key, CLAIM_TTL_SECONDS);
    return { ok: true, entry, rejoined: true, how: "rejoined" };
  }
  if (!holder) {
    // The lock expired between the two reads.
    await kv.set(key, deviceId, { ex: CLAIM_TTL_SECONDS });
    return { ok: true, entry, rejoined: false, how: "new" };
  }
  if (await isLive(entry.streamId)) return { ok: false, reason: "in_use", entry, holder };
  await kv.set(key, deviceId, { ex: CLAIM_TTL_SECONDS });
  return { ok: true, entry, rejoined: false, how: "took_over", previousHolder: holder };
}

/** Staff override, and the participant's own "leave" action. */
/** The device currently holding this code, if any. */
export async function codeHolder(room: string, raw: string): Promise<string | null> {
  const key = keyForCode(raw);
  if (!key) return null;
  return (await kv.get<string>(claimKey(room, key))) ?? null;
}

export async function releaseCode(room: string, raw: string): Promise<void> {
  await kv.del(claimKey(room, keyForCode(raw)));
}

/*
 * Join sessions. Freeing a code at the server is not enough to sign someone
 * out: their page keeps its camera and reconnects to AMS on its own. Each
 * successful join gets a session token; the page checks it every few
 * seconds and stops when it was signed out or the code moved to another
 * device. The token is unguessable, so the check needs no rate limit and
 * tells a stranger nothing about any code.
 */
const sessionKey = (token: string) => `neo:video:session:${token}`;
const signOutKey = (room: string, code: string) => `neo:video:signout:${room}:${code}`;

interface JoinSession {
  room: string;
  code: string; // the normalised code key, as in claimKey
  deviceId: string;
  at: number;
}

export async function createJoinSession(room: string, raw: string, deviceId: string): Promise<string> {
  const token = crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
  const s: JoinSession = { room, code: keyForCode(raw), deviceId, at: Date.now() };
  await kv.set(sessionKey(token), JSON.stringify(s), { ex: CLAIM_TTL_SECONDS });
  return token;
}

export type SessionCheck =
  | { keep: true }
  | { keep: false; reason: "signed_out" | "elsewhere"; room: string; slot: number | null };

/**
 * Whether the page holding this session should keep its slot. An unknown
 * or expired session keeps it — stopping a live camera on a missing record
 * would be worse than the 12-hour expiry it guards against.
 */
export async function checkJoinSession(token: string): Promise<SessionCheck> {
  if (!/^[a-f0-9]{64}$/.test(token)) return { keep: true };
  const raw = await kv.get<JoinSession | string>(sessionKey(token));
  if (!raw) return { keep: true };
  const s = typeof raw === "string" ? (JSON.parse(raw) as JoinSession) : raw;
  const slotOf = async () => (await lookupCode(s.room, s.code))?.slot ?? null;

  const out = await kv.get<number | string>(signOutKey(s.room, s.code));
  if (out && Number(out) >= s.at) {
    return { keep: false, reason: "signed_out", room: s.room, slot: await slotOf() };
  }
  const holder = await kv.get<string>(claimKey(s.room, s.code));
  if (holder && holder !== s.deviceId) {
    return { keep: false, reason: "elsewhere", room: s.room, slot: await slotOf() };
  }
  return { keep: true };
}

/**
 * A moderator signs a participant out: the code is freed and every page
 * that joined with it before now is told to stop. Signing in again with
 * the code works straight away.
 */
/**
 * Codes signed out by a moderator that nobody has joined with since. A
 * page from before join sessions never checks, and its camera reconnects
 * on its own: the boards treat these slots as signed out, not live, and
 * stop the stream again (see the room route).
 */
export async function signedOutCodes(room: string, entries: ParticipantCode[], claimed: Set<string>): Promise<Set<string>> {
  const marks = await Promise.all(
    entries.map((e) => (claimed.has(e.code) ? null : kv.get(signOutKey(room, keyForCode(e.code))))),
  );
  const out = new Set<string>();
  entries.forEach((e, i) => {
    if (marks[i]) out.add(e.code);
  });
  return out;
}

export async function signOutCode(room: string, raw: string): Promise<void> {
  const code = keyForCode(raw);
  await kv.set(signOutKey(room, code), Date.now(), { ex: CLAIM_TTL_SECONDS });
  await kv.del(claimKey(room, code));
}

export async function claimedCodes(room: string): Promise<Set<string>> {
  const entries = await listCodes(room);
  if (!entries.length) return new Set();
  const holders = await Promise.all(
    entries.map((e) => kv.get<string>(claimKey(room, keyForCode(e.code)))),
  );
  const out = new Set<string>();
  entries.forEach((e, i) => {
    if (holders[i]) out.add(e.code);
  });
  return out;
}
