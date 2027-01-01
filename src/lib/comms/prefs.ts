// src/lib/comms/prefs.ts
//
// What each person agreed to hear about, per category and channel.
//
//   neo:comms:prefs:<uid>   JSON  { [category]: { email, inApp, push }, updatedAt, updatedVia }
//
// Only these categories can be turned off. Transactional email (meeting
// invitations, changes, sign-in and security notices, receipts) and
// service notices an administrator marks as such are not in the list, so
// nothing here can stop them.
//
// "Greetings" (a card at Christmas) goes by email and KingsChat only. Until
// someone sets it, it follows what they already said about announcements:
// announcements off by email means no greeting by email, and every
// announcement channel off means none on KingsChat either.
//
// Every announcement email carries an unsubscribe link with a signed token
// (no sign-in needed): HMAC over the user id and category, keyed from
// COMMS_SIGNING_KEY, else CLERK_SECRET_KEY.

import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { kv } from "@/lib/kv";
import { BRAND } from "@/lib/brand";

export const PREF_CATEGORIES = [
  { key: "announcements", label: "Announcements", description: `News about ${BRAND.name}: events, changes to the service, planned maintenance.` },
  { key: "product", label: "Product updates", description: "New features and tips for getting more out of your meetings." },
  { key: "reminders", label: "Usage reminders", description: "When you are close to your plan's meeting or recording allowance." },
  { key: "greetings", label: "Greetings", description: `An occasional card from ${BRAND.name}, such as at Christmas or New Year. Always optional.` },
] as const;

export type PrefCategory = (typeof PREF_CATEGORIES)[number]["key"];
export const PREF_CHANNELS = ["email", "inApp", "push"] as const;
export type PrefChannel = (typeof PREF_CHANNELS)[number];

/** `kingschat` is only used by greetings. */
export type ChannelPrefs = Record<PrefChannel, boolean> & { kingschat?: boolean };
/** The channels a category can use, where that is not all three. */
export const CATEGORY_CHANNELS: Partial<Record<PrefCategory, ReadonlyArray<PrefChannel | "kingschat">>> = { greetings: ["email", "kingschat"] };
export interface Prefs {
  categories: Record<PrefCategory, ChannelPrefs>;
  updatedAt: number | null;
  updatedVia: "settings" | "unsubscribe_link" | "complaint" | "admin" | null;
}

export function isPrefCategory(v: unknown): v is PrefCategory {
  return typeof v === "string" && PREF_CATEGORIES.some((c) => c.key === v);
}

const key = (uid: string) => `neo:comms:prefs:${uid}`;

export function defaultPrefs(): Prefs {
  const on: ChannelPrefs = { email: true, inApp: true, push: true };
  return {
    categories: { announcements: { ...on }, product: { ...on }, reminders: { ...on }, greetings: { email: true, inApp: false, push: false, kingschat: true } },
    updatedAt: null,
    updatedVia: null,
  };
}

function normalise(raw: unknown): Prefs {
  const base = defaultPrefs();
  let o: unknown = raw;
  if (typeof raw === "string") {
    try {
      o = JSON.parse(raw);
    } catch {
      return base;
    }
  }
  if (!o || typeof o !== "object") return base;
  const r = o as Partial<Prefs>;
  for (const c of PREF_CATEGORIES) {
    if (c.key === "greetings") continue;
    const v = r.categories?.[c.key];
    if (!v) continue;
    for (const ch of PREF_CHANNELS) if (typeof v[ch] === "boolean") base.categories[c.key][ch] = v[ch];
  }
  const greet = r.categories?.greetings;
  const news = base.categories.announcements;
  base.categories.greetings.email = typeof greet?.email === "boolean" ? greet.email : news.email;
  base.categories.greetings.kingschat = typeof greet?.kingschat === "boolean" ? greet.kingschat : news.email || news.inApp || news.push;
  base.updatedAt = typeof r.updatedAt === "number" ? r.updatedAt : null;
  base.updatedVia = r.updatedVia ?? null;
  return base;
}

export async function getPrefs(uid: string): Promise<Prefs> {
  if (!uid) return defaultPrefs();
  return normalise(await kv.get(key(uid)));
}

/** Many people's choices in one read, in the order asked. */
export async function getPrefsMany(uids: string[]): Promise<Prefs[]> {
  if (!uids.length) return [];
  const rows = (await kv.mget(...uids.map(key))) as unknown[];
  return uids.map((_, i) => normalise(rows[i]));
}

/** What someone has said about greetings themselves; nothing if they never have. */
function ownGreetings(raw: unknown): Partial<ChannelPrefs> {
  try {
    const o = (typeof raw === "string" ? JSON.parse(raw) : raw) as Partial<Prefs> | null;
    return o?.categories?.greetings ?? {};
  } catch {
    return {};
  }
}

/** Apply a partial change ({ announcements: { email: false } }) and return the result. */
export async function updatePrefs(uid: string, patch: unknown, via: NonNullable<Prefs["updatedVia"]>): Promise<{ before: Prefs; after: Prefs }> {
  const raw = await kv.get(key(uid));
  const before = normalise(raw);
  const greet: Partial<ChannelPrefs> = { ...ownGreetings(raw) };
  const after: Prefs = JSON.parse(JSON.stringify(before));
  if (patch && typeof patch === "object") {
    for (const [cat, chans] of Object.entries(patch as Record<string, unknown>)) {
      if (!isPrefCategory(cat) || !chans || typeof chans !== "object") continue;
      for (const ch of PREF_CHANNELS) {
        const v = (chans as Record<string, unknown>)[ch];
        if (typeof v === "boolean" && (CATEGORY_CHANNELS[cat]?.includes(ch) ?? true)) after.categories[cat][ch] = v;
      }
      if (cat === "greetings") {
        const c = chans as Record<string, unknown>;
        if (typeof c.email === "boolean") greet.email = c.email;
        if (typeof c.kingschat === "boolean") greet.kingschat = c.kingschat;
      }
    }
  }
  after.updatedAt = Date.now();
  after.updatedVia = via;
  // Only what they chose about greetings is stored, so the rest keeps
  // following their choice about announcements.
  const stored = { ...after, categories: { ...after.categories, greetings: greet } };
  await kv.set(key(uid), JSON.stringify(stored));
  return { before, after: normalise(stored) };
}

/**
 * Whether `uid` takes messages of `category` on `channel`. A category of
 * null is transactional or a service notice: always yes.
 */
export function allows(p: Prefs, category: PrefCategory | null, channel: PrefChannel): boolean {
  if (category == null) return true;
  return p.categories[category][channel];
}

/* ----------------------------- unsubscribe ----------------------------- */

function signingKey(): Buffer {
  const s = process.env.COMMS_SIGNING_KEY || process.env.CLERK_SECRET_KEY;
  if (!s) throw new Error("COMMS_SIGNING_KEY or CLERK_SECRET_KEY must be set to sign unsubscribe links");
  return Buffer.from(hkdfSync("sha256", s, "neo-comms", "unsubscribe", 32));
}

function mac(uid: string, category: string): string {
  return createHmac("sha256", signingKey()).update(`${uid}\n${category}`).digest("base64url").slice(0, 32);
}

/** A token that unsubscribes `uid` from `category` emails. It does not expire. */
export function unsubscribeToken(uid: string, category: PrefCategory): string {
  return `${Buffer.from(uid).toString("base64url")}.${category}.${mac(uid, category)}`;
}

export function readUnsubscribeToken(token: string | null | undefined): { uid: string; category: PrefCategory } | null {
  if (!token || token.length > 400) return null;
  const [u, category, sig] = token.split(".");
  if (!u || !sig || !isPrefCategory(category)) return null;
  const uid = Buffer.from(u, "base64url").toString("utf8");
  if (!/^[\w-]{1,100}$/.test(uid)) return null;
  const want = Buffer.from(mac(uid, category));
  const got = Buffer.from(sig);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  return { uid, category };
}

export function unsubscribeUrl(origin: string, uid: string, category: PrefCategory): string {
  return `${origin.replace(/\/+$/, "")}/unsubscribe?t=${encodeURIComponent(unsubscribeToken(uid, category))}`;
}

/** The one-click address mail clients POST to (RFC 8058). */
export function oneClickUrl(origin: string, uid: string, category: PrefCategory): string {
  return `${origin.replace(/\/+$/, "")}/api/comms/unsubscribe?t=${encodeURIComponent(unsubscribeToken(uid, category))}`;
}
