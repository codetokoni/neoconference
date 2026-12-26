// src/lib/comms/inboxFull.ts
//
// One time only: skip the inboxes that bounced as full before the webhook
// began marking them (the 2026 Christmas cards). Their reports are in the
// delivery log; a card's report names the account, not the address, so the
// address is looked up. New full inboxes are marked by the webhook.

import { clerkClient } from "@clerk/nextjs/server";
import { kv } from "@/lib/kv";
import { INBOX_FULL_MS, listDeliveryEvents, markInboxFull } from "@/lib/comms/log";
import { toRecipient } from "@/lib/comms/audience";

const DONE = "neo:comms:inbox-full:backfilled";

/** How many addresses were looked at; null when it has already run. If a lookup fails it runs again next time. */
export async function backfillFullInboxes(): Promise<number | null> {
  if (await kv.get(DONE)) return null;
  const events = (await listDeliveryEvents({ status: "bounced", limit: 1000 })).filter(
    (e) => /inbox was full|mailbox\s*full/i.test(e.reason ?? "") && e.ts > Date.now() - INBOX_FULL_MS,
  );
  const at = new Map<string, number>();
  const byUser = new Map<string, number>();
  const latest = (m: Map<string, number>, key: string, ts: number) => m.set(key, Math.max(ts, m.get(key) ?? 0));
  for (const e of events) {
    if (e.to.includes("@")) for (const addr of e.to.split(", ")) latest(at, addr, e.ts);
    else if (e.userId) latest(byUser, e.userId, e.ts);
  }
  const ids = [...byUser.keys()];
  const users = (await clerkClient()).users;
  for (let i = 0; i < ids.length; i += 100) {
    const res = (await users.getUserList({ userId: ids.slice(i, i + 100), limit: 100 } as never)) as unknown as { data: Parameters<typeof toRecipient>[0][] };
    for (const u of res.data) {
      const { email } = toRecipient(u);
      if (email) latest(at, email, byUser.get(u.id)!);
    }
  }
  await Promise.all([...at].map(([email, ts]) => markInboxFull(email, ts)));
  await kv.set(DONE, JSON.stringify({ at: Date.now(), addresses: at.size }));
  return at.size;
}
