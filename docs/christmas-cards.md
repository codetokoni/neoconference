# Christmas cards 2026

Every eligible account gets one card with their name on it: by email (the card is in the message) and by KingsChat (a greeting with a private link). The code ships as a **draft**. Nothing is queued or sent until the platform owner confirms it.

**Admin path:** Admin → Communication → Christmas cards (`/admin/communication?tab=christmas`)

## Who can do what

| Action | Who |
| --- | --- |
| See the page, count recipients, pause, cancel | anyone with `notifications:send` |
| Setup, tests, send now, schedule, resume, retry failed | the platform owner, with a fresh authenticator code |

## Turning it on

1. Deploy this branch to production, then open the admin path above.
2. **Setup:** name test accounts, and the KingsChat sender. The sender is the account whose own KingsChat sends the cards. It must have signed in here with KingsChat, and its owner should agree first. No sender is chosen for you.
3. Send one `[Test]` email and one `[Test]` KingsChat message. KingsChat stays "not ready" until it accepts one from the chosen sender. Check that both arrive.
4. **Count recipients.** This sends nothing and is good for one hour.
5. **Send now**, or **Schedule** a time on 25 December, Lagos time. Type the confirmation words. Keep the page open to finish sooner.

Cards only go out between 00:00 and 24:00 on 25 December 2026 in Lagos (UTC+1). Anything left after that becomes "expired"; it does not roll over.

If only one channel is ready, send that one. Confirm again later to add the other: nobody gets a second message.

## Speed

Email 2 a second, KingsChat 1 a second (`PACE` in `src/lib/comms/greetings/engine.ts`, shared with [New Year 2027](new-year-2027.md)). The 30-second scheduler tick alone sends for about 6 seconds of each 30, so roughly 1,500 emails and 750 KingsChat messages an hour. With the admin page open it sends almost all the time.

## Settings used (names only)

Existing: `RESEND_API_KEY`, `MAIL_FROM`, `RESEND_WEBHOOK_SECRET` (for delivered and bounced counts), `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `KV_REST_API_URL`, `KV_REST_API_TOKEN`, `CLERK_SECRET_KEY`, `KINGSCHAT_CLIENT_ID`, `DISPATCH_SECRET`, `CRON_SECRET`, `PLATFORM_OWNER_EMAILS`.
Optional: `COMMS_SIGNING_KEY` (otherwise links are signed with a key made from `CLERK_SECRET_KEY`). Changing whichever signs them breaks links already sent. Nothing new is required.

## Tests and dry run

```
npm run test:smoke -- christmas     # 25 checks, all providers faked
npm run test:smoke                  # everything
```

The dry run is **Count recipients** on the admin page (`POST /api/admin/comms/christmas {"action":"dryRun","restart":true}`, repeated without `restart` until `finishedAt` is set).

## How it stays at one message each

- One row per person and channel, created with `HSETNX`, for each environment.
- One row per address or KingsChat id, so two accounts with the same contact get one card.
- An attempt is claimed, and the row says "sending", before the provider is called. If the answer never comes, the row becomes **unknown** and is never sent again automatically.
- Only what the provider clearly refused can be retried. Email and KingsChat never affect each other.
- "Accepted" means the provider took it. "Delivered" comes from Resend's webhook; KingsChat does not report delivery.

## Greetings preference

A new optional category in notification settings, for email and KingsChat, also turned off by the unsubscribe link in the email. Until someone sets it, it follows announcements: announcements off by email means no greeting by email.

## Private card links

`/card/<token>` works for 30 days, then the daily `/api/cron/comms` job deletes the picture. Only a digest of the token is stored. Opening a card records nothing in the app. The hosting provider's own request logs do include the path.

On Android 11 and older, the NeoLinguaMeet app claims every address on the site, so a card link can open the app's home screen instead of the card. The email still shows the card itself. Android 12 and later open the card in the browser.

## Data and rollback

There is no database migration. Everything is under `neo:xmas:<environment>:2026:*` in Redis and `christmas/2026/` in R2.

To roll back: press **Cancel the rest**, then deploy the previous version. Links already sent stop working while the old version is live. The Redis keys can stay; to remove them, delete that prefix and the R2 folder. If the campaign may run again on the same day, keep the keys, since they are what stops a second message.
