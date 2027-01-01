// Christmas cards: the parts every Neo app shares, with no database, network
// or framework in them. The same file is copied into each app (separate
// repositories), so keep app-specific code out of it.
//
//   who      resolveName()     which saved name is fit to print
//   what     personalize(), kingsChatMessage(), emailContent()
//   whether  channelPlan()     why an account does or does not get a channel
//   once     deliveryKey()     one per environment + app + year + account + channel
//   when     sendWindow(), checkSchedule()   25 December, Africa/Lagos
//   then     classifyEmail(), classifyKc(), retryDelayMs()
//   card     cardToken(), tokenDigest()

import { createHash, createHmac } from "node:crypto";

export const CAMPAIGN = "christmas";
export const CAMPAIGN_TIME_ZONE = "Africa/Lagos";
export const CARD_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export type CardChannel = "email" | "kingschat";
export const CARD_CHANNELS: readonly CardChannel[] = ["email", "kingschat"];

/* ---------------------------------- names --------------------------------- */

const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const graphemes = (s: string): string[] => Array.from(segmenter.segment(s), (x) => x.segment);

/** One line, composed, without control, direction-override or emoji characters. */
export function tidy(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]/gu, " ")
    .replace(/[\p{Extended_Pictographic}\u{1f3fb}-\u{1f3ff}\u{1f1e6}-\u{1f1ff}\ufe0f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export interface NameSource {
  preferredName?: string | null;
  firstName?: string | null;
  fullName?: string | null;
  kcProfileName?: string | null;
  /** Never printed: used to recognise a "name" that is only an identifier. */
  id?: string | null;
  email?: string | null;
  kcId?: string | null;
  username?: string | null;
  kcUsername?: string | null;
}

const NOT_A_NAME =
  /^(?:user|member|guest|host|admin|unknown|anonymous|test|n\/?a|undefined|null|none|you|name not captured|no name|friend|dear|kingschat(?: (?:user|member))?|kc user|deleted (?:user|account|member))$/iu;

export function resolveName(p: NameSource): { name: string; fallback: boolean } {
  const same = (a: unknown, b: string) => !!a && tidy(String(a)).toLowerCase() === b.toLowerCase();
  const local = typeof p.email === "string" ? p.email.split("@")[0] : "";
  for (const field of ["preferredName", "firstName", "fullName", "kcProfileName"] as const) {
    const raw = p[field];
    if (typeof raw !== "string" || raw.length > 1024) continue;
    const v = tidy(raw);
    if (!v || !/\p{L}/u.test(v) || /[@<>{}:[\]\\/_|]|www\.|[.](?:com|net|org|app|io)\b/iu.test(v)) continue;
    if (NOT_A_NAME.test(v) || /^(?:user|kc|acct|id)[-_]?\d|^(?:kc|acct)[-_]/iu.test(v)) continue;
    if (/^[a-f0-9-]{20,}$/iu.test(v)) continue;
    if ([p.id, p.email, p.kcId].some((x) => same(x, v))) continue;
    const chosen = field === "preferredName" || field === "firstName";
    // A display name that is only the sign-in handle or the start of the
    // address is an identifier, unless the person typed it as their name.
    if ([p.username, p.kcUsername, local].some((x) => same(x, v)) && (!chosen || /\d/u.test(v))) continue;
    if (graphemes(v).length > 80) continue;
    return { name: v, fallback: false };
  }
  return { name: "Friend", fallback: true };
}

/* ---------------------------------- words --------------------------------- */

export interface CardCopy {
  app: string;
  name: string;
  salutation: string;
  blessing: readonly [string, string];
  signature: string;
  greeting: string;
  subject: string;
  alt: string;
}

export function personalize(name: string, appName: string): CardCopy {
  const app = tidy(appName);
  const who = tidy(name) || "Friend";
  if (!app || /[<>@{}]/u.test(app) || graphemes(app).length > 80) throw new Error("Check the app display name");
  if (/[<>{}]/u.test(who)) throw new Error("Check the recipient name");
  const blessing = ["May the love of Jesus fill your home with peace", "and your heart with joy this Christmas."] as const;
  return Object.freeze({
    app,
    name: who,
    salutation: `Dear ${who},`,
    blessing,
    signature: `With love from ${app}`,
    greeting: `Merry Christmas, ${who}!`,
    subject: `Merry Christmas, ${who}! A card from ${app}`,
    alt: `Christmas card. Dear ${who}, ${blessing.join(" ")} With love from ${app}`,
  });
}

/** An https address on the app's own configured origin, or an error. */
export function ownUrl(raw: string, origin: string): string {
  const u = new URL(raw);
  const o = new URL(origin);
  if (u.protocol !== "https:" || u.origin !== o.origin || u.username || u.password || u.hash || u.pathname === "/") throw new Error("Check the app URL");
  return u.href;
}

/** `media`: the picture goes with the message, so there is no link. */
export function kingsChatMessage(copy: CardCopy, o: { origin: string; cardUrl: string } | { media: true }): string {
  const lines = [`${copy.greeting} 🎄`, "", copy.blessing.join(" "), "", copy.signature];
  if (!("media" in o)) lines.push("", "Open your Christmas card", ownUrl(o.cardUrl, o.origin));
  return lines.join("\n");
}

export const escapeText = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

export const CARD_CID = "christmas-card";

export interface InlineImage {
  filename: string;
  content: Buffer;
  contentType: string;
  contentId: string;
}

export function isJpeg(b: Buffer): boolean {
  return Buffer.isBuffer(b) && b.length > 1000 && b.readUInt16BE(0) === 0xffd8 && b.readUInt16BE(b.length - 2) === 0xffd9;
}

export function emailContent(
  copy: CardCopy,
  jpeg: Buffer,
  o: { origin: string; cardUrl: string; unsubscribeUrl: string },
): { subject: string; html: string; text: string; attachments: InlineImage[] } {
  if (!isJpeg(jpeg)) throw new Error("A JPEG is required");
  const e = escapeText;
  const card = ownUrl(o.cardUrl, o.origin);
  const unsub = ownUrl(o.unsubscribeUrl, o.origin);
  const blessing = copy.blessing.join(" ");
  const html =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(copy.subject)}</title></head>` +
    `<body style="margin:0;background:#f4f1ea;color:#133d35"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">` +
    `<div style="max-width:600px;margin:16px auto;background:#fffaf0;font-family:Arial,sans-serif">` +
    `<a href="${e(card)}"><img width="600" style="display:block;width:100%;max-width:600px;height:auto;border:0" src="cid:${CARD_CID}" alt="${e(copy.alt)}"></a>` +
    `<div style="padding:14px 26px 24px;font-size:17px;line-height:1.55;text-align:center">` +
    `<p style="margin:6px 0"><strong>${e(copy.greeting)}</strong></p><p style="margin:8px 0">${e(blessing)}</p><p style="margin:8px 0 16px">${e(copy.signature)}</p>` +
    `<a style="color:#145044" href="${e(card)}">Open your Christmas card</a>` +
    `<p style="font-size:13px;margin:24px 0 0;color:#525d59">You received this greeting because you use ${e(copy.app)}. ` +
    `<a style="color:#525d59" href="${e(unsub)}">Unsubscribe from greetings</a></p></div></div></td></tr></table></body></html>`;
  const text = [copy.greeting, blessing, copy.signature, `Open your Christmas card\n${card}`, `Unsubscribe from greetings\n${unsub}`].join("\n\n");
  return { subject: copy.subject, html, text, attachments: [{ filename: "christmas.jpg", content: jpeg, contentType: "image/jpeg", contentId: CARD_CID }] };
}

/** Inline images as Resend's REST API takes them. Base64 once, here only. */
export function resendAttachments(list: InlineImage[]) {
  return list.map((a) => ({ filename: a.filename, content: a.content.toString("base64"), content_type: a.contentType, content_id: a.contentId }));
}

/* ------------------------------- eligibility ------------------------------ */

export type SkipReason =
  | "not_member" | "suspended" | "deleted" | "test_account" | "excluded"
  | "opted_out" | "suppressed" | "no_email" | "email_not_verified" | "placeholder_email"
  | "kc_not_linked" | "is_sender" | "duplicate_contact" | "channel_off" | "name_needs_review";

export interface AccountFacts {
  member: boolean;
  deleted?: boolean;
  suspended?: boolean;
  testAccount?: boolean;
  excluded?: boolean;
  email?: string | null;
  emailVerified?: boolean;
  emailIsPlaceholder?: boolean;
  emailSuppressed?: boolean;
  allowEmail: boolean;
  kcId?: string | null;
  kcSuppressed?: boolean;
  allowKingschat: boolean;
  /** The recipient is the KingsChat account the cards are sent from. */
  isKcSender?: boolean;
}

export type ChannelVerdict = "eligible" | SkipReason;
const PLACEHOLDER_HOST = /@(?:kc\.neoconference\.app|kingschat\.local|(?:[^@]*\.)?(?:invalid|test|local|localhost|example)|(?:[^@]*\.)?example\.(?:com|net|org))$/i;
const ADDRESS = /^[^\s@<>;,"]+@[^\s@<>;,"]+\.[^\s@<>;,"]+$/;
const KC_ID = /^[a-zA-Z0-9._:-]{1,180}$/;

export const isPlaceholderAddress = (email: string): boolean => PLACEHOLDER_HOST.test(email.trim());

export function channelPlan(a: AccountFacts): Record<CardChannel, ChannelVerdict> {
  const all: SkipReason | null = a.deleted ? "deleted" : a.suspended ? "suspended" : !a.member ? "not_member" : a.testAccount ? "test_account" : a.excluded ? "excluded" : null;
  if (all) return { email: all, kingschat: all };
  const address = (a.email ?? "").trim();
  const kc = (a.kcId ?? "").trim();
  const email: ChannelVerdict = !address
    ? "no_email"
    : a.emailIsPlaceholder || isPlaceholderAddress(address)
      ? "placeholder_email"
      : a.allowEmail !== true
        ? "opted_out"
        : a.emailSuppressed
          ? "suppressed"
          : a.emailVerified !== true || !ADDRESS.test(address)
            ? "email_not_verified"
            : "eligible";
  const kingschat: ChannelVerdict = !kc || !KC_ID.test(kc)
    ? "kc_not_linked"
    : a.isKcSender
      ? "is_sender"
      : a.allowKingschat !== true
        ? "opted_out"
        : a.kcSuppressed
          ? "suppressed"
          : "eligible";
  return { email, kingschat };
}

/* -------------------------------- identity -------------------------------- */

const ID = /^[a-zA-Z0-9._:-]{1,180}$/;
export interface DeliveryId {
  environment: string;
  productId: string;
  year: number;
  accountId: string;
  channel: CardChannel;
  /** Which greeting. Left out: Christmas, whose keys and links must stay as they were. */
  campaign?: string;
}

/**
 * The provider's idempotency key for one delivery. The database's own unique
 * constraint on the same five values is what makes a delivery happen once;
 * this only lets a safe retry be recognised by the provider too.
 */
export function deliveryKey(d: DeliveryId): string {
  const campaign = d.campaign ?? CAMPAIGN;
  if (![d.environment, d.productId, d.accountId, campaign].every((v) => ID.test(v)) || !CARD_CHANNELS.includes(d.channel) || !Number.isInteger(d.year)) throw new Error("Invalid delivery key");
  return `${campaign === CAMPAIGN ? "xmas" : campaign}-${createHash("sha256").update(JSON.stringify([d.environment, d.productId, campaign, d.year, d.accountId, d.channel])).digest("hex")}`;
}

/** Same person's address or KingsChat id under two accounts of one app. */
export const contactDigest = (channel: CardChannel, contact: string): string =>
  createHash("sha256").update(`${channel}\n${contact.trim().toLowerCase()}`).digest("hex");

/**
 * The secret part of a card link: 256 bits, derived from a server-only key so
 * a retry sends the same link without the token being stored anywhere.
 */
export function cardToken(secret: string, d: Omit<DeliveryId, "channel"> & { version: string }): string {
  if (secret.length < 24) throw new Error("The card link secret is too short");
  return createHmac("sha256", secret).update(JSON.stringify([`${d.campaign ?? CAMPAIGN}-card`, d.environment, d.productId, d.year, d.accountId, d.version])).digest("base64url");
}
export const isCardToken = (t: unknown): t is string => typeof t === "string" && /^[A-Za-z0-9_-]{43}$/.test(t);
/** What is stored and looked up. */
export const tokenDigest = (token: string): string => createHash("sha256").update(token).digest("hex");

/* --------------------------------- timing --------------------------------- */

/** 25 December in Lagos (UTC+1, no daylight saving), as [start, end) in epoch ms. */
export function sendWindow(year: number): { start: number; end: number } {
  return { start: Date.UTC(year, 11, 24, 23), end: Date.UTC(year, 11, 25, 23) };
}

/** A time to start, or why not. `null` means now. A year means its Christmas Day. */
export function checkSchedule(at: number | null, now: number, when: number | { start: number; end: number }): { ok: true; startsAt: number } | { ok: false; error: "too_late" | "too_early" | "past" | "outside_day" } {
  const w = typeof when === "number" ? sendWindow(when) : when;
  if (now >= w.end) return { ok: false, error: "too_late" };
  if (at === null) return now < w.start ? { ok: false, error: "too_early" } : { ok: true, startsAt: now };
  if (!Number.isFinite(at) || at < w.start || at >= w.end) return { ok: false, error: "outside_day" };
  if (at < now - 60_000) return { ok: false, error: "past" };
  return { ok: true, startsAt: at };
}

/* -------------------------------- outcomes -------------------------------- */

export type Outcome =
  | { kind: "accepted"; id?: string }
  /** The provider said no, and nothing was sent: safe to try again. */
  | { kind: "retry"; reason: string; afterMs?: number }
  | { kind: "failed"; reason: string }
  /** It may or may not have gone. Never sent again by itself. */
  | { kind: "unknown"; reason: string }
  /** Something is wrong with the channel, not this person. Hold everything on it. */
  | { kind: "blocked"; reason: string };

export const MAX_ATTEMPTS = 5;

/** Retry-After in ms: seconds, or an HTTP date. */
export function retryAfterMs(header: string | null | undefined, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const s = Number(header);
  const ms = Number.isFinite(s) ? s * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, 60 * 60_000) : undefined;
}

/** `status` null: no answer (timeout, dropped connection). */
export function classifyEmail(status: number | null, o: { id?: string; code?: string; retryAfter?: number } = {}): Outcome {
  if (status === null) return { kind: "unknown", reason: "no_answer" };
  if (status >= 200 && status < 300) return { kind: "accepted", ...(o.id ? { id: o.id } : {}) };
  if (status === 429 && /quota/i.test(o.code ?? "")) return { kind: "blocked", reason: o.code! };
  if (status === 429) return { kind: "retry", reason: "rate_limited", afterMs: o.retryAfter };
  if (status === 409) return o.code === "concurrent_idempotent_requests" ? { kind: "retry", reason: o.code, afterMs: o.retryAfter } : { kind: "unknown", reason: o.code || "conflict" };
  if (status === 401 || status === 403) return { kind: "blocked", reason: o.code || `http_${status}` };
  if (status >= 500) return { kind: "unknown", reason: `http_${status}` };
  return { kind: "failed", reason: o.code || `http_${status}` };
}

/** KingsChat has no idempotency key, so anything unclear stays unclear. */
export function classifyKc(status: number | null, o: { retryAfter?: number } = {}): Outcome {
  if (status === null) return { kind: "unknown", reason: "no_answer" };
  if (status >= 200 && status < 300) return { kind: "accepted" };
  if (status === 429) return { kind: "retry", reason: "rate_limited", afterMs: o.retryAfter };
  if (status === 401 || status === 403) return { kind: "blocked", reason: `http_${status}` };
  if (status >= 500) return { kind: "unknown", reason: `http_${status}` };
  return { kind: "failed", reason: `http_${status}` };
}

/** 30 s, 1, 2, 4 min … capped at 15, with jitter, never under Retry-After. */
export function retryDelayMs(attempt: number, afterMs = 0, random = Math.random()): number {
  const base = Math.min(30_000 * 2 ** Math.max(0, attempt - 1), 15 * 60_000);
  return Math.max(Math.round(base * (0.75 + random * 0.5)), Math.ceil(afterMs * (1 + random * 0.1)));
}

/* -------------------------------- card page ------------------------------- */

export const CARD_HEADERS: Record<string, string> = {
  "cache-control": "private, no-store, max-age=0",
  "x-robots-tag": "noindex, nofollow, noarchive, noimageindex",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

/** A whole page with no scripts, tracking or outside files. Link previews stay generic. */
export function cardPageHtml(o: { app: string; alt: string; imagePath: string } | { app: string; gone: true }): string {
  const e = escapeText;
  // Every dead link gets this page, whichever greeting it was for.
  if ("gone" in o) return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>A card from ${e(o.app)}</title><style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:20px;box-sizing:border-box;background:#0b1430;color:#fff9e9;font:17px/1.5 Georgia,serif;text-align:center}</style></head><body><h1>This card is no longer available</h1><p>Card links work for 30 days. Thank you for using ${e(o.app)}.</p></body></html>`;
  const head =
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>A Christmas card from ${e(o.app)}</title>` +
    `<meta property="og:title" content="A Christmas card from ${e(o.app)}"><meta property="og:description" content="A private Christmas greeting.">` +
    `<style>body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:20px;box-sizing:border-box;background:#073e36;color:#fff9e9;font:17px/1.5 Georgia,serif;text-align:center}img{display:block;width:100%;max-width:min(600px,calc((100vh - 130px)*.8889));height:auto;border-radius:6px}a{background:#fff9e9;color:#073e36;padding:12px 24px;border-radius:999px;text-decoration:none}a:focus-visible{outline:3px solid #dcb65e;outline-offset:3px}</style></head><body>`;
  return `${head}<img src="${e(o.imagePath)}" width="1200" height="1350" alt="${e(o.alt)}"><a href="${e(o.imagePath)}?download=1" download="christmas-card.jpg">Download your card</a></body></html>`;
}
export const CARD_PAGE_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
