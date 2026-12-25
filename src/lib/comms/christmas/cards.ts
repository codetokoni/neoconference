// src/lib/comms/christmas/cards.ts
//
// One person's Christmas card: drawn once, kept in R2 under a random key, and
// opened with a secret link (/card/<token>) for 30 days.
//
//   neo:xmas:<env>:2026:cards          hash  uid -> { v, obj, dig, name, exp }
//   neo:xmas:<env>:2026:card:<digest>  JSON  { uid, obj, alt, exp }  (expires by itself)
//   neo:xmas:<env>:2026:cards:exp      zset  uid by expiry, for the daily purge
//
// The token is derived from a server secret, so a retry sends the same link;
// only its digest is stored. <env> is in both the key and the token: a
// preview deployment's card does not open on the live site.

import { randomBytes, hkdfSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND, siteOrigin } from "@/lib/brand";
import { kv } from "@/lib/kv";
import { deleteObject, getObjectBytes, putObject } from "@/lib/r2";
import { CARD_TTL_MS, cardToken, isCardToken, isJpeg, personalize, tokenDigest, type CardCopy } from "@/lib/comms/christmas/core";

export const PRODUCT = "neolinguameet";
export const YEAR = 2026;
export const ASSETS = join(process.cwd(), "assets", "christmas");

/** production, preview, development or test: each has its own campaign. */
export const environment = (): string => process.env.VERCEL_ENV || process.env.NODE_ENV || "development";
export const keyIn = (env: string, name: string): string => `neo:xmas:${env}:${YEAR}:${name}`;

export interface CardRecord {
  v: string;
  obj: string;
  dig: string;
  name: string;
  exp: number;
}
interface OpenCard {
  uid: string;
  obj: string;
  alt: string;
  exp: number;
}
export interface Card {
  copy: CardCopy;
  jpeg: Buffer;
  url: string;
}

export const hasCardSecret = (): boolean => (process.env.COMMS_SIGNING_KEY || process.env.CLERK_SECRET_KEY || "").length >= 16;

function secret(): string {
  const s = process.env.COMMS_SIGNING_KEY || process.env.CLERK_SECRET_KEY;
  if (!s) throw new Error("COMMS_SIGNING_KEY or CLERK_SECRET_KEY must be set to make card links");
  return Buffer.from(hkdfSync("sha256", s, "neo-comms", "christmas-card", 32)).toString("base64url");
}

const tokenFor = (env: string, uid: string, v: string) => cardToken(secret(), { environment: env, productId: PRODUCT, year: YEAR, accountId: uid, version: v });

/**
 * The drawing code and its native module, only when a card is needed: this
 * file is reached from the scheduler tick that also rings meetings, and a
 * module that will not load must not take that down.
 */
export const renderer = () => import("@/lib/comms/christmas/render");

let logo: Buffer | null = null;
export async function drawCard(name: string): Promise<{ copy: CardCopy; jpeg: Buffer }> {
  logo ??= readFileSync(join(ASSETS, "neolinguameet.svg"));
  const copy = personalize(name, BRAND.name);
  const jpeg = await (await renderer()).renderCard(copy, logo, ASSETS);
  if (!isJpeg(jpeg)) throw new Error("The card did not render");
  return { copy, jpeg };
}

/**
 * The person's card, made on first use. Email and KingsChat share it, and a
 * retry gets the same picture, wording and link even if the name on the
 * account has changed since. Two at once: one is kept, the other thrown away.
 */
export async function ensureCard(env: string, uid: string, name: string, now = Date.now()): Promise<Card> {
  const cards = keyIn(env, "cards");
  const open = async (r: CardRecord, jpeg?: Buffer): Promise<Card> => ({
    copy: personalize(r.name, BRAND.name),
    jpeg: jpeg ?? Buffer.from(await getObjectBytes(r.obj)),
    url: `${siteOrigin()}/card/${tokenFor(env, uid, r.v)}`,
  });
  const have = await kv.hget<CardRecord>(cards, uid);
  if (have && have.exp > now) {
    await publish(env, uid, have);
    return open(have);
  }
  if (have) await deleteCard(env, uid);
  const { jpeg } = await drawCard(name);
  const v = "v" + randomBytes(12).toString("hex");
  const record: CardRecord = {
    v,
    obj: `christmas/${YEAR}/${randomBytes(24).toString("hex")}.jpg`,
    dig: tokenDigest(tokenFor(env, uid, v)),
    name,
    exp: now + CARD_TTL_MS,
  };
  await putObject(record.obj, jpeg, "image/jpeg", { cacheControl: "private, no-store" });
  if (!Number(await kv.hsetnx(cards, uid, JSON.stringify(record)))) {
    await deleteObject(record.obj).catch(() => undefined);
    const winner = await kv.hget<CardRecord>(cards, uid);
    if (!winner) throw new Error("The card was removed while it was being made");
    await publish(env, uid, winner);
    return open(winner);
  }
  await publish(env, uid, record);
  return open(record, jpeg);
}

/** Make the link work. Repeated on every use, in case the first time was cut short. */
async function publish(env: string, uid: string, r: CardRecord): Promise<void> {
  const left = Math.ceil((r.exp - Date.now()) / 1000);
  if (left <= 0) return;
  await kv.zadd(keyIn(env, "cards:exp"), { score: r.exp, member: uid });
  await kv.set(keyIn(env, `card:${r.dig}`), JSON.stringify({ uid, obj: r.obj, alt: personalize(r.name, BRAND.name).alt, exp: r.exp } satisfies OpenCard), { ex: left });
}

/** What a link opens; null for a wrong, expired or withdrawn one alike. */
export async function openCard(token: unknown, now = Date.now()): Promise<OpenCard | null> {
  if (!isCardToken(token)) return null;
  const c = await kv.get<OpenCard>(keyIn(environment(), `card:${tokenDigest(token)}`));
  return c && c.exp > now ? c : null;
}

export async function deleteCard(env: string, uid: string): Promise<boolean> {
  const r = await kv.hget<CardRecord>(keyIn(env, "cards"), uid);
  if (!r) return false;
  await kv.del(keyIn(env, `card:${r.dig}`)); // the link first
  await deleteObject(r.obj);
  await kv.hdel(keyIn(env, "cards"), uid);
  await kv.zrem(keyIn(env, "cards:exp"), uid);
  return true;
}

/** Daily: remove the pictures whose links have run out. */
export async function purgeCards(env: string, now = Date.now(), max = 200): Promise<number> {
  const uids = ((await kv.zrange(keyIn(env, "cards:exp"), "-inf" as never, now as never, { byScore: true, offset: 0, count: max } as never)) ?? []).map(String);
  let n = 0;
  for (const uid of uids) {
    if (await deleteCard(env, uid)) n++;
    else await kv.zrem(keyIn(env, "cards:exp"), uid);
  }
  return n;
}
