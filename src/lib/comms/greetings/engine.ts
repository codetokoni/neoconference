// src/lib/comms/greetings/engine.ts
//
// A greeting card campaign: one card per account by email and one by
// KingsChat. Christmas 2026 (../christmas/campaign.ts) and New Year 2027
// (../new-year/campaign.ts) are the same engine with a different Season.
// Nothing exists, and nothing is sent, until the platform owner confirms it
// in Admin → Communication.
//
// Everything is under the season's own prefix, neo:<season>:<env>:<year>:, so
// seasons never see each other's people, cards or history, and a preview
// deployment cannot touch, or be mistaken for, the live campaign:
//
//   campaign          JSON  { status, channels, startsAt, run, … }; missing = draft
//   config            JSON  KingsChat sender, test accounts, exclusions (account ids)
//   dry               JSON  the last dry run and its totals
//   plan              JSON  how far the audience has been read for this run
//   rows:<ch>         hash  uid -> Row. HSETNX makes it one per person, for good
//   st:<ch>:<bucket>  set   uids in each state, for the counts
//   due:<ch>          zset  queued uids by the time they may be tried
//   contact:<ch>      hash  digest of the address or KingsChat id -> uid
//   claim:<ch>:<uid>:<n>    taken (SET NX) just before attempt n reaches the provider
//   lease:<name>            one worker at a time
//   blocked:<ch>            why the channel stopped (wrong key, sender signed out)
//   rep:<type>        set   uids Resend reported on (delivered, bounced, …)
//
// Never twice: a message needs both the person's one row in "queued" and that
// attempt's claim, and the row says "sending" before the provider is called.
// A worker that dies after claiming leaves "sending" (or a used claim), which
// becomes "unknown" and is never sent again by itself. Rows hold no address,
// KingsChat id, name or message.
//
// Driven by the existing scheduler tick and daily cron (runCommsDispatch in
// sends.ts) and by the admin page while it is open.

import { randomBytes } from "node:crypto";
import { clerkClient } from "@clerk/nextjs/server";
import { siteOrigin } from "@/lib/brand";
import { kv } from "@/lib/kv";
import { isR2Configured } from "@/lib/r2";
import { isMailConfigured, postMail } from "@/lib/mail";
import { kcIdOf, postKcMessage } from "@/lib/kingschat-send";
import { loadKcTokens } from "@/lib/kc-tokens";
import { bouncedAmong, rememberMessage } from "@/lib/comms/log";
import { getPrefsMany, oneClickUrl, unsubscribeUrl } from "@/lib/comms/prefs";
import { cardStore, environment, hasCardSecret, type Card } from "@/lib/comms/greetings/cards";
import { CannotDraw, type Season } from "@/lib/comms/greetings/season";
import {
  CARD_CHANNELS, CAMPAIGN_TIME_ZONE, MAX_ATTEMPTS, channelPlan, checkSchedule, classifyEmail, classifyKc, contactDigest, deliveryKey, retryDelayMs,
  type CardChannel, type ChannelVerdict, type Outcome, type SkipReason,
} from "@/lib/comms/christmas/core";

export { CARD_CHANNELS, type CardChannel };
const DRY_RUN_VALID_MS = 60 * 60_000;
const PAGE = 500;
const STALE_MS = 5 * 60_000;
const KEEP_MS = 60 * 24 * 60 * 60_000;

/** Time between two messages, how many may be in flight, and how long to wait for an answer. */
export const PACE: Record<CardChannel, { everyMs: number; atOnce: number; timeoutMs: number }> = {
  email: { everyMs: 500, atOnce: 3, timeoutMs: 8_000 },
  kingschat: { everyMs: 1_000, atOnce: 1, timeoutMs: 8_000 },
};
/** How long KingsChat rests after it said "too many", when it named no time. */
const REST_MS = 15_000;

export type RowState = "queued" | "sending" | "accepted" | "failed" | "unknown" | "skipped" | "cancelled" | "expired";
interface Row {
  s: RowState;
  /** Tries that count towards the limit, and claims taken so far. */
  a: number;
  n: number;
  r?: string;
  /** Resend's message id. */
  id?: string;
  /** Goes ahead of the others: this channel is their only card. */
  p?: 1;
  /** Digest of the contact this row holds, for account deletion. */
  d?: string;
  t: number;
}
export interface Campaign {
  status: "on" | "paused" | "cancelled";
  channels: Record<CardChannel, boolean>;
  startsAt: number;
  /** When unsent cards expire. Missing (Christmas): the end of the day itself. */
  endsAt?: number;
  run: string;
  confirmedAt: number;
  confirmedBy: string;
}
export interface Config {
  /** The account whose own KingsChat sends the cards. Chosen by the owner, never guessed. */
  kcSender: string | null;
  /** Set by a test message KingsChat accepted from that sender. */
  kcTestedAt: number | null;
  testers: string[];
  excluded: string[];
}
type Tally = Partial<Record<string, number>>;
export interface DryRun {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  cursor: number;
  accounts: number;
  people: number;
  /** Accounts with no usable address and no KingsChat. */
  unreachable?: number;
  eligible: Record<CardChannel, number>;
  skipped: Record<CardChannel, Tally>;
  fallbackNames: number;
  namesNeedingReview: number;
}

export const isLiveEnvironment = () => process.env.VERCEL_ENV === "production";
const bucketOf = (r: Row) => (r.s === "skipped" ? `skipped:${r.r}` : r.s);
const errText = (e: unknown) => (e instanceof Error ? e.name : "error");
interface ClerkUser {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
  externalId?: string | null;
  banned?: boolean;
  primaryEmailAddressId?: string | null;
  emailAddresses?: Array<{ id: string; emailAddress: string; verification?: { status?: string } | null }>;
  publicMetadata?: Record<string, unknown> | null;
}
interface Judged {
  uid: string;
  name: string;
  fallback: boolean;
  review: boolean;
  email: string;
  kcId: string;
  verdict: Record<CardChannel, ChannelVerdict>;
}
const primaryOf = (u: ClerkUser) => u.emailAddresses?.find((e) => e.id === u.primaryEmailAddressId) ?? null;
const contactOf = (j: Judged, ch: CardChannel) => (ch === "email" ? j.email : j.kcId);
export type ConfirmError =
  | "wrong_words" | "no_channel" | "dry_run_needed" | "totals_changed" | "not_ready" | "busy" | "too_late" | "too_early" | "past" | "outside_day" | "bad_end";
interface Plan {
  run: string;
  cursor: number;
  done: boolean;
  read: number;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SKIPS: SkipReason[] = [
  "suspended", "deleted", "test_account", "excluded", "opted_out", "suppressed", "no_email", "email_not_verified", "placeholder_email",
  "kc_not_linked", "is_sender", "duplicate_contact", "name_needs_review",
];
const STATES: RowState[] = ["queued", "sending", "accepted", "failed", "unknown", "cancelled", "expired"];
const REPORTS = ["delivered", "bounced", "complained"] as const;
export type Counts = Record<Exclude<RowState, "skipped">, number> & { skipped: Tally };
export type Phase = "draft" | "scheduled" | "sending" | "paused" | "cancelled" | "done" | "expired";
/** Ahead of every row queued today, and still in turn among themselves. */
const AHEAD_MS = 48 * 60 * 60_000;
async function fetchUser(uid: string): Promise<ClerkUser | null> {
  try {
    return (await (await clerkClient()).users.getUser(uid)) as unknown as ClerkUser;
  } catch (e) {
    if ((e as { status?: number }).status === 404) return null;
    throw e;
  }
}
async function pageOfUsers(offset: number): Promise<{ users: ClerkUser[]; next: number | null }> {
  const res = (await (await clerkClient()).users.getUserList({ limit: PAGE, offset, orderBy: "-created_at" } as never)) as unknown as { data: ClerkUser[]; totalCount: number };
  const end = offset + res.data.length;
  return { users: res.data, next: !res.data.length || end >= res.totalCount ? null : end };
}
async function senderKc(config: Config): Promise<string | null> {
  if (!config.kcSender) return null;
  const u = await fetchUser(config.kcSender);
  return u && !u.banned ? kcIdOf(u) : null;
}
/** Account ids for what the owner typed: ids or addresses. */
async function accounts(raw: unknown): Promise<{ ids: string[]; unmatched: string[] }> {
  const typed = [...new Set((Array.isArray(raw) ? raw : []).map((x) => String(x).trim()).filter(Boolean))].slice(0, 100);
  if (!typed.length) return { ids: [], unmatched: [] };
  const users = (await clerkClient()).users;
  const byId = typed.filter((x) => !x.includes("@"));
  const byEmail = typed.filter((x) => x.includes("@")).map((x) => x.toLowerCase());
  const found: ClerkUser[] = [];
  if (byId.length) found.push(...((await users.getUserList({ userId: byId, limit: 100 } as never)) as unknown as { data: ClerkUser[] }).data);
  if (byEmail.length) found.push(...((await users.getUserList({ emailAddress: byEmail, limit: 100 } as never)) as unknown as { data: ClerkUser[] }).data);
  const has = (e: string) => found.some((u) => u.emailAddresses?.some((a) => a.emailAddress.toLowerCase() === e));
  return {
    ids: [...new Set(found.map((u) => u.id))],
    unmatched: [...byId.filter((id) => !found.some((u) => u.id === id)), ...byEmail.filter((e) => !has(e))],
  };
}
/** The accounts named in the settings, with addresses, for the owner's screen. */
export async function namedAccounts(config: Config): Promise<Record<string, string>> {
  const ids = [...new Set([config.kcSender, ...config.testers, ...config.excluded].filter((x): x is string => !!x))];
  if (!ids.length) return {};
  const out: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += 100) {
    const res = (await (await clerkClient()).users.getUserList({ userId: ids.slice(i, i + 100), limit: 100 } as never)) as unknown as { data: ClerkUser[] };
    for (const u of res.data) out[u.id] = primaryOf(u)?.emailAddress ?? u.id;
  }
  return out;
}
/** What the provider answered must not be lost to one failed write. */
async function persist(write: () => Promise<unknown>): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await write();
      return;
    } catch (e) {
      if (i >= 3) throw e; // the row stays "sending" and becomes "unknown"
      await sleep(200 * 2 ** i);
    }
  }
}
/** Which are here for the first time. A page read again (same mark) still counts its own. */
async function onlyNew(key: string, items: string[], mark: string): Promise<boolean[]> {
  if (!items.length) return [];
  const first = new Map<string, number>();
  items.forEach((x, i) => first.has(x) || first.set(x, i));
  const p = kv.pipeline();
  for (const x of first.keys()) p.hsetnx(key, x, mark);
  for (const x of first.keys()) p.hget(key, x);
  p.expire(key, 2 * 60 * 60);
  const res = (await p.exec()) as unknown[];
  const ours = new Set([...first.keys()].filter((_, i) => res[first.size + i] === mark));
  return items.map((x, i) => ours.has(x) && first.get(x) === i);
}
const NO_ADDRESS = new Set<ChannelVerdict>(["no_email", "placeholder_email", "email_not_verified"]);
/** What still has to be done before everyone gets one, but not before a test. */
const NOT_FOR_TESTS = new Set(["not_production", "kc_sender_not_tested", "artwork_not_approved"]);

export type GreetingEngine = ReturnType<typeof greetingEngine>;

export function greetingEngine(season: Season) {
  const cards = cardStore(season);

  const k = (name: string) => cards.keyIn(environment(), name);

  const endOf = (c: Pick<Campaign, "endsAt">) => c.endsAt ?? season.window.end;
  /** Has either channel's message gone, or may it have? Then the card stays as it was sent. */
  async function dispatched(uid: string): Promise<boolean> {
    const rows = await Promise.all(CARD_CHANNELS.map((ch) => kv.hget<Row>(k(`rows:${ch}`), uid)));
    return rows.some((r) => r?.s === "sending" || r?.s === "accepted" || r?.s === "unknown");
  }
  const getCampaign = () => kv.get<Campaign>(k("campaign"));
  async function getConfig(): Promise<Config> {
    return { kcSender: null, kcTestedAt: null, testers: [], excluded: [], ...((await kv.get<Partial<Config>>(k("config"))) ?? {}) };
  }
  const getDryRun = () => kv.get<DryRun>(k("dry"));

  /* ------------------------------- who and why ------------------------------ */

  /** Every reason for or against each channel, from what is stored now. */
  async function judge(users: ClerkUser[], config: Config, senderKcId: string | null): Promise<Judged[]> {
    const addresses = users.map((u) => (primaryOf(u)?.emailAddress ?? "").trim().toLowerCase());
    const [prefs, bounced, design] = await Promise.all([getPrefsMany(users.map((u) => u.id)), bouncedAmong([...new Set(addresses.filter(Boolean))]), season.design()]);
    return users.map((u, i) => {
      const md = (u.publicMetadata ?? {}) as { kingschat?: { name?: string; username?: string }; meetingName?: unknown; testAccount?: unknown };
      const kcId = kcIdOf(u) ?? "";
      const greetings = prefs[i].categories.greetings;
      const { name, fallback } = design.resolveName({
        preferredName: typeof md.meetingName === "string" ? md.meetingName : null,
        firstName: u.firstName, fullName: [u.firstName, u.lastName].filter(Boolean).join(" "), kcProfileName: md.kingschat?.name,
        id: u.id, email: addresses[i], kcId, username: u.username, kcUsername: md.kingschat?.username,
      });
      const verdict = channelPlan({
        member: true, suspended: !!u.banned, testAccount: md.testAccount === true, excluded: config.excluded.includes(u.id),
        email: addresses[i], emailVerified: primaryOf(u)?.verification?.status === "verified", emailSuppressed: bounced.has(addresses[i]), allowEmail: greetings.email,
        kcId, allowKingschat: greetings.kingschat === true, isKcSender: u.id === config.kcSender || (!!kcId && kcId === senderKcId),
      });
      const review = !fallback && !design.drawable(name);
      if (review) for (const ch of CARD_CHANNELS) if (verdict[ch] === "eligible") verdict[ch] = "name_needs_review";
      return { uid: u.id, name, fallback, review, email: addresses[i], kcId, verdict };
    });
  }

  /* -------------------------------- readiness ------------------------------- */

  /** What each channel still needs, as codes and setting names. Never values. */
  async function readiness(config: Config): Promise<{ missing: Record<CardChannel, string[]>; warnings: string[] }> {
    const both: string[] = [];
    const art = await season.design().then((d) => d.problem, () => "artwork_unreadable");
    if (art) both.push(art);
    if (!isLiveEnvironment()) both.push("not_production");
    if (!isR2Configured()) both.push("S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY");
    if (!hasCardSecret()) both.push("COMMS_SIGNING_KEY");
    if (!siteOrigin().startsWith("https://")) both.push("NEXT_PUBLIC_SITE_URL");
    const email = [...both];
    if (!isMailConfigured()) email.push("RESEND_API_KEY");
    if (!process.env.MAIL_FROM || /@resend\.dev/i.test(process.env.MAIL_FROM)) email.push("MAIL_FROM");
    const kingschat = [...both];
    if (!config.kcSender) kingschat.push("kc_sender_not_chosen");
    else if (!(await loadKcTokens(config.kcSender))?.accessToken) kingschat.push("kc_sender_not_connected");
    else if (!config.kcTestedAt) kingschat.push("kc_sender_not_tested");
    return { missing: { email, kingschat }, warnings: process.env.RESEND_WEBHOOK_SECRET ? [] : ["RESEND_WEBHOOK_SECRET"] };
  }

  /* ------------------------------ configuration ----------------------------- */

  async function saveConfig(patch: { kcSender?: unknown; testers?: unknown; excluded?: unknown }): Promise<{ config: Config } | { error: string }> {
    const config = await getConfig();
    if (patch.kcSender !== undefined) {
      const one = patch.kcSender ? await accounts([patch.kcSender]) : { ids: [], unmatched: [] };
      if (one.unmatched.length || one.ids.length > 1) return { error: "That KingsChat sender is not one account here." };
      const id = one.ids[0] ?? null;
      if (id && !(await loadKcTokens(id))?.accessToken) return { error: "That account has not connected KingsChat. Its owner must sign in with KingsChat first." };
      if (id !== config.kcSender) config.kcTestedAt = null;
      config.kcSender = id;
    }
    for (const f of ["testers", "excluded"] as const) {
      if (patch[f] === undefined) continue;
      const r = await accounts(patch[f]);
      if (r.unmatched.length) return { error: `No account for: ${r.unmatched.join(", ")}` };
      config[f] = r.ids;
    }
    await kv.set(k("config"), JSON.stringify(config));
    return { config };
  }

  /* --------------------------------- leases --------------------------------- */

  async function withLease<T>(name: string, seconds: number, fn: () => Promise<T>): Promise<T | null> {
    const key = k(`lease:${name}`);
    const mine = "l" + randomBytes(8).toString("hex");
    if ((await kv.set(key, mine, { nx: true, ex: seconds })) !== "OK") return null;
    try {
      return await fn();
    } finally {
      if ((await kv.get(key).catch(() => null)) === mine) await kv.del(key).catch(() => 0);
    }
  }

  /* --------------------------------- dry run -------------------------------- */

  /** Counts who would get a card. Queues and sends nothing. Call until finishedAt is set. */
  async function dryRun(restart: boolean, budgetMs = 25_000): Promise<DryRun | null> {
    return withLease("dry", 120, async () => {
      const until = Date.now() + budgetMs;
      let d = await getDryRun();
      if (restart || !d) {
        const none = () => ({ email: 0, kingschat: 0 });
        d = { id: "d" + randomBytes(8).toString("hex"), startedAt: Date.now(), finishedAt: null, cursor: 0, accounts: 0, people: 0, unreachable: 0, eligible: none(), skipped: { email: {}, kingschat: {} }, fallbackNames: 0, namesNeedingReview: 0 };
        await kv.set(k("dry"), JSON.stringify(d));
      }
      const config = await getConfig();
      const senderKcId = await senderKc(config);
      while (!d.finishedAt && Date.now() < until) {
        const page = await pageOfUsers(d.cursor);
        const judged = await judge(page.users, config, senderKcId);
        // The marker keeps an account that moved between pages from counting twice.
        const fresh = await onlyNew(k(`dry:${d.id}:seen`), judged.map((j) => j.uid), `p${d.cursor}`);
        const rows = judged.filter((_, i) => fresh[i]);
        const got = new Set<string>();
        for (const ch of CARD_CHANNELS) {
          const ok = rows.filter((j) => j.verdict[ch] === "eligible");
          const first = await onlyNew(k(`dry:${d.id}:${ch}`), ok.map((j) => contactDigest(ch, contactOf(j, ch))), `p${d.cursor}`);
          ok.forEach((j, i) => {
            if (first[i]) got.add(j.uid);
            else j.verdict[ch] = "duplicate_contact";
          });
          for (const j of rows) {
            const v = j.verdict[ch];
            if (v === "eligible") d.eligible[ch]++;
            else d.skipped[ch][v] = (d.skipped[ch][v] ?? 0) + 1;
          }
        }
        d.accounts += rows.length;
        d.people += got.size;
        d.unreachable = (d.unreachable ?? 0) + rows.filter((j) => NO_ADDRESS.has(j.verdict.email) && j.verdict.kingschat === "kc_not_linked").length;
        d.fallbackNames += rows.filter((j) => got.has(j.uid) && j.fallback).length;
        d.namesNeedingReview += rows.filter((j) => j.review).length;
        if (page.next === null) d.finishedAt = Date.now();
        else d.cursor = page.next;
        await kv.set(k("dry"), JSON.stringify(d));
      }
      if (d.finishedAt) await kv.del(k(`dry:${d.id}:seen`), k(`dry:${d.id}:email`), k(`dry:${d.id}:kingschat`));
      return d;
    });
  }

  /* ---------------------------- confirm and control ------------------------- */

  async function confirmCampaign(
    input: { channels: Record<CardChannel, boolean>; at: number | null; endsAt?: number | null; words: string; dryRunId: string; totals: Record<CardChannel, number> },
    by: string,
    now = Date.now(),
  ): Promise<{ campaign: Campaign } | { error: ConfirmError; missing?: string[] }> {
    const chosen = CARD_CHANNELS.filter((ch) => input.channels[ch]);
    if (!chosen.length) return { error: "no_channel" };
    if (input.words !== season.words(chosen.reduce((n, ch) => n + input.totals[ch], 0))) return { error: "wrong_words" };
    const dry = await getDryRun();
    if (!dry?.finishedAt || dry.id !== input.dryRunId || now - dry.finishedAt > DRY_RUN_VALID_MS) return { error: "dry_run_needed" };
    if (CARD_CHANNELS.some((ch) => dry.eligible[ch] !== input.totals[ch])) return { error: "totals_changed" };
    const ready = await readiness(await getConfig());
    const missing = chosen.flatMap((ch) => ready.missing[ch]);
    if (missing.length) return { error: "not_ready", missing: [...new Set(missing)] };
    // The end is the day's own unless the owner chose a later one. Once the day
    // is over there is no default: carrying on has to be asked for.
    const endsAt = input.endsAt ?? season.window.end;
    if (!Number.isFinite(endsAt) || endsAt < season.window.end || endsAt > season.latestEnd) return { error: "bad_end" };
    const when = checkSchedule(input.at, now, { start: season.window.start, end: endsAt });
    if (!when.ok) return { error: when.error };
    const done = await withLease("confirm", 30, async () => {
      const campaign: Campaign = {
        status: "on", channels: { email: !!input.channels.email, kingschat: !!input.channels.kingschat }, startsAt: when.startsAt, ...(endsAt === season.window.end ? {} : { endsAt }),
        run: "r" + randomBytes(8).toString("hex"), confirmedAt: now, confirmedBy: by,
      };
      await kv.set(k("campaign"), JSON.stringify(campaign));
      for (const ch of chosen) await kv.del(k(`blocked:${ch}`));
      return campaign;
    });
    return done ? { campaign: done } : { error: "busy" };
  }

  async function controlCampaign(action: "pause" | "resume" | "cancel"): Promise<Campaign | null> {
    return withLease("confirm", 30, async () => {
      const c = await getCampaign();
      if (!c || c.status === "cancelled") return null;
      const status = action === "pause" ? "paused" : action === "resume" ? "on" : "cancelled";
      await kv.set(k("campaign"), JSON.stringify({ ...c, status }));
      if (action === "resume") for (const ch of CARD_CHANNELS) await kv.del(k(`blocked:${ch}`));
      return { ...c, status };
    });
  }

  /** Only what the provider refused. "Unknown" is never included: it may have arrived. */
  async function retryFailed(ch: CardChannel): Promise<number | null> {
    return withLease(ch, 90, async () => {
      const uids = ((await kv.smembers(k(`st:${ch}:failed`))) ?? []).map(String);
      let n = 0;
      for (const uid of uids) {
        const row = await kv.hget<Row>(k(`rows:${ch}`), uid);
        if (row?.s !== "failed") continue;
        await setRow(ch, uid, row, { ...row, s: "queued", a: 0, r: undefined, t: Date.now() }, Date.now());
        n++;
      }
      return n;
    });
  }

  /* ----------------------------------- rows --------------------------------- */

  async function setRow(ch: CardChannel, uid: string, prev: Row | null, next: Row, due?: number): Promise<void> {
    const p = kv.pipeline();
    if (next.s === "queued") p.zadd(k(`due:${ch}`), { score: due ?? next.t, member: uid });
    p.hset(k(`rows:${ch}`), { [uid]: JSON.stringify(next) });
    if (prev && bucketOf(prev) !== bucketOf(next)) p.srem(k(`st:${ch}:${bucketOf(prev)}`), uid);
    p.sadd(k(`st:${ch}:${bucketOf(next)}`), uid);
    if (next.s !== "queued") p.zrem(k(`due:${ch}`), uid);
    await p.exec();
  }

  /** One account per address or KingsChat id: the first to take it keeps it. */
  async function ownContacts(ch: CardChannel, list: Array<{ uid: string; digest: string }>): Promise<boolean[]> {
    if (!list.length) return [];
    const key = k(`contact:${ch}`);
    const p = kv.pipeline();
    for (const x of list) p.hsetnx(key, x.digest, x.uid);
    for (const x of list) p.hget(key, x.digest);
    const res = (await p.exec()) as unknown[];
    return list.map((x, i) => String(res[list.length + i]) === x.uid);
  }

  /**
   * Give everyone their rows, a page at a time. Safe to repeat: a person
   * already accepted, failed, unknown or on their way is left alone, and one
   * skipped or cancelled earlier is looked at again.
   */
  async function planMore(c: Campaign, until: number): Promise<Plan> {
    const start: Plan = { run: c.run, cursor: 0, done: false, read: 0 };
    const saved = async () => {
      const p = await kv.get<Plan>(k("plan"));
      return p?.run === c.run ? p : start;
    };
    const worked = await withLease("plan", 60, async () => {
      let plan = await saved();
      if (plan.done) return plan;
      const config = await getConfig();
      const senderKcId = await senderKc(config);
      while (!plan.done && Date.now() < until) {
        const page = await pageOfUsers(plan.cursor);
        const judged = await judge(page.users, config, senderKcId);
        for (const ch of CARD_CHANNELS) if (c.channels[ch]) await planPage(ch, judged);
        plan = { run: c.run, cursor: page.next ?? plan.cursor, done: page.next === null, read: plan.read + page.users.length };
        if ((await getCampaign())?.run !== c.run) return plan;
        await kv.set(k("plan"), JSON.stringify(plan));
      }
      return plan;
    });
    return worked ?? saved();
  }

  async function planPage(ch: CardChannel, judged: Judged[]): Promise<void> {
    if (!judged.length) return;
    const read = kv.pipeline();
    for (const j of judged) read.hget(k(`rows:${ch}`), j.uid);
    const rows = (await read.exec()) as Array<Row | null>;
    const open = judged.map((j, i) => ({ j, prev: rows[i] ?? null })).filter(({ prev }) => !prev || prev.s === "skipped" || prev.s === "cancelled" || prev.s === "expired");
    const ok = open.filter(({ j }) => j.verdict[ch] === "eligible").map(({ j }) => ({ uid: j.uid, digest: contactDigest(ch, contactOf(j, ch)) }));
    const mine = await ownContacts(ch, ok);
    const digest = new Map(ok.filter((_, i) => mine[i]).map((x) => [x.uid, x.digest]));
    const now = Date.now();
    const p = kv.pipeline();
    let any = false;
    for (const { j, prev } of open) {
      const v = j.verdict[ch];
      const d = digest.get(j.uid);
      const next: Row = v === "eligible" && d ? { s: "queued", a: prev?.a ?? 0, n: prev?.n ?? 0, d, t: now } : { s: "skipped", a: prev?.a ?? 0, n: prev?.n ?? 0, r: v === "eligible" ? "duplicate_contact" : v, t: now };
      any = true;
      if (next.s === "queued") p.zadd(k(`due:${ch}`), { score: now, member: j.uid });
      if (prev && bucketOf(prev) !== bucketOf(next)) p.srem(k(`st:${ch}:${bucketOf(prev)}`), j.uid);
      p.sadd(k(`st:${ch}:${bucketOf(next)}`), j.uid);
      if (prev) p.hset(k(`rows:${ch}`), { [j.uid]: JSON.stringify(next) });
      else p.hsetnx(k(`rows:${ch}`), j.uid, JSON.stringify(next));
    }
    if (any) await p.exec();
  }

  /* --------------------------------- sending -------------------------------- */

  /** May this channel send right now? Read again just before each message. */
  async function sendable(ch: CardChannel, run: string): Promise<boolean> {
    const [c, blocked] = await Promise.all([getCampaign(), kv.get(k(`blocked:${ch}`))]);
    const now = Date.now();
    return !!c && c.run === run && c.status === "on" && c.channels[ch] && now >= c.startsAt && now < endOf(c) && !blocked;
  }

  async function deliver(ch: CardChannel, j: Judged, card: Card, o: { config: Config; key: string; label?: string }): Promise<Outcome> {
    const origin = siteOrigin();
    if (ch === "kingschat") {
      const text = (o.label ? `${o.label} ` : "") + card.chat({ origin, cardUrl: card.url });
      const a = await postKcMessage(o.config.kcSender!, j.kcId, text, PACE.kingschat.timeoutMs);
      return "notSent" in a ? { kind: "blocked", reason: a.notSent } : classifyKc(a.status, a);
    }
    const m = card.mail({ origin, cardUrl: card.url, unsubscribeUrl: unsubscribeUrl(origin, j.uid, "greetings") });
    const a = await postMail(
      {
        to: j.email, subject: (o.label ? `${o.label} ` : "") + m.subject, html: m.html, text: m.text, attachments: m.attachments,
        headers: { "List-Unsubscribe": `<${oneClickUrl(origin, j.uid, "greetings")}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
      },
      { idempotencyKey: o.key, timeoutMs: PACE.email.timeoutMs },
    );
    return classifyEmail(a.status, a);
  }

  async function sendOne(ch: CardChannel, uid: string, run: string, config: Config, senderKcId: string | null): Promise<void> {
    const row = await kv.hget<Row>(k(`rows:${ch}`), uid);
    if (row?.s !== "queued") {
      await kv.zrem(k(`due:${ch}`), uid);
      return;
    }
    let j: Judged | null;
    let card: Card;
    try {
      const user = await fetchUser(uid);
      j = user ? (await judge([user], config, senderKcId))[0] : null;
      let no: SkipReason | null = !j ? "deleted" : j.verdict[ch] === "eligible" ? null : (j.verdict[ch] as SkipReason);
      if (j && !no) {
        const digest = contactDigest(ch, contactOf(j, ch));
        if (!(await ownContacts(ch, [{ uid, digest }]))[0]) no = "duplicate_contact";
        row.d = digest;
      }
      if (!j || no) return await setRow(ch, uid, row, { ...row, s: "skipped", r: no!, t: Date.now() });
      card = await cards.ensureCard(environment(), uid, j.name, { keep: await dispatched(uid) });
    } catch (e) {
      if (errText(e) === "CardRenderError") return setRow(ch, uid, row, { ...row, s: "skipped", r: "name_needs_review", t: Date.now() });
      // Nothing has been sent: Clerk, R2 or the drawing failed. Try again later.
      console.warn(`[${season.id}] ${ch}: could not prepare a card (${errText(e)})`);
      return later(ch, uid, row, "prepare_failed");
    }
    if (!(await sendable(ch, run))) return;
    const n = row.n + 1;
    if ((await kv.set(k(`claim:${ch}:${uid}:${n}`), "1", { nx: true, ex: 60 * 24 * 60 * 60 })) !== "OK")
      // This attempt was taken by a worker that never reported back.
      return setRow(ch, uid, row, { ...row, s: "unknown", r: "interrupted", t: Date.now() });
    const sending: Row = { ...row, s: "sending", n, r: undefined, t: Date.now() };
    await setRow(ch, uid, row, sending);
    const o = await deliver(ch, j, card, { config, key: deliveryKey({ environment: environment(), productId: season.product, campaign: season.campaign, year: season.year, accountId: uid, channel: ch }) });
    const now = Date.now();
    const save = (next: Row, due?: number) => persist(() => setRow(ch, uid, sending, next, due));
    if (o.kind === "accepted") {
      await save({ ...sending, s: "accepted", t: now, ...(o.id ? { id: o.id } : {}) });
      if (o.id) await rememberMessage(o.id, season.messageRef(environment(), uid)).catch(() => undefined);
    } else if (o.kind === "blocked") {
      // The channel, not the person: stop it and put them back in the queue.
      await persist(() => kv.set(k(`blocked:${ch}`), o.reason));
      await save({ ...sending, s: "queued", t: now }, now);
    } else if (ch === "kingschat" && o.kind === "retry" && o.reason === "rate_limited") {
      // The sender's limit, not this person's: rest the channel and keep their tries.
      const rest = Math.max(REST_MS, o.afterMs ?? 0);
      await persist(() => kv.set(k(`rest:${ch}`), now + rest, { px: rest }));
      await save({ ...sending, s: "queued", t: now }, sending.p ? now - AHEAD_MS : now);
    } else if (o.kind === "retry") await later(ch, uid, sending, o.reason, o.afterMs, save);
    else await save({ ...sending, s: o.kind, r: o.reason, t: now });
  }

  async function later(ch: CardChannel, uid: string, row: Row, reason: string, afterMs = 0, save?: (next: Row, due?: number) => Promise<void>): Promise<void> {
    const a = row.a + 1;
    const now = Date.now();
    const next: Row = a >= MAX_ATTEMPTS ? { ...row, s: "failed", a, r: reason, t: now } : { ...row, s: "queued", a, r: reason, t: now };
    await (save ?? ((x, d) => setRow(ch, uid, row, x, d)))(next, now + retryDelayMs(a, afterMs));
  }

  /** Claims whose worker never came back: they may have gone, so they stay unknown. */
  async function sweepStale(ch: CardChannel): Promise<void> {
    for (const uid of ((await kv.smembers(k(`st:${ch}:sending`))) ?? []).map(String)) {
      const row = await kv.hget<Row>(k(`rows:${ch}`), uid);
      if (row?.s === "sending" && Date.now() - row.t > STALE_MS) await setRow(ch, uid, row, { ...row, s: "unknown", r: "interrupted", t: Date.now() });
    }
  }

  /**
   * KingsChat takes few messages an hour from one account, so people who got no
   * email (no usable address, or it bounced) go first. Once a run, under the lease.
   */
  async function putKingsChatOnlyFirst(c: Campaign): Promise<void> {
    const plan = await kv.get<Plan>(k("plan"));
    if (!c.channels.email || plan?.run !== c.run || !plan.done || (await kv.get(k("first"))) === c.run) return;
    const sets = await Promise.all([...SKIPS.map((r) => `st:email:skipped:${r}`), "rep:bounced"].map((n) => kv.smembers(k(n))));
    const uids = [...new Set(sets.flatMap((x) => (x ?? []).map(String)))];
    for (let i = 0; i < uids.length; i += 50)
      await Promise.all(
        uids.slice(i, i + 50).map(async (uid) => {
          const row = await kv.hget<Row>(k("rows:kingschat"), uid);
          if (row?.s === "queued" && !row.p) await setRow("kingschat", uid, row, { ...row, p: 1 }, Date.now() - AHEAD_MS);
        }),
      );
    await kv.set(k("first"), c.run);
  }

  /** After a cancel, or once the day is over: nothing left may ever go out. */
  async function drain(ch: CardChannel, to: "cancelled" | "expired", until: number): Promise<void> {
    while (Date.now() < until) {
      const uids = ((await kv.zrange(k(`due:${ch}`), 0, 99)) ?? []).map(String);
      if (!uids.length) return;
      await Promise.all(
        uids.map(async (uid) => {
          const row = await kv.hget<Row>(k(`rows:${ch}`), uid);
          if (row?.s === "queued") await setRow(ch, uid, row, { ...row, s: to, t: Date.now() });
          else await kv.zrem(k(`due:${ch}`), uid);
        }),
      );
    }
  }

  async function work(ch: CardChannel, c: Campaign, until: number): Promise<number> {
    const n = await withLease(ch, 120, async () => {
      await sweepStale(ch);
      const over = Date.now() >= endOf(c);
      if (over || c.status === "cancelled" || !c.channels[ch]) {
        await drain(ch, over ? "expired" : "cancelled", until);
        return 0;
      }
      if (!(await sendable(ch, c.run))) return 0;
      if (ch === "kingschat") await putKingsChatOnlyFirst(c);
      const pace = PACE[ch];
      const config = await getConfig();
      const senderKcId = await senderKc(config);
      const inFlight = new Set<Promise<void>>();
      const lastStart = until - pace.timeoutMs - 500;
      let started = 0;
      let next = Date.now();
      while (Date.now() < lastStart) {
        const uids = ((await kv.zrange(k(`due:${ch}`), "-inf" as never, Date.now() as never, { byScore: true, offset: 0, count: 50 } as never)) ?? []).map(String);
        if (!uids.length || !(await sendable(ch, c.run))) break;
        for (const uid of uids) {
          await sleep(Math.max(0, next - Date.now()));
          if (inFlight.size >= pace.atOnce) await Promise.race(inFlight);
          const restUntil = Number((await kv.get(k(`rest:${ch}`))) ?? 0);
          if (restUntil > Date.now()) await sleep(Math.max(0, Math.min(restUntil, lastStart) - Date.now()));
          // A timer may fire a moment early: never start while still resting.
          if (Date.now() < restUntil) break;
          if (Date.now() >= lastStart || !(await sendable(ch, c.run))) break;
          next = Date.now() + pace.everyMs;
          const p: Promise<void> = sendOne(ch, uid, c.run, config, senderKcId)
            .catch((e) => console.warn(`[${season.id}] ${ch}: a delivery could not be recorded (${errText(e)})`))
            .finally(() => inFlight.delete(p));
          inFlight.add(p);
          started++;
        }
        await Promise.all(inFlight);
      }
      await Promise.all(inFlight);
      return started;
    });
    return n ?? 0;
  }

  /** One slice of whatever is left. Nothing to do until the owner has confirmed. */
  async function run(budgetMs: number): Promise<{ tried: Record<CardChannel, number> } | null> {
    const c = await getCampaign();
    if (!c) return null;
    const until = Date.now() + budgetMs;
    const tried = { email: 0, kingschat: 0 };
    if (c.status === "on" && Date.now() < endOf(c)) await planMore(c, Date.now() + budgetMs / 2);
    await Promise.all(CARD_CHANNELS.map(async (ch) => void (tried[ch] = await work(ch, c, until))));
    return { tried };
  }

  /* --------------------------------- testing -------------------------------- */

  /** One labelled message to an account on the owner's test list. Separate from the campaign's rows. */
  async function sendTest(uid: string, ch: CardChannel, o: { self?: boolean } = {}): Promise<{ outcome: Outcome } | { error: string }> {
    const config = await getConfig();
    if (!o.self && !config.testers.includes(uid)) return { error: "not_on_test_list" };
    const missing = (await readiness(config)).missing[ch].filter((m) => !NOT_FOR_TESTS.has(m));
    if (missing.length) return { error: `missing:${missing.join(", ")}` };
    const user = await fetchUser(uid);
    if (!user) return { error: "deleted" };
    // Being left out of the live send does not stop someone testing it.
    const j = (await judge([user], { ...config, excluded: config.excluded.filter((x) => x !== uid) }, await senderKc(config)))[0];
    if (j.verdict[ch] !== "eligible") return { error: j.verdict[ch] };
    const env = `${environment()}-test`;
    const card = await cards.ensureCard(environment(), uid, j.name, { keep: await dispatched(uid) });
    const outcome = await deliver(ch, j, card, { config, label: "[Test]", key: `${deliveryKey({ environment: env, productId: season.product, campaign: season.campaign, year: season.year, accountId: uid, channel: ch })}-${randomBytes(6).toString("hex")}` });
    if (outcome.kind === "accepted" && ch === "kingschat") {
      const now = await getConfig();
      if (now.kcSender === config.kcSender) await kv.set(k("config"), JSON.stringify({ ...now, kcTestedAt: Date.now() }));
    }
    return { outcome };
  }

  /* --------------------------------- reading -------------------------------- */

  async function countRows(ch: CardChannel): Promise<Counts> {
    const names = [...STATES, ...SKIPS.map((r) => `skipped:${r}`)];
    const p = kv.pipeline();
    for (const n of names) p.scard(k(`st:${ch}:${n}`));
    const got = ((await p.exec()) as unknown[]).map(Number);
    const skipped: Tally = {};
    SKIPS.forEach((r, i) => got[STATES.length + i] && (skipped[r] = got[STATES.length + i]));
    return { ...(Object.fromEntries(STATES.map((s, i) => [s, got[i]])) as Record<Exclude<RowState, "skipped">, number>), skipped };
  }

  async function overview() {
    const [campaign, config, dry, plan, email, kingschat] = await Promise.all([getCampaign(), getConfig(), getDryRun(), kv.get<Plan>(k("plan")), countRows("email"), countRows("kingschat")]);
    const [ready, blockedEmail, blockedKc, ...reports] = await Promise.all([
      readiness(config), kv.get<string>(k("blocked:email")), kv.get<string>(k("blocked:kingschat")), ...REPORTS.map((r) => kv.scard(k(`rep:${r}`))),
    ]);
    const now = Date.now();
    const design = await season.design().catch(() => null);
    const w = season.window;
    const planned = !!campaign && plan?.run === campaign.run && plan.done;
    const left = email.queued + email.sending + kingschat.queued + kingschat.sending;
    const phase: Phase = !campaign ? "draft"
      : campaign.status === "cancelled" ? "cancelled"
        : planned && !left ? (email.expired + kingschat.expired ? "expired" : "done")
          : now >= (campaign ? endOf(campaign) : w.end) ? "expired"
            : campaign.status === "paused" ? "paused"
              : now < campaign.startsAt ? "scheduled" : "sending";
    return {
      phase, campaign, config, dryRun: dry, dryRunValid: !!dry?.finishedAt && now - dry.finishedAt <= DRY_RUN_VALID_MS,
      plan: { done: planned, read: plan && plan.run === campaign?.run ? plan.read : 0 },
      counts: { email, kingschat }, reports: Object.fromEntries(REPORTS.map((r, i) => [r, Number(reports[i])])) as Record<(typeof REPORTS)[number], number>,
      blocked: { email: blockedEmail, kingschat: blockedKc }, ...ready,
      environment: environment(), window: w, latestEnd: season.latestEnd, endsAt: campaign ? endOf(campaign) : w.end, timeZone: CAMPAIGN_TIME_ZONE, now,
      perHour: season.perHour ?? { email: Math.round(3_600_000 / PACE.email.everyMs), kingschat: Math.round(3_600_000 / PACE.kingschat.everyMs) },
      from: process.env.MAIL_FROM ?? null, artwork: design ? { revision: design.revision, approved: !design.problem } : null,
    };
  }

  /** Who failed or is uncertain, by account id, for a person to look into. */
  async function listRows(ch: CardChannel, state: "failed" | "unknown", max = 200): Promise<Array<{ uid: string; reason: string; at: number }>> {
    const uids = ((await kv.smembers(k(`st:${ch}:${state}`))) ?? []).map(String).slice(0, max);
    const rows = await Promise.all(uids.map((uid) => kv.hget<Row>(k(`rows:${ch}`), uid)));
    return uids.flatMap((uid, i) => (rows[i]?.s === state ? [{ uid, reason: rows[i]!.r ?? "", at: rows[i]!.t }] : []));
  }

  /** What everyone will get, with a made-up name. Changes nothing. */
  async function samples(name?: string) {
    const design = await season.design();
    const who = design.resolveName({ firstName: name ?? "Amara" });
    if (name && !who.fallback && !design.drawable(who.name)) throw new CannotDraw();
    const g = await design.greet(who.name);
    const origin = siteOrigin();
    const cardUrl = `${origin}/card/example`;
    const m = g.mail({ origin, cardUrl, unsubscribeUrl: `${origin}/unsubscribe?t=example` });
    return { ...who, jpeg: g.jpeg, alt: g.alt, subject: m.subject, text: m.text, html: m.html, contentId: m.attachments[0].contentId, kingschat: g.chat({ origin, cardUrl }) };
  }

  /** Everyone's result for the report, by account id. No address, KingsChat id, name or link. */
  async function report(): Promise<Array<{ uid: string; channel: CardChannel; status: RowState; reason: string; delivery: string; tries: number; at: number }>> {
    const [reps, ...tables] = await Promise.all([
      Promise.all(REPORTS.map(async (r) => new Set(((await kv.smembers(k(`rep:${r}`))) ?? []).map(String)))),
      ...CARD_CHANNELS.map((ch) => kv.hgetall<Record<string, Row>>(k(`rows:${ch}`))),
    ]);
    return CARD_CHANNELS.flatMap((channel, i) =>
      Object.entries(tables[i] ?? {}).map(([uid, r]) => ({
        uid, channel, status: r.s, reason: r.r ?? "", tries: r.n, at: r.t,
        delivery: channel === "email" ? REPORTS.filter((_, n) => reps[n].has(uid)).join(" ") : "",
      })),
    );
  }

  /* ----------------------------- reports and upkeep ------------------------- */

  /** Resend's word on one card. Accepted is not delivered: they are counted apart. */
  async function applyReport(env: string, uid: string, resendId: string, type: string): Promise<void> {
    if (!(REPORTS as readonly string[]).includes(type)) return;
    const row = await kv.hget<Row>(cards.keyIn(env, "rows:email"), uid);
    if (row?.id === resendId) await kv.sadd(cards.keyIn(env, `rep:${type}`), uid);
  }

  /** Account deletion: the card and its link go; the counts keep a nameless place. */
  async function forget(uid: string): Promise<number> {
    const env = environment();
    let removed = (await cards.deleteCard(env, uid)) ? 1 : 0;
    const nobody = `gone-${randomBytes(9).toString("hex")}`;
    for (const ch of CARD_CHANNELS) {
      const row = await kv.hget<Row>(k(`rows:${ch}`), uid);
      if (!row) continue;
      const open = row.s === "queued" || row.s === "sending";
      const next: Row = { s: open ? "skipped" : row.s, a: row.a, n: row.n, t: row.t, r: open ? "deleted" : row.r };
      await kv.zrem(k(`due:${ch}`), uid);
      await kv.hdel(k(`rows:${ch}`), uid);
      if (row.d) await kv.hdel(k(`contact:${ch}`), row.d);
      await kv.srem(k(`st:${ch}:${bucketOf(row)}`), uid);
      await kv.hset(k(`rows:${ch}`), { [nobody]: JSON.stringify(next) });
      await kv.sadd(k(`st:${ch}:${bucketOf(next)}`), nobody);
      removed++;
    }
    for (const r of REPORTS) if (Number(await kv.srem(k(`rep:${r}`), uid))) await kv.sadd(k(`rep:${r}`), nobody);
    const config = await getConfig();
    if ([config.kcSender, ...config.testers, ...config.excluded].includes(uid)) {
      const not = (x: string) => x !== uid;
      await kv.set(k("config"), JSON.stringify({ ...config, kcSender: config.kcSender === uid ? null : config.kcSender, testers: config.testers.filter(not), excluded: config.excluded.filter(not) }));
      removed++;
    }
    return removed;
  }

  /** Daily: pictures past 30 days; and, 60 days after the last day it could send, who was sent what. */
  async function purge(now = Date.now()): Promise<{ cards: number; records: boolean }> {
    const pictures = await cards.purgeCards(environment(), now);
    if (now < season.latestEnd + KEEP_MS || !(await kv.exists(k("campaign"), k("config"), k("dry")))) return { cards: pictures, records: false };
    const names = [...STATES, ...SKIPS.map((r) => `skipped:${r}`)];
    const keys = ["campaign", "config", "dry", "plan", "first", ...REPORTS.map((r) => `rep:${r}`), ...CARD_CHANNELS.flatMap((ch) => [`rows:${ch}`, `due:${ch}`, `contact:${ch}`, `blocked:${ch}`, ...names.map((n) => `st:${ch}:${n}`)])];
    await kv.del(...keys.map(k));
    return { cards: pictures, records: true };
  }

  return { season, cards, getCampaign, getConfig, getDryRun, readiness, saveConfig, dryRun, confirmCampaign, controlCampaign, retryFailed, run, sendTest, overview, listRows, samples, applyReport, forget, purge, report };
}
