# falf.tv in eight languages

`public/falf-tv/languages.js` is a drop-in script for FALF TV's website
(https://www.falf.tv, a PHP site we do not host or change). It adds a
language menu beside English with:

- **Kiswahili, العربية (Arabic), Hausa, አማርኛ (Amharic) and Yorùbá**, the five
  most-spoken languages in Africa;
- **Français and Português**, asked for by FALF;
- **Igbo**, added on 19 Dec 2026 for FALF's Nigerian viewers.

Once this is merged and deployed, it is served at
`https://neolinguameet.com/falf-tv/languages.js`.

## What a visitor gets

- **The page in their language.** The site's own words are translated: top
  bar, menu, sign-in box (including the KingsChat messages), player, share
  box, partner band and footer. Chat messages, programme and category titles,
  names and the address stay as written. Text the page writes later (sign-in
  progress, for example) is translated as it appears. English puts the page
  back exactly as it was.
- **Listen in their language** (with `data-room`). A gold button opens the
  NeoLinguaMeet player for that room on the chosen language, in a new tab
  (`https://neolinguameet.com/video/dashboard?room=fala2026&lang=fr`):
  - Français, Português, Arabic: the human interpreters' booths;
  - Kiswahili, Hausa, Igbo: live captions, read aloud by the browser.

In Kiswahili, Hausa and Igbo the captions also show on falf.tv's own player
(over `#livePlayer`, else the page's first `<video>`), read aloud while the
programme's sound dips to a quarter; a "Read aloud" button beside the menu
turns the voice off. They come from the translation worker's feed,
`https://translate.neoconference.app/translations/<room>/<lang>` (the one the
player reads; open to any site). `data-captions="off"` turns them off, or
`data-captions="<url>"` points at another feed.

### Igbo in a natural voice (Spitch)

Igbo captions are read in a natural Igbo voice from
[Spitch](https://developers.spitch.app), which Cartesia (the meetings'
natural voice) does not speak. The page asks
`GET /api/video/speak?lang=ig&text=<sentence>` on NeoLinguaMeet for each
sentence (public, open to any site; `src/lib/videoVoice.ts`):

- each sentence is made once and kept a day (KV, and the CDN through
  `Cache-Control: public, s-maxage=86400`), so every viewer after the first
  costs nothing; while one request makes it, the others wait for it;
- `SPITCH_API_KEY` (Vercel, server only) switches it on. Without it, past
  the day's cap, or when Spitch fails, the route answers 204 with
  `X-Voice-Status` and the page reads with the browser's voice, as before;
- `VIDEO_VOICE_DAILY_CHARS` caps the characters made a UTC day across all
  rooms (default 150,000, about three hours of speech; Spitch charges
  $0.0014 a second of audio, so about $15–20 on a day that reaches it);
- `VIDEO_VOICE_LANGS` lists the languages offered (default `ig`);
  `SPITCH_VOICES="ig=obinna"` picks another of Spitch's Igbo voices
  (Obinna, Ngozi, Amara, Ebuka; default Ngozi);
- 90 new sentences a minute per address.

  Amharic and Yorùbá get no Listen button: the translation service (DeepL)
  does not translate into them, so the player could only play the English
  floor. `falfTvLanguages.smoke.ts` fails if that changes, so the button can
  be switched on.
- The choice is kept in the browser (localStorage `falftv:lang`); nothing is
  sent anywhere. A link can choose it: `https://www.falf.tv/tv.php?lang=sw`
  (codes `sw ar ha am yo fr pt`).

Where it shows: in the live player's status bar on tv.php (next to "Live
now"); on pages without one, as a small button at the bottom left.

## For FALF's webmaster

1. Open `tv.php` on falf.tv's hosting (cPanel › File Manager, or FTP).
2. Just before the closing `</body>` tag, paste this one line:

   ```html
   <script src="https://neolinguameet.com/falf-tv/languages.js" data-room="fala2026" defer></script>
   ```

   To have the menu on every page, paste it in the shared footer file instead.
3. Save, then open https://www.falf.tv/tv.php. A **Language** menu appears
   next to "Live now", above the player. Pick **Kiswahili**: the menu, the
   sign-in box and the footer change language, and a gold **Sikiliza kwa
   Kiswahili** button appears. Pick **English** to go back.

To remove it, delete the line. Nothing else on the site changes.

| Attribute | Meaning |
|---|---|
| `data-room` | NeoLinguaMeet room carrying the programme (`fala2026` for FALA 2026). Leave it out when no programme is on NeoLinguaMeet: the page is still translated, with no Listen button. |
| `data-target` | CSS selector to put the menu in. Default: `.live-status-bar, .vod-status-bar`, else floating. |
| `data-base` | NeoLinguaMeet's address. Default `https://neolinguameet.com`. |

The file may instead be copied to falf.tv's own server (for example
`assets/js/languages.js`, loaded with `src="assets/js/languages.js"`); it
needs nothing else. Other scripts can call `window.FalfTvLanguages.set("ha")`.

## The player link

`/video/dashboard?room=<room>&lang=<code>` opens the player on that
language: its booth, else its captions (`channelIdForLang` in
`src/lib/simulcast.ts`). If that channel is not on air yet, the player starts
on the floor and moves to it once it is; picking another language yourself
ends that. Unknown codes and `en` give the floor.

## Why these five African languages

The most-spoken languages in Africa by total speakers (first and second
language), leaving out English, French and Portuguese:

| Language | Speakers (approx.) | Where |
|---|---|---|
| Swahili | 70–200 M | East and Central Africa |
| Arabic | ~150 M in Africa | North Africa, Sudan, Chad |
| Hausa | 80–95 M | Nigeria, Niger, West Africa |
| Amharic | ~60 M | Ethiopia |
| Yorùbá | 45–50 M | Nigeria, Benin, Togo |

Sources disagree a lot (Ethnologue; Berlitz, "The top 70 most spoken
languages in Africa"; Wikipedia, "Languages of Africa"). Reports of
Ethnologue's 2025 edition put **Nigerian Pidgin** (~120 M, mostly second
language) at the top. It was left out because its speakers read English
well. Adding it means an entry in `LANGS`, `CODES` and `UI`, and one more
column in `ROWS`. Oromo is a close sixth.

## Changing the words

Each phrase is one row of `ROWS` in `languages.js`: the English exactly as
the page shows it, then Kiswahili, Arabic, Hausa, Amharic, Yorùbá, French,
Portuguese, Igbo (the columns' order; the menu lists Igbo after Yorùbá). The
translations were written on 19 Dec 2026 and have not yet
been read by a native speaker of each language; corrections are one-line
edits. A phrase the page adds later shows in English until a row is added
for it. `npm run test:smoke -- falfTv` checks every row has all eight.
