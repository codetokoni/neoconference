# falf.tv in five African languages

`public/falf-tv/languages.js` is a drop-in script for FALF TV's website
(https://www.falf.tv, a PHP site we do not host or change). It adds a
language menu with **Kiswahili, العربية (Arabic), Hausa, አማርኛ (Amharic)
and Yorùbá** beside English. It is served at
`https://neolinguameet.com/falf-tv/languages.js`.

## What a visitor gets

- **The page in their language.** The site's own words are translated: top
  bar, menu, sign-in box (including the KingsChat messages), player, share
  box, partner band and footer. Chat messages, programme and category titles,
  names and the address stay as written. Text the page writes later (sign-in
  progress, for example) is translated as it appears. English puts the page
  back exactly as it was.
- **Listen in their language** (with `data-room`). A gold button opens the
  NeoLinguaMeet player for that room on the chosen language, in a new tab:
  - Arabic: the human interpreter's booth;
  - Kiswahili, Hausa: live captions, read aloud by the browser.

  Amharic and Yorùbá get no Listen button: the translation service (DeepL)
  does not translate into them, so the player could only play the English
  floor. `falfTvLanguages.smoke.ts` fails if that changes, so the button can
  be switched on.
- The choice is kept in the browser (localStorage `falftv:lang`); nothing is
  sent anywhere. A link can choose it: `https://www.falf.tv/tv.php?lang=sw`.

Where it shows: in the live player's status bar on tv.php (next to "Live
now"); on pages without one, as a small button at the bottom left.

## For FALF's webmaster

Paste before `</body>` in tv.php (or in the shared footer, for every page):

```html
<script src="https://neolinguameet.com/falf-tv/languages.js" data-room="fala2026" defer></script>
```

| Attribute | Meaning |
|---|---|
| `data-room` | NeoLinguaMeet room carrying the programme (e.g. `fala2026`). Leave it out when no programme is on NeoLinguaMeet: the page is still translated, with no Listen button. |
| `data-target` | CSS selector to put the menu in. Default: `.live-status-bar, .vod-status-bar`, else floating. |
| `data-base` | NeoLinguaMeet's address. Default `https://neolinguameet.com`. |

The file may instead be copied to falf.tv's own server (for example
`assets/js/languages.js`) and loaded from there; it needs nothing else.
Other scripts can call `window.FalfTvLanguages.set("ha")`.

## The player link

`/video/dashboard?room=<room>&lang=<code>` opens the player on that
language: its booth, else its captions (`channelIdForLang` in
`src/lib/simulcast.ts`). If that channel is not on air yet, the player starts
on the floor and moves to it once it is; picking another language yourself
ends that. Unknown codes and `en` give the floor.

## Why these five

The most-spoken languages in Africa by total speakers (first and second
language), leaving out English, French and Portuguese, which the site and the
player already cover:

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
column in `ROWS`.
Oromo is a close sixth.

## Changing the words

Each phrase is one row of `ROWS` in `languages.js`: the English exactly as
the page shows it, then Kiswahili, Arabic, Hausa, Amharic, Yorùbá. The
translations were written on 19 Dec 2026 and have not yet been read by a
native speaker of each language; corrections are one-line edits. A phrase
the page adds later shows in English until a row is added for it.
`npm run test:smoke -- falfTv` checks every row has all five.
