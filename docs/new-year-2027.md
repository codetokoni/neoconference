# Happy New Year 2027

Every eligible account gets one card with their name on it: by email (the card is in the message) and by KingsChat (a greeting with a private link). The code ships as a **draft**. Nothing is queued or sent until the platform owner confirms it.

**Admin path:** Admin → Communication → New Year 2027 (`/admin/communication?tab=new-year`)

It is the Christmas card system ([christmas-cards.md](christmas-cards.md)) with another season: the same permissions, settings, preference, unsubscribe link and promise of one message each. This page says only what differs.

## The artwork

The kit in `assets/new-year-2027` is the approved edition, **`personalized-v3`** (1122 × 1550), chosen by the owner on 1 January 2027. It is the supplied `personalized-v2` with the blessing repainted in the owner's own words ("God will preserve you as you walk...", Noto Serif SemiBold); the rest of the picture is unchanged. The email, KingsChat message and card page use the kit's own words, held in `src/lib/comms/new-year/words.ts`; the tests compare the two. An earlier brief asked for a "Year of Preservation" card (`preservation-v4`). That artwork was never supplied.

Any other edition can be previewed and tested, but not sent to everyone. To change the card: replace the folder (without `examples`, `out` and `node_modules`), change `APPROVED_REVISION`, `APPROVED_SIZE` and the words in `src/lib/comms/new-year/words.ts`, and run the tests. Cards already sent keep their picture; unsent ones are drawn again.

## What differs from Christmas

- **Names:** the meeting name the person chose, then first name, full name, and the KingsChat profile name. If these give none, the card uses the name the account shows, tidied, even when it is also a username ("ada_obi77" becomes "Ada Obi"). "Dear Friend," is only for people with no name at all. A name the fonts can't draw is held and counted for review.
- **When:** from 00:00 on 1 January 2027 in Lagos. The owner picks the last day, up to 14 January. If 1 January has passed, a later last day has to be chosen on purpose. Whoever is left after the last day is not sent to later by itself.
- **Speed:** at most 1,500 emails and 90 KingsChat messages an hour. KingsChat stops an account that sends more. 3,400 people take about 38 hours. Sending carries on without the page open.
- **Live preview, test to me, CSV report:** on the page. The report lists account ids, with no names, addresses, KingsChat ids or links.

Code: season in `src/lib/comms/new-year/campaign.ts`, shared engine in `src/lib/comms/greetings/`, page in `src/app/admin/communication/greeting-tab.tsx`. The scheduler is the existing one.

## Launch

1. Deploy.
2. **Setup:** choose the KingsChat sender, whose owner should agree first.
3. Type a few names in the preview. Send a test to yourself on each channel and open both on a phone.
4. **Count recipients.** It sends nothing and is good for one hour.
5. Choose the channels and the last day, then **Send now** or **Schedule**. Type the confirmation words with a fresh authenticator code.

## Data and rollback

There is no database migration and no new setting. Everything is under `neo:newyear:<environment>:2027:*` in Redis and `new-year/2027/` in R2, apart from Christmas.

To roll back: press **Cancel the rest**, then deploy the previous version. **Keep the Redis keys**: they are what stops a second message and what makes issued links work. Those links stop opening while the previous version is live and work again once this one is back.

## Tests

```
npm run test:smoke -- new-year christmas
```

All providers are faked. They send the shipped kit; a relabelled copy in a temporary folder stands for artwork nobody approved.
