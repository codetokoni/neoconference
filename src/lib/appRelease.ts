// src/lib/appRelease.ts
//
// The Android app's newest version on the LoveWorld AppStore, and the oldest
// one still allowed to join meetings.
//
// A meeting link on a phone opens whatever NeoConference app is installed;
// nothing in an old app tells its owner a newer one exists. So joining asks:
// an app older than MIN_APP_VERSION (or one too old to say its version at
// all — 1.2.3 and earlier) is refused with a message telling them to
// update, which every app version shows as the join failure. From 1.2.5 the
// app also reads GET /api/app/latest itself and offers the update.
//
// Release steps: after a new version is live on the store, set
// LATEST_APP_VERSION here; raise MIN_APP_VERSION only when older apps must
// stop joining. APP_MIN_VERSION in Vercel overrides the minimum without a
// code change (e.g. "0" to let every app in again during an event).
// Between the minimum and the newest, an app is nudged: told once a day,
// with Try again letting it in (shouldNudgeUpdate). SCHEDULED_MIN raises
// the minimum on a date, after a week of nudges.

import { BRAND } from "@/lib/brand";
// 1.2.19 live on the LoveWorld AppStore, 2026-11-21: someone allowed to
// talk while the meeting is locked gets the microphone only.
// 1.2.18 live on the LoveWorld AppStore, 2026-11-21: "Mute all" (once) and
// "Lock" / "Unlock" (microphone, camera and screen) in the meeting bar.
// 1.2.17 live on the LoveWorld AppStore, 2026-11-21: the same app as 1.2.16,
// released after #629 (no host can demote the meeting owner, on the server).
// 1.2.16 live on the LoveWorld AppStore, 2026-11-21 (a "Full name for
// attendance" before joining; the Owner, Hosts and Moderators pinned at the
// top of the meeting; locked participant microphones; a failed address
// lookup says it is the network's DNS). 1.2.15 was built but never published.
// 1.2.14 live on the LoveWorld AppStore, 2026-11-20 (meeting feedback: Send
// feedback in More, "How was the meeting?" after leaving, a Feedback section
// on Manage). 1.2.13 earlier that day (Enter meeting first from History and
// its report; Call people in, in the room; durations in days and hours).
// 1.2.12 2026-11-06 (meeting layout: the bars
// have their own space, tiles a menu button, a tap always brings the
// controls back). 1.2.11 earlier that day (asks to update on every
// screen, signed out too, and requires it below the minimum). 1.2.10 earlier
// that day (hosts make hosts; a meeting says "You were signed out" rather
// than "A host took you out").
// 1.2.9 2026-11-03 (says why it was signed out, Device sessions; 1.2.8
// earlier that day, invites carry the app download link; 1.2.7 2026-10-20;
// 1.2.6, the NeoLinguaMeet rename, 2026-10-19).
// 1.2.29 live on the LoveWorld AppStore, 2027-01-01: Presenter View and
// Video Effects (#784), and sharing is always the entire screen.
// 1.2.28 live on the LoveWorld AppStore, 2026-12-22: the app no longer closes
// while joining a busy meeting (#773), and short links open it on Android 11
// and older.
// 1.2.27 live on the LoveWorld AppStore, 2026-12-15: each join reports what
// it saw (/api/app/join-report), and caught errors are no longer "crashes".
// 1.2.26 live on the LoveWorld AppStore, 2026-12-10: a shared screen gets the
// whole stage, and the Owner, Hosts and Moderators come first in the list.
// 1.2.25 live on the LoveWorld AppStore, 2026-12-05: each caption's language
// goes with it to be translated, so Neo Translate need not guess it.
// 1.2.24 live on the LoveWorld AppStore, 2026-12-04: translations heard in
// the speaker's own voice, or a natural one where the owner has it.
// 1.2.23 live on the LoveWorld AppStore, 2026-12-04: Record says when nobody
// has a mic or camera on yet, and Stop says when nothing was recorded.
// 1.2.22 live on the LoveWorld AppStore, 2026-12-03: Record in the meeting's
// More menu for Hosts and Moderators, and More scrolls.
// 1.2.21 live on the LoveWorld AppStore, 2026-11-23: Change my name in the
// meeting, and the church or group picked on joining (1.2.20 earlier that
// day: big-meeting receiving, and Meeting full when LiveKit refuses a join).
export const LATEST_APP_VERSION = "1.2.29";
// Raised by the owner on 2026-11-21 from 1.2.4 to 1.2.16, the day it went
// live, so every app join confirms a full name for attendance (#677). Apps
// below it are refused with app_update_required; APP_MIN_VERSION in Vercel
// lowers it again without a code change.
export const MIN_APP_VERSION = "1.2.16";

/**
 * From this date the minimum rises and older apps must update. Until then
 * an app it will shut out is told once a day at join, and let in on Try
 * again (shouldNudgeUpdate).
 *
 * Set on 2026-10-18 to 1.2.5 (53 people joined from 1.2.4 that week, which
 * has no update pop-up); raised by the owner on 2026-10-20 to 1.2.7, the
 * NeoLinguaMeet app, so every app follows the server to the new domain and
 * Clerk's new address before the switch (docs/runbooks/rebrand-neolinguameet.md).
 */
export const SCHEDULED_MIN = { version: "1.2.7", from: Date.parse("2026-10-25T00:00:00Z") };

export function minAppVersion(now: number = Date.now()): string {
  const env = (process.env.APP_MIN_VERSION || "").trim();
  if (/^\d+(\.\d+){0,3}$/.test(env)) return env;
  return now >= SCHEDULED_MIN.from && compareVersions(SCHEDULED_MIN.version, MIN_APP_VERSION) > 0
    ? SCHEDULED_MIN.version
    : MIN_APP_VERSION;
}

/** -1, 0 or 1, comparing dotted version numbers ("1.2.10" > "1.2.9"). */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
  const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The app version in a join's client string ("android 1.2.4+5218 OPPO …"). */
export function appVersionOf(client: string): string | null {
  const m = /^(?:android|ios)\s+(\d+(?:\.\d+){0,3})/i.exec(client.trim());
  return m ? m[1] : null;
}

/** Short enough to type: redirects to the store page (src/app/download). */
export const UPDATE_URL = `${BRAND.origin}/download`;

/**
 * Old apps show this as plain text, so it spells out the steps. Downloads go
 * through the LoveWorld AppStore (APP_STORE_URL, behind /download) so they
 * are counted there; its KingsChat sign-in is the quickest.
 */
export const UPDATE_MESSAGE =
  `A new version of ${BRAND.name} is available. To update: on this phone, open ${BRAND.domain}/download, ` +
  "sign in to the LoveWorld AppStore with KingsChat and tap Download. Then open the meeting link again. " +
  "You can also join from a web browser.";

/**
 * Whether a join must update the app first. Only app requests are judged:
 * the app signs its calls with `Authorization: Bearer`, the website with
 * its cookie. An app that sends no version is 1.2.3 or older.
 */
export function needsAppUpdate(input: { authorization: string | null; client: string }): boolean {
  if (!/^Bearer\s+\S/i.test(input.authorization || "")) return false;
  const version = appVersionOf(input.client);
  if (!version) return compareVersions("1.2.3", minAppVersion()) < 0;
  return compareVersions(version, minAppVersion()) < 0;
}

/**
 * The first version with its own update pop-up (GET /api/app/latest). An
 * app this new or newer hears of an update from that, so joining never
 * holds it up; and the nudge's "from 25 October older apps cannot join"
 * is only true below it.
 */
export const FIRST_APP_WITH_UPDATE_PROMPT = "1.2.5";

/**
 * An app still allowed to join, older than LATEST_APP_VERSION, and too old
 * to say so itself (1.2.4 has no update pop-up). Joining tells it — once a
 * day (claimNudge), and Try again on its failure screen goes straight in.
 */
export function shouldNudgeUpdate(input: { authorization: string | null; client: string }): boolean {
  if (!/^Bearer\s+\S/i.test(input.authorization || "")) return false;
  const version = appVersionOf(input.client);
  if (!version || compareVersions(version, minAppVersion()) < 0) return false;
  if (compareVersions(version, LATEST_APP_VERSION) >= 0) return false;
  // Too old to say so itself — or about to be shut out by the scheduled
  // minimum, which its own pop-up never mentions.
  const shutOutSoon = Date.now() < SCHEDULED_MIN.from && compareVersions(version, SCHEDULED_MIN.version) < 0;
  return compareVersions(version, FIRST_APP_WITH_UPDATE_PROMPT) < 0 || shutOutSoon;
}

/**
 * Shown by every app as the join failure, above its Try again button. The
 * cut-off is only mentioned while it is still ahead.
 */
export function nudgeMessage(now: number = Date.now()): string {
  const cutOff = now < SCHEDULED_MIN.from ? ", and from 25 October older apps cannot join" : "";
  return (
    `${BRAND.name} ${LATEST_APP_VERSION} is ready${cutOff}. To update: on this phone, open ${BRAND.domain}/download, ` +
    "sign in to the LoveWorld AppStore with KingsChat and tap Download. To join this meeting now, tap Try again."
  );
}

/** One nudge per person per 20 hours: the first join is told, the rest go in. */
export const NUDGE_TTL_SECONDS = 20 * 60 * 60;

export function nudgeKey(userId: string): string {
  return `neo:app:nudged:${userId}`;
}

/**
 * Clerk's Frontend API address, as the publishable key names it
 * (pk_live_<base64 of "clerk.neolinguameet.com$">). The app asks for it so
 * that changing Clerk's domain — a new key in Vercel — moves the app too.
 * Null when there is no key, or it is not one.
 */
export function clerkFrontendApi(key: string = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || ""): string | null {
  const m = /^pk_(?:live|test)_([A-Za-z0-9+/=]+)$/.exec(key.trim());
  if (!m) return null;
  try {
    const host = atob(m[1]).replace(/\$$/, "");
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(host) ? `https://${host}` : null;
  } catch {
    return null;
  }
}
