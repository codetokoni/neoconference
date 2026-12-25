// src/lib/kingschat-send.ts
//
// Server-side "send a KingsChat message to someone" helper.
//
// Matches KingsChat's own web SDK (kingschat-web-sdk 0.1.0,
// dist/api/message.api.js and dist/api/token.api.js), which is the only
// authoritative description of their API we have:
//
//   send     POST https://connect.kingsch.at/api/users/{recipientKcId}/new_message
//            Authorization: Bearer <SENDER's access token>
//            { "message": { "body": { "text": { "body": "<text>" } } } }
//
//   refresh  POST https://connect.kingsch.at/oauth2/token   (JSON body)
//            { client_id, grant_type: "refresh_token", refresh_token }
//            -> { access_token, refresh_token, expires_in_millis }
//
// A KingsChat message goes FROM the person whose token signs the request
// TO the user named in the path. The previous version of this file got
// that backwards: it signed with the recipient's own token and named no
// recipient at all, posting to a guessed /developer/api/send-message with
// a guessed payload, and every invite came back SEND_FAILED.
//
// So an invite is sent from the inviting host's KingsChat account, which
// means the host must have signed in here with KingsChat at least once
// (that is when their tokens are stored — see /api/auth/kingschat/callback).
// The recipient must also have signed in once, because that is the only
// way we learn their KingsChat user id.

import { randomBytes } from 'node:crypto';
import { kv } from '@/lib/kv';
import { loadKcTokens, saveKcTokens, type KcTokens } from '@/lib/kc-tokens';
import { retryAfterMs } from '@/lib/comms/christmas/core';

const KC_API = (process.env.KINGSCHAT_API_BASE || 'https://connect.kingsch.at').replace(/\/+$/, '');

const REFRESH_LEAD_MS = 60_000; // Refresh 60 s before actual expiry.

export type KcSendResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'sender_not_linked' | 'refresh_failed' | 'send_failed';
      status?: number;
      body?: string;
    };

/**
 * Refresh an access token using the stored refresh token.
 * Returns the fresh tokens (already persisted via saveKcTokens) or null.
 */
async function refreshKcAccessToken(
  clerkUserId: string,
  tokens: KcTokens,
): Promise<KcTokens | null> {
  if (!tokens.refreshToken) return null;
  const clientId = process.env.KINGSCHAT_CLIENT_ID;
  if (!clientId) {
    console.warn('[kc-send] KINGSCHAT_CLIENT_ID missing; cannot refresh');
    return null;
  }
  try {
    const r = await fetch(KC_API + '/oauth2/token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: clientId,
        grant_type: 'refresh_token',
        refresh_token: tokens.refreshToken,
      }),
      cache: 'no-store',
    });
    if (!r.ok) {
      const t = await r.text().catch(() => '');
      console.warn('[kc-send] refresh failed', r.status, t.slice(0, 200));
      return null;
    }
    const j = (await r.json()) as {
      access_token?: string;
      refresh_token?: string;
      expires_in_millis?: number;
      expires_in?: number;
    };
    if (!j.access_token) return null;
    // KingsChat reports milliseconds; expires_in (seconds) is kept only as
    // a fallback in case that ever changes. An hour if neither is given.
    const lifetimeMs =
      j.expires_in_millis ?? (j.expires_in ? j.expires_in * 1000 : 3_600_000);
    const fresh: KcTokens = {
      accessToken: j.access_token,
      refreshToken: j.refresh_token || tokens.refreshToken,
      expiresAt: Date.now() + lifetimeMs,
    };
    await saveKcTokens(clerkUserId, fresh);
    return fresh;
  } catch (err) {
    console.warn('[kc-send] refresh threw', err);
    return null;
  }
}

/**
 * Refresh once however many senders ask at the same moment. KingsChat may
 * hand out a new refresh token with each refresh, so two at once could leave
 * the older one saved. Whoever does not get the lock waits for the winner's
 * tokens. If the lock itself cannot be reached, refresh as before.
 */
async function refreshOnce(clerkUserId: string, tokens: KcTokens): Promise<KcTokens | null> {
  const lock = `neo:kc:refresh:${clerkUserId}`;
  const mine = `r${randomBytes(8).toString('hex')}`;
  for (let i = 0; i < 24; i++) {
    let got: unknown;
    try {
      got = await kv.set(lock, mine, { nx: true, ex: 20 });
    } catch {
      return refreshKcAccessToken(clerkUserId, tokens);
    }
    if (got === 'OK') {
      try {
        const now = await loadKcTokens(clerkUserId);
        if (now?.accessToken && now.expiresAt - REFRESH_LEAD_MS > Date.now()) return now;
        return await refreshKcAccessToken(clerkUserId, now ?? tokens);
      } finally {
        if ((await kv.get(lock).catch(() => null)) === mine) await kv.del(lock).catch(() => 0);
      }
    }
    await new Promise((r) => setTimeout(r, 250));
    const now = await loadKcTokens(clerkUserId);
    if (now?.accessToken && now.expiresAt - REFRESH_LEAD_MS > Date.now()) return now;
  }
  return null;
}

/**
 * A usable KingsChat access token for an account, refreshing it when near
 * expiry. Also used to read people's KingsChat names (kcNameBackfill.ts).
 */
export async function senderToken(
  senderClerkId: string,
): Promise<{ token: string } | { reason: 'sender_not_linked' | 'refresh_failed' }> {
  let tokens = await loadKcTokens(senderClerkId);
  if (!tokens?.accessToken) return { reason: 'sender_not_linked' };

  if (!tokens.expiresAt || Date.now() >= tokens.expiresAt - REFRESH_LEAD_MS) {
    if (!tokens.refreshToken) return { reason: 'sender_not_linked' };
    const refreshed = await refreshOnce(senderClerkId, tokens);
    if (!refreshed) return { reason: 'refresh_failed' };
    tokens = refreshed;
  }
  return { token: tokens.accessToken };
}

/**
 * Send `message` from the KingsChat account of `senderClerkId` to the
 * KingsChat user `recipientKcId`.
 */
export async function sendKcMessage(
  senderClerkId: string,
  recipientKcId: string,
  message: string,
): Promise<KcSendResult> {
  if (!senderClerkId || !recipientKcId || !message.trim()) {
    return { ok: false, reason: 'send_failed', body: 'missing_sender_recipient_or_message' };
  }

  const auth = await senderToken(senderClerkId);
  if ('reason' in auth) return { ok: false, reason: auth.reason };

  try {
    const r = await fetch(
      KC_API + '/api/users/' + encodeURIComponent(recipientKcId) + '/new_message',
      {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + auth.token,
        },
        body: JSON.stringify({ message: { body: { text: { body: message } } } }),
        cache: 'no-store',
      },
    );
    if (!r.ok) {
      const body = (await r.text().catch(() => '')).slice(0, 200);
      // Logged, because the caller only passes a reason word back to the
      // page — the old sender failed for days with nothing recorded.
      console.error('[kc-send] KingsChat refused the message', r.status, body);
      // 401 means the sender's grant is gone: they need to sign in with
      // KingsChat again before invites can go out from their account.
      if (r.status === 401) {
        return { ok: false, reason: 'sender_not_linked', status: 401, body };
      }
      return { ok: false, reason: 'send_failed', status: r.status, body };
    }
    return { ok: true };
  } catch (err) {
    const body = err instanceof Error ? err.message : String(err);
    console.error('[kc-send] KingsChat send threw', body);
    return { ok: false, reason: 'send_failed', body };
  }
}

/** What KingsChat answered. `status` null: no answer, so it may or may not have gone. */
export type KcAnswer = { status: number | null; retryAfter?: number } | { notSent: 'sender_not_linked' | 'refresh_failed' };

/**
 * One text message, with KingsChat's answer as it was, for a sender that must
 * tell "no" from "no answer". Never logs the message or who it was for.
 */
export async function postKcMessage(senderClerkId: string, recipientKcId: string, message: string, timeoutMs = 15_000): Promise<KcAnswer> {
  const auth = await senderToken(senderClerkId);
  if ('reason' in auth) return { notSent: auth.reason };
  try {
    const r = await fetch(KC_API + '/api/users/' + encodeURIComponent(recipientKcId) + '/new_message', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth.token },
      body: JSON.stringify({ message: { body: { text: { body: message } } } }),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const wait = retryAfterMs(r.headers.get('retry-after'));
    return { status: r.status, ...(wait !== undefined ? { retryAfter: wait } : {}) };
  } catch {
    return { status: null };
  }
}

/** The KingsChat user id on an account already read from Clerk. */
export function kcIdOf(u: { publicMetadata?: unknown; externalId?: string | null }): string | null {
  const id = (u.publicMetadata as { kingschat?: { id?: unknown } } | null | undefined)?.kingschat?.id;
  if (id) return String(id);
  return u.externalId?.startsWith('kc:') ? u.externalId.slice(3) : null;
}

/**
 * The KingsChat user id recorded for a Clerk user when they signed in
 * with KingsChat, or null if they never have.
 */
export async function kcIdForClerkUser(clerkUserId: string): Promise<string | null> {
  const { clerkClient } = await import('@clerk/nextjs/server');
  try {
    const cc = await clerkClient();
    const u = await cc.users.getUser(clerkUserId);
    // Every KingsChat sign-in also sets externalId to "kc:<id>".
    return kcIdOf(u);
  } catch (err) {
    console.warn('[kc-send] could not read KingsChat id for user', err);
    return null;
  }
}
